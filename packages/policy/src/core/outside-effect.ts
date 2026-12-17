// The second check before a command runs without a sandbox: what could it do there? Allowlists
// decide everything that loosens a card. A program, option or syntax that is not listed is
// "unknown", never "ordinary", because nothing contains the command once it is outside.
import { analyzeWindowsSandboxedCommand } from "../commands/windows-tls.ts";
import type { CommandAnalysis, CommandInvocation, Platform } from "./types.ts";

export type OutsideEffect =
  /** Proven to change nothing. */
  | { kind: "look" }
  /** Known, recoverable work in the current folder; `shape` is what a person may remember. */
  | {
      kind: "ordinary";
      shape: string;
      /** It also runs code kept in the project (scripts, tests, build files), which a Bot can edit. */
      runsProjectCode: boolean;
    }
  /** Scripts, dynamic text or programs whose effect the words do not tell. */
  | { kind: "unknown" }
  /** Destroys something, reaches other people or changes the computer. */
  | { kind: "risky" };

/** Subcommands that only change the current project, with the options each may carry. */
interface Work {
  subcommands: readonly string[];
  /** Options that take no value. Anything else starting with `-` makes the command unknown. */
  flags: readonly string[];
  /** Whether plain words after the subcommand are allowed (package names, script names). */
  operands?: "packages" | "refs" | "scripts";
}

const NODE_FLAGS = [
  "--frozen-lockfile",
  "--no-frozen-lockfile",
  "--offline",
  "--prefer-offline",
  "--ignore-scripts",
  "--silent",
  "--no-audit",
  "--no-fund",
  "--save-dev",
  "--save-exact",
  "--dev",
  "--exact",
  "-D",
  "-E",
];
const NODE: readonly Work[] = [
  { subcommands: ["install", "ci"], flags: NODE_FLAGS, operands: "packages" },
  { subcommands: ["add", "remove", "update"], flags: NODE_FLAGS, operands: "packages" },
  { subcommands: ["test", "run"], flags: ["--silent"], operands: "scripts" },
];
const WORK: Readonly<Record<string, readonly Work[]>> = {
  pnpm: NODE,
  npm: NODE,
  yarn: NODE,
  bun: NODE,
  git: [
    {
      subcommands: ["fetch", "pull"],
      flags: [
        "--all",
        "--prune",
        "--tags",
        "--ff-only",
        "--rebase",
        "--no-rebase",
        "--quiet",
        "-q",
      ],
      operands: "refs",
    },
  ],
  cargo: [
    {
      subcommands: ["fetch", "build", "check", "test", "clippy"],
      flags: ["--release", "--locked", "--frozen", "--offline", "--workspace", "--all-targets"],
    },
  ],
  go: [{ subcommands: ["build", "test", "vet"], flags: ["-v", "-race"], operands: "scripts" }],
  dotnet: [
    {
      subcommands: ["restore", "build", "test"],
      flags: ["--no-restore", "--no-build", "--nologo"],
    },
  ],
  uv: [{ subcommands: ["sync", "lock"], flags: ["--frozen", "--locked", "--all-extras"] }],
};

const NODE_PROGRAMS = new Set(["pnpm", "npm", "yarn", "bun"]);

const OPERANDS = {
  // Registry names only: a path, URL or git address installs code from somewhere else.
  packages: /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:@[\w.^~-]+)?$/i,
  // A remote or branch by name; an address or a `src:dst` refspec can overwrite other branches.
  refs: /^[a-z0-9][\w./-]*$/i,
  scripts: /^(?:\.\/\.\.\.|\.|[a-z0-9][\w:.-]*)$/i,
} as const;

function baseName(program: string, platform: Platform) {
  return platform === "win32" ? program.toLowerCase().replace(/\.(?:exe|cmd|bat)$/, "") : program;
}

function workShape({ program, args }: CommandInvocation, platform: Platform): string | undefined {
  // A path names whatever file is there, not the tool the list was written for.
  if (/[/\\]/.test(program)) return undefined;
  const name = baseName(program, platform);
  const [subcommand, ...rest] = args;
  const work = Object.hasOwn(WORK, name)
    ? WORK[name]?.find((entry) => entry.subcommands.includes(subcommand ?? ""))
    : undefined;
  if (!work) return undefined;
  for (const arg of rest) {
    if (arg.startsWith("-")) {
      if (!work.flags.includes(arg)) return undefined;
    } else if (
      !work.operands ||
      !OPERANDS[work.operands].test(arg) ||
      (arg !== "./..." && arg.includes(".."))
    )
      return undefined;
  }
  // The script's name is part of the shape: allowing `run build` must not allow `run deploy`.
  const script =
    work.operands === "scripts" && subcommand === "run"
      ? rest.find((arg) => !arg.startsWith("-"))
      : undefined;
  if (subcommand === "run" && !script) return undefined;
  return [name, subcommand, script].filter(Boolean).join(" ");
}

/** Package scripts are free text, but these names say that they publish or deploy. */
const OUTWARD_SCRIPT =
  /(?:^|[\s:._-])(?:publish|release|deploy|push|upload|prod|production)(?:$|[\s:._-])/i;
/** Installs for the whole computer instead of the project. */
const GLOBAL_INSTALL = /^(?:-g|--global|--location=global|--system)$/;

/** Known to reach other people or the whole computer, whatever the caller's rules already found. */
function outward({ program, args }: CommandInvocation, platform: Platform) {
  const name = baseName(program.split(/[/\\]/).at(-1) ?? program, platform);
  if (name === "git") return args.includes("push");
  if (!NODE_PROGRAMS.has(name)) return false;
  return args[0] === "publish" || args.some((arg) => GLOBAL_INSTALL.test(arg));
}

/**
 * Viewers that may look around without a card. Read-only is not enough outside the sandbox: `env`,
 * `ps` or a clipboard reader change nothing and still show the Bot the person's secrets.
 */
const VIEWERS = new Set([
  "git",
  "ls",
  "stat",
  "file",
  "du",
  "df",
  "wc",
  "head",
  "tail",
  "grep",
  "rg",
  "uname",
  "sw_vers",
  "uptime",
  "date",
]);

/** Text that a Windows command line expands, so its words are not the words that run. */
const WINDOWS_DYNAMIC = /[$`%(){}<>^"'\r\n]|(?:^|[^&])&(?!&)|--%/;
// Only meanings the program list itself answers; every other warning means the text is not known.
const SYNTAX_KNOWN = new Set(["unknown_or_mutating_program", "unknown_option"]);

function literalCommands(
  command: string,
  analysis: CommandAnalysis | undefined,
  platform: Platform,
): readonly CommandInvocation[] | undefined {
  if (platform === "win32") return windowsLiteralAnalysis(command)?.commands;
  if (
    !analysis?.warnings.every((warning) => SYNTAX_KNOWN.has(warning)) ||
    analysis.fileRedirect ||
    analysis.inputRedirect ||
    analysis.negated ||
    analysis.pipedCommands?.length ||
    // Analysis drops assignments and `&`; `PATH=… npm install` does not run the listed program.
    /^\s*\w+=|[|\r\n]|(?:^|[^&])&(?!&)/.test(command)
  )
    return undefined;
  return analysis.commands;
}

/**
 * Judges a command that is about to run without a sandbox. `dangerous` carries everything the
 * rules already found (deletes or writes outside the folder, publishing, account writes, system
 * settings); it always wins.
 */
export function outsideEffect(input: {
  command: string;
  analysis: CommandAnalysis | undefined;
  platform: Platform;
  dangerous: boolean;
  /** The command was proven to only read, offline and only inside the working folders. */
  readonlyProven: boolean;
}): OutsideEffect {
  if (input.dangerous) return { kind: "risky" };
  if (
    input.readonlyProven &&
    input.analysis?.commands.length &&
    input.analysis.commands.every(({ program }) => VIEWERS.has(baseName(program, input.platform)))
  )
    return { kind: "look" };
  const commands = literalCommands(input.command, input.analysis, input.platform);
  if (!commands?.length) return { kind: "unknown" };
  // The strictest command decides for the whole line, so look for that one first.
  if (commands.some((command) => outward(command, input.platform))) return { kind: "risky" };
  const shapes: string[] = [];
  for (const command of commands) {
    const shape = workShape(command, input.platform);
    if (!shape) return { kind: "unknown" };
    if (OUTWARD_SCRIPT.test(shape)) return { kind: "risky" };
    shapes.push(shape);
  }
  return {
    kind: "ordinary",
    shape: [...new Set(shapes)].join(" && "),
    // Fetching from git is the only listed work that runs nothing from the project.
    runsProjectCode: shapes.some((shape) => !shape.startsWith("git ")),
  };
}

/** What "allow in this conversation" covers: these programs, run from this folder. */
export interface ConversationCommand {
  key: string;
  root: string;
  programs: string[];
}

/**
 * Programs whose name says nothing about the effect (shells, launchers), that delete, or that act
 * with an account or on another computer: one answer must not cover their next command.
 */
const ONE_ANSWER_EACH = new Set(
  (
    "sh bash zsh dash ksh fish csh tcsh powershell pwsh cmd eval exec source . env xargs nohup time " +
    "sudo doas su osascript open launchctl systemctl crontab defaults reg schtasks " +
    "rm rmdir unlink shred dd mv truncate find del erase rd format mkfs diskutil kill pkill killall " +
    "ssh scp sftp rsync curl wget nc gh glab aws gcloud az kubectl helm terraform vercel netlify " +
    "wrangler docker docker-compose podman brew apt apt-get dnf yum pacman winget choco scoop " +
    // Windows: launchers, downloaders, file and system tools, and PowerShell's short names.
    "wsl start call rundll32 regsvr32 mshta cscript wscript msiexec certutil bitsadmin net sc " +
    "taskkill takeown icacls bcdedit diskpart vssadmin setx copy xcopy robocopy move ren rename " +
    "iex icm iwr irm saps sajb spps kill ri rni mi ci cp cpi sc sp sal gcb gp"
  ).split(" "),
);
/** PowerShell's own commands (`Set-Content`) can reach any file, so the name promises nothing. */
const CMDLET = /^[a-z]+-[a-z]+$/i;

/** The programs of a Windows line whose words are exactly the words that run. */
export function windowsLiteralAnalysis(command: string): CommandAnalysis | undefined {
  return WINDOWS_DYNAMIC.test(command) ? undefined : analyzeWindowsSandboxedCommand(command, false);
}

/** Undefined where the program names cannot stand for the next command as well. */
export function conversationCommand(
  analysis: CommandAnalysis | undefined,
  root: string | undefined,
  platform: Platform,
): ConversationCommand | undefined {
  // `script:<digest>` pins a script's exact text; the card promises the same program.
  const programs = [
    ...new Set((analysis?.programs ?? []).filter((program) => !program.startsWith("script:"))),
  ].sort();
  if (!root || !programs.length || programs.length > 8) return undefined;
  if (
    programs.some((program) => {
      const name = program.split(/[\\/]/).at(-1) ?? "";
      const plain = (
        platform === "win32" ? name.replace(/\.(?:exe|cmd|bat|com|ps1)$/i, "") : name
      ).toLowerCase();
      return (
        !plain ||
        /[\s$`%*?]/.test(program) ||
        ONE_ANSWER_EACH.has(plain) ||
        (platform === "win32" && CMDLET.test(plain))
      );
    })
  )
    return undefined;
  return { key: JSON.stringify([root, ...programs]), root, programs };
}

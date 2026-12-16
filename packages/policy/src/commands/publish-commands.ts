import type { CommandAnalysis, CommandInvocation, Platform } from "../core/types.ts";

/**
 * Outward publishing, pushing, and uploading commands always ask on their own card and are never
 * relaxed by sandbox containment, project trust, or YOLO.
 */
export const PUBLISH_COMMAND_REASON = "publish_command_confirmation";

function baseProgram(program: string, platform: Platform): string {
  const leaf = program.replaceAll("\\", "/").split("/").at(-1) ?? program;
  return platform === "win32" ? leaf.toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, "") : leaf;
}

const GH_WRITE_SUBCOMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  pr: new Set([
    "create",
    "merge",
    "close",
    "reopen",
    "edit",
    "comment",
    "review",
    "ready",
    "lock",
    "unlock",
  ]),
  issue: new Set([
    "create",
    "close",
    "reopen",
    "edit",
    "comment",
    "delete",
    "transfer",
    "pin",
    "unpin",
    "lock",
    "unlock",
  ]),
  release: new Set(["create", "delete", "delete-asset", "edit", "upload"]),
  repo: new Set([
    "create",
    "delete",
    "edit",
    "rename",
    "archive",
    "unarchive",
    "fork",
    "sync",
    "deploy-key",
  ]),
  gist: new Set(["create", "edit", "delete"]),
  workflow: new Set(["run", "enable", "disable"]),
  run: new Set(["rerun", "cancel", "delete"]),
  secret: new Set(["set", "delete", "remove"]),
  variable: new Set(["set", "delete", "remove"]),
  label: new Set(["create", "edit", "delete", "clone"]),
  ssh: new Set(["add", "delete"]),
  "ssh-key": new Set(["add", "delete"]),
  "gpg-key": new Set(["add", "delete"]),
};

function isGhWrite(args: readonly string[]): boolean {
  const positional = args.filter((arg) => !arg.startsWith("-"));
  const group = positional[0];
  const action = positional[1];
  if (!group) return false;
  if (group === "api") {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? "";
      if (
        arg === "-f" ||
        arg === "-F" ||
        arg === "--field" ||
        arg === "--raw-field" ||
        arg === "--input"
      )
        return true;
      if (
        arg.startsWith("--field=") ||
        arg.startsWith("--raw-field=") ||
        arg.startsWith("--input=")
      )
        return true;
      if (arg === "-X" || arg === "--method") {
        const method = (args[i + 1] ?? "").toUpperCase();
        if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) return true;
      }
      if (
        /^--method=(?:POST|PUT|PATCH|DELETE)$/i.test(arg) ||
        /^-X(?:POST|PUT|PATCH|DELETE)$/i.test(arg)
      )
        return true;
    }
    return false;
  }
  return !!action && (GH_WRITE_SUBCOMMANDS[group]?.has(action) ?? false);
}

function isCurlOrWgetWrite(program: string, args: readonly string[]): boolean {
  if (program === "curl") {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? "";
      if (
        arg === "-d" ||
        arg === "-F" ||
        arg === "-T" ||
        arg === "--upload-file" ||
        arg === "--form" ||
        arg === "--form-string" ||
        arg.startsWith("--data") ||
        arg.startsWith("--form=") ||
        arg.startsWith("--upload-file=") ||
        /^-[^-]*[dFT]/.test(arg)
      )
        return true;
      if (arg === "-X" || arg === "--request") {
        const method = (args[i + 1] ?? "").toUpperCase();
        if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) return true;
      }
      if (/^(?:--request=|-X)(?:POST|PUT|PATCH|DELETE)$/i.test(arg)) return true;
    }
    return false;
  }
  if (program === "wget") {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? "";
      if (
        arg === "--post-data" ||
        arg === "--post-file" ||
        arg === "--body-data" ||
        arg === "--body-file" ||
        arg.startsWith("--post-data=") ||
        arg.startsWith("--post-file=") ||
        arg.startsWith("--body-data=") ||
        arg.startsWith("--body-file=")
      )
        return true;
      if (arg === "--method") {
        const method = (args[i + 1] ?? "").toUpperCase();
        if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) return true;
      }
      if (/^--method=(?:POST|PUT|PATCH|DELETE)$/i.test(arg)) return true;
    }
    return false;
  }
  return false;
}

function isRemoteTransferTarget(arg: string): boolean {
  if (!arg || arg.startsWith("-")) return false;
  // Windows drive letter paths (C:\foo or C:/foo) are local, not remote scp/rsync specs.
  if (/^[A-Za-z]:[\\/]/.test(arg)) return false;
  return /^(?:rsync|ssh):\/\//i.test(arg) || /^[A-Za-z0-9._@-]+:[^\s]*/.test(arg);
}

/** Skips global git flags with values (-C dir, -c k=v, --git-dir=...) before the subcommand. */
function gitSubcommandIndex(args: readonly string[]): number {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "-C" || arg === "-c" || arg === "--git-dir" || arg === "--work-tree") i++;
    else if (!arg.startsWith("-")) return i;
  }
  return -1;
}

/** `git push` options whose value is the next word, so it is not mistaken for the remote. */
const GIT_PUSH_VALUES = new Set(["-o", "--push-option", "--receive-pack", "--exec", "--repo"]);

/** Where a push goes: the remote's name, or only the host of an address (it may hold a token). */
function pushRemote(args: readonly string[]): string | undefined {
  for (let i = gitSubcommandIndex(args) + 1; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (GIT_PUSH_VALUES.has(arg)) i++;
    else if (!arg.startsWith("-")) {
      const host =
        /^[a-z][a-z0-9+.-]*:\/\/(?:[^/@]*@)?([^/:]+)/i.exec(arg)?.[1] ??
        /^(?:[^/@:]+@)?([A-Za-z0-9.-]+\.[A-Za-z]{2,}):/.exec(arg)?.[1];
      return host ?? (/^[\w][\w./-]{0,79}$/.test(arg) ? arg : undefined);
    }
  }
  return undefined;
}

export interface PublishStep {
  kind: "git_push" | "package_publish";
  program: string;
  remote?: string;
}

/** The push or package release in a command, for the card's headline. */
export function describePublishStep(
  analysis: CommandAnalysis | undefined,
  platform: Platform,
): PublishStep | undefined {
  for (const command of analysis?.commands ?? []) {
    const kind = invocationPublishKind(command, platform);
    if (kind !== "git_push" && kind !== "package_publish") continue;
    const remote = kind === "git_push" ? pushRemote(command.args) : undefined;
    return { kind, program: baseProgram(command.program, platform), ...(remote ? { remote } : {}) };
  }
  return undefined;
}

function invocationPublishKind(
  invocation: CommandInvocation,
  platform: Platform,
): string | undefined {
  const program = baseProgram(invocation.program, platform);
  const args = invocation.args;
  const firstPositional = args.find((arg) => !arg.startsWith("-"));
  if (program === "git" && args[gitSubcommandIndex(args)] === "push") return "git_push";
  if (
    (program === "npm" || program === "pnpm" || program === "bun") &&
    firstPositional === "publish"
  )
    return "package_publish";
  if (program === "yarn") {
    const positionals = args.filter((arg) => !arg.startsWith("-"));
    if (positionals[0] === "publish" || (positionals[0] === "npm" && positionals[1] === "publish"))
      return "package_publish";
  }
  if (program === "twine" && firstPositional === "upload") return "package_publish";
  if (program === "cargo" && firstPositional === "publish") return "package_publish";
  if (program === "gem" && firstPositional === "push") return "package_publish";
  if (program === "dotnet") {
    const positionals = args.filter((arg) => !arg.startsWith("-"));
    if (positionals[0] === "nuget" && positionals[1] === "push") return "package_publish";
  }
  if (program === "gh" && isGhWrite(args)) return "gh_write";
  if (isCurlOrWgetWrite(program, args)) return "http_upload";
  if ((program === "scp" || program === "rsync") && args.some(isRemoteTransferTarget))
    return "remote_transfer";
  return undefined;
}

/**
 * Fallback raw-text matcher used on Windows native PowerShell commands where the POSIX bash AST
 * analyzer does not populate `analysis.commands`.
 */
const WINDOWS_PUBLISH_PATTERNS: readonly [string, RegExp][] = [
  ["git_push", /(?:^|[;&|\n])\s*git(?:\.exe)?\b(?:\s+-[Cc]\s+\S+|\s+--\S+)*\s+push\b/i],
  ["package_publish", /(?:^|[;&|\n])\s*(?:npm|pnpm|bun)(?:\.(?:cmd|exe))?\s+publish\b/i],
  ["package_publish", /(?:^|[;&|\n])\s*yarn(?:\.(?:cmd|exe))?\s+(?:npm\s+)?publish\b/i],
  ["package_publish", /(?:^|[;&|\n])\s*twine(?:\.exe)?\s+upload\b/i],
  ["package_publish", /(?:^|[;&|\n])\s*cargo(?:\.exe)?\s+publish\b/i],
  ["package_publish", /(?:^|[;&|\n])\s*gem(?:\.(?:cmd|bat|exe))?\s+push\b/i],
  ["package_publish", /(?:^|[;&|\n])\s*dotnet(?:\.exe)?\s+nuget\s+push\b/i],
  [
    "gh_write",
    /(?:^|[;&|\n])\s*gh(?:\.exe)?\s+(?:pr|issue|release|repo|gist|workflow|secret|variable)\s+(?:create|merge|close|reopen|edit|comment|review|delete|upload|run|set)\b/i,
  ],
  [
    "http_upload",
    /(?:^|[;&|\n])\s*curl(?:\.exe)?\b[^\n;|&]*(?:\s-(?:d|F|T)\b|\s--(?:data|form|upload-file)\b|\s(?:-X|--request)\s*(?:POST|PUT|PATCH|DELETE)\b)/i,
  ],
  [
    "http_upload",
    /(?:^|[;&|\n])\s*(?:Invoke-RestMethod|Invoke-WebRequest|irm|iwr)\b[^\n;|&]*(?:-Method\s+(?:Post|Put|Patch|Delete)\b|-InFile\b|-Body\b)/i,
  ],
  [
    "remote_transfer",
    /(?:^|[;&|\n])\s*(?:scp|rsync)(?:\.exe)?\b[^\n;|&]*\s+[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:/i,
  ],
];

export function detectPublishCommand(
  analysis: CommandAnalysis | undefined,
  rawCommand: string,
  platform: Platform,
): string | undefined {
  if (analysis?.commands.length) {
    for (const command of analysis.commands) {
      const kind = invocationPublishKind(command, platform);
      if (kind) return kind;
    }
  }
  if (platform === "win32" && !analysis?.commands.length) {
    for (const [kind, pattern] of WINDOWS_PUBLISH_PATTERNS) {
      if (pattern.test(rawCommand)) return kind;
    }
  }
  return undefined;
}

// Detection happens only when the user opens the "external agents" category or
// the settings page. It looks up exact command names on PATH (never `codex*` wrappers), then in a
// fixed list of common install folders (an app started from the Dock gets a minimal PATH; no
// login shell is started and no shell profile is read), and runs `--version` inside the agent's
// sandbox with no network. It reads no account or chat data.
import { constants } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  delimiter as posixDelimiter,
  relative,
  win32,
} from "node:path";
import { windowsInstalledPath } from "@pibot/execution";
import {
  AGENTS,
  agentDescriptor,
  type CustomAgent,
  type KnownAgentId,
  presetCommand,
} from "@pibot/external-agents-contract";
import { type LaunchDeps, launchAgent } from "../acp/launch.ts";
import { agentNodeVersion, type NodePackage } from "./npm-package.ts";

/** Cursor took 3.3 s alone on an idle Mac (2026-11-14) and timed out at 10 s while the app ran. */
const VERSION_TIMEOUT_MS = 25_000;

/** `path` is `root` or below it, compared by path segments (never a string prefix). */
function inside(root: string, path: string, platform: string) {
  const rel = platform === "win32" ? win32.relative(root, path) : relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function executable(path: string, platform: string) {
  try {
    const resolved = await realpath(path);
    if (!(await stat(resolved)).isFile()) return undefined;
    if (platform !== "win32") await access(resolved, constants.X_OK);
    return resolved;
  } catch {
    // Not there, not a file or not executable: the next PATH entry may have it.
    return undefined;
  }
}

/** Newest `~/.nvm/versions/node/v*` first (numeric compare), as their `bin` folders. */
async function nvmBins(home: string) {
  const root = join(home, ".nvm", "versions", "node");
  const versions = await readdir(root).catch(() => [] as string[]);
  const parts = (name: string) => name.replace(/^v/, "").split(".").map(Number);
  return versions
    .filter((name) => /^v\d+\.\d+\.\d+$/.test(name))
    .sort((a, b) => {
      const [x, y] = [parts(a), parts(b)];
      for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
      return 0;
    })
    .map((name) => join(root, name, "bin"));
}

/** Where the official installers and common Node managers put commands, after PATH. */
async function commonDirs(
  platform: string,
  home: string,
  env: Readonly<Record<string, string | undefined>>,
) {
  if (platform === "win32") {
    const profile = env.USERPROFILE ?? home;
    return [
      win32.join(profile, ".local", "bin"),
      ...(env.APPDATA ? [win32.join(env.APPDATA, "npm")] : []),
      ...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, "pnpm")] : []),
      ...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links")] : []),
      ...(env.PROGRAMFILES ? [win32.join(env.PROGRAMFILES, "WinGet", "Links")] : []),
      // Where Antigravity's official installer puts agy.exe (LOCALAPPDATA, agy, bin).
      ...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, "agy", "bin")] : []),
      win32.join(profile, "scoop", "shims"),
      ...(env.SCOOP ? [win32.join(env.SCOOP, "shims")] : []),
      ...(env.SCOOP_GLOBAL ? [win32.join(env.SCOOP_GLOBAL, "shims")] : []),
      ...(env.PROGRAMDATA ? [win32.join(env.PROGRAMDATA, "scoop", "shims")] : []),
      win32.join(profile, ".bun", "bin"),
      win32.join(profile, ".opencode", "bin"),
    ];
  }
  return [
    join(home, ".local", "bin"),
    join(home, ".opencode", "bin"),
    join(home, ".claude", "local"),
    join(home, ".bun", "bin"),
    join(home, ".volta", "bin"),
    join(home, ".npm-global", "bin"),
    ...(platform === "darwin" ? [join(home, "Library", "pnpm")] : []),
    join(home, ".local", "share", "pnpm"),
    join(home, ".local", "share", "mise", "shims"),
    join(home, ".asdf", "shims"),
    ...(await nvmBins(home)),
    ...(platform === "darwin" ? ["/opt/homebrew/bin"] : []),
    "/usr/local/bin",
    ...(platform === "linux" ? ["/home/linuxbrew/.linuxbrew/bin", "/snap/bin"] : []),
  ];
}

/**
 * First match of `names` on PATH, then in the common folders, as the resolved program path.
 * `accept` maps a match to the path to use, or refuses it (the next match is tried).
 */
export async function findOnPath(
  names: readonly string[],
  deps: Pick<LaunchDeps, "env" | "platform" | "dataDir" | "userHome">,
  accept: (path: string) => Promise<string | undefined> = async (path) => path,
  registeredPath?: readonly string[],
): Promise<string | undefined> {
  const env = Object.fromEntries(
    Object.entries(deps.env).map(([key, value]) => [key.toUpperCase(), value]),
  );
  const delimiter = deps.platform === "win32" ? ";" : posixDelimiter;
  const absolute = deps.platform === "win32" ? win32.isAbsolute : isAbsolute;
  const dirs = [
    ...new Set([
      ...(env.PATH ?? "").split(delimiter),
      ...(deps.platform === "win32" ? (registeredPath ?? (await windowsInstalledPath(env))) : []),
      ...(await commonDirs(deps.platform, deps.userHome, env)),
    ]),
  ].filter((dir) => dir && absolute(dir));
  const extensions =
    deps.platform === "win32"
      ? (env.PATHEXT ?? ".EXE;.CMD")
          .split(";")
          .map((ext) => ext.toLowerCase())
          .filter((ext) => ext === ".exe" || ext === ".cmd")
      : [""];
  const join_ = deps.platform === "win32" ? win32.join : join;
  // Compare canonical paths: a symlinked data directory must still be recognised.
  const dataDir = await realpath(deps.dataDir).catch(() => deps.dataDir);
  for (const name of names) {
    // Only stats: every candidate at once, then the first one in search order wins.
    const candidates = dirs.flatMap((dir) => extensions.map((ext) => join_(dir, `${name}${ext}`)));
    const found = await Promise.all(candidates.map((path) => executable(path, deps.platform)));
    for (const path of found) {
      // Never treat something inside Pi Bot's own data as the user's agent.
      if (
        !path ||
        inside(dataDir, path, deps.platform) ||
        inside(deps.dataDir, path, deps.platform)
      )
        continue;
      const accepted = await accept(path);
      if (!accepted) continue;
      const resolved = await realpath(accepted).catch(() => undefined);
      if (resolved && !inside(dataDir, resolved, deps.platform)) return resolved;
    }
  }
  return undefined;
}

/**
 * The entry script of an npm-published agent, or undefined when the command found is some other
 * program of the same name. macOS / Linux: the resolved command is the entry itself (npm, pnpm
 * and the Node managers link it). Windows: an npm `.cmd` shim with the package beside it.
 */
async function nodePackageEntry(command: string, pkg: NodePackage, platform: string) {
  const entry =
    platform === "win32"
      ? /\.cmd$/i.test(command)
        ? win32.join(
            win32.dirname(command),
            "node_modules",
            ...pkg.name.split("/"),
            ...pkg.bin.split("/"),
          )
        : undefined
      : command;
  if (!entry || (await agentNodeVersion(entry, pkg, platform)) === undefined) return undefined;
  return (await stat(entry).then(
    (info) => info.isFile(),
    () => false,
  ))
    ? entry
    : undefined;
}

async function nativeProgram(path: string, platform: string) {
  if (platform === "win32") return /\.exe$/i.test(path) ? path : undefined;
  const file = await open(path).catch(() => undefined);
  if (!file) return undefined;
  try {
    const header = Buffer.alloc(4);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    const magic = header.readUInt32BE(0);
    if (bytesRead !== 4) return undefined;
    if (platform === "linux") return magic === 0x7f454c46 ? path : undefined;
    return [0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xcafebabf].includes(magic) ? path : undefined;
  } finally {
    await file.close();
  }
}

/** Resolves a custom agent's command: an absolute program, or a bare name on PATH. */
export async function resolveCustomProgram(
  custom: Pick<CustomAgent, "command" | "presetId">,
  deps: Pick<LaunchDeps, "env" | "platform" | "dataDir" | "userHome">,
) {
  if (custom.presetId && custom.command !== presetCommand(custom.presetId, deps.platform))
    return undefined;
  if (isAbsolute(custom.command)) return executable(custom.command, deps.platform);
  if (/[\\/]/.test(custom.command)) return undefined;
  return findOnPath([custom.command], deps);
}

/** `--version` of the agent program inside its sandbox; null when it cannot be read. */
export async function programVersion(
  deps: LaunchDeps,
  agentId: KnownAgentId,
  program: string,
  signal: AbortSignal,
  /** Windows: the user confirmed running this agent unisolated, which covers `--version`. */
  confirmedUnisolated = false,
): Promise<string | null> {
  // Windows has no sandbox: without the confirmation the program is never started.
  if (deps.platform === "win32" && !confirmedUnisolated) return null;
  const folder = await realpath(await mkdtemp(join(await realpath(deps.tempDir), "agent-probe-")));
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(VERSION_TIMEOUT_MS)]);
  try {
    const stream = await launchAgent(deps, {
      agent: { id: agentId, custom: null },
      target: {
        kind: "program",
        path: program,
        args: agentDescriptor(agentId).versionArgs ?? ["--version"],
      },
      cwd: folder,
      writeRoots: [folder],
      isolation: deps.platform === "win32" ? "unisolated" : "sandbox",
      offline: true,
      signal: deadline,
    });
    try {
      return await new Promise<string | null>((resolve) => {
        const done = (value: string | null) => {
          stopMessage();
          stopClose();
          deadline.removeEventListener("abort", aborted);
          resolve(value);
        };
        const aborted = () => done(null);
        const stopMessage = stream.onMessage((line) => {
          // biome-ignore lint/suspicious/noControlCharactersInRegex: strip terminal escapes.
          const text = line.replace(/[\u0000-\u001f\u007f]/g, "").trim();
          if (text) done(text.slice(0, 100));
        });
        const stopClose = stream.onClose(() => done(null));
        deadline.addEventListener("abort", aborted, { once: true });
        if (deadline.aborted) aborted();
      });
    } finally {
      await stream.close();
    }
  } catch {
    // Version is decoration: a failed probe still lists the agent as installed.
    return null;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * Versions the installers write into the program's own path, read without starting anything:
 * Claude Code `…/claude/versions/<version>`, Cursor `…/cursor-agent/versions/<version>/cursor-agent`,
 * Codex `…/releases/<version>-<target>/bin/codex`.
 */
export function versionFromPath(agentId: KnownAgentId, program: string) {
  const parts = program.split(/[\\/]/);
  const at = (index: number) => parts[parts.length - index] ?? "";
  const semver = /^\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.-]+)?$/;
  if (agentId === "claude" && at(2) === "versions" && semver.test(at(1)))
    return `${at(1)} (Claude Code)`;
  if (agentId === "cursor" && at(3) === "versions" && /^\d{4}\.\d+\.\d+-[0-9a-f]+$/.test(at(2)))
    return at(2);
  if (agentId === "codex" && at(4) === "releases" && at(2) === "bin") {
    const version = /^(\d+\.\d+\.\d+)-/.exec(at(3))?.[1];
    if (version) return `codex-cli ${version}`;
  }
  return undefined;
}

/**
 * `--version` results by program file (canonical path, size, mtime, inode): an unchanged binary
 * never starts a process again, also after a restart (a small JSON file in Pi Bot's data).
 */
export class VersionCache {
  private entries?: Map<string, string | null>;
  constructor(private readonly file: string) {}
  private async load() {
    if (this.entries) return this.entries;
    const parsed = await readFile(this.file, "utf8").then(
      (text) => JSON.parse(text) as unknown,
      () => ({}),
    );
    this.entries = new Map(
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? Object.entries(parsed).filter(
            (entry): entry is [string, string | null] =>
              typeof entry[1] === "string" || entry[1] === null,
          )
        : [],
    );
    return this.entries;
  }
  static async key(program: string) {
    const info = await stat(program);
    return `${program}|${info.size}|${Math.trunc(info.mtimeMs)}|${info.ino}`;
  }
  async get(key: string) {
    const entries = await this.load();
    return entries.has(key) ? { version: entries.get(key) ?? null } : undefined;
  }
  async set(key: string, version: string | null) {
    const entries = await this.load();
    entries.set(key, version);
    // Bounded: old program versions fall out first.
    while (entries.size > 32) entries.delete(entries.keys().next().value as string);
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(Object.fromEntries(entries)), { mode: 0o600 });
    await rename(temporary, this.file);
  }
}

/** npm packages the agents' Windows installs come from (`<prefix>\\<name>.cmd` shims). */
const NPM_PACKAGES: Partial<Record<KnownAgentId, string>> = {
  codex: "@openai/codex",
  claude: "@anthropic-ai/claude-code",
  opencode: "opencode-ai",
};

/**
 * Windows: an npm shim's version from its package.json, read without starting anything (W6: the
 * card had no version on Windows because the sandboxed probe does not exist there).
 */
async function npmShimVersion(agentId: KnownAgentId, program: string) {
  const name = NPM_PACKAGES[agentId];
  if (!name || !/\.cmd$/i.test(program)) return undefined;
  const file = win32.join(
    win32.dirname(program),
    "node_modules",
    ...name.split("/"),
    "package.json",
  );
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" && /^[0-9][0-9A-Za-z.+-]{0,60}$/.test(parsed.version)
      ? parsed.version
      : undefined;
  } catch {
    // No package.json there (another kind of install): the version stays unknown.
    return undefined;
  }
}

/** An npm-published agent's version, from its package.json beside the entry; nothing is started. */
async function nodePackageVersion(agentId: KnownAgentId, entry: string, platform: string) {
  const pkg = AGENTS.find((agent) => agent.id === agentId)?.nodePackage;
  return (pkg && (await agentNodeVersion(entry, pkg, platform))) || undefined;
}

/** The version without a process where the path says it, else the cached or sandboxed probe. */
export async function agentVersion(
  deps: LaunchDeps,
  agentId: KnownAgentId,
  program: string,
  signal: AbortSignal,
  cache?: VersionCache,
  confirmedUnisolated = false,
) {
  const fromPath =
    versionFromPath(agentId, program) ??
    (await nodePackageVersion(agentId, program, deps.platform)) ??
    (deps.platform === "win32" ? await npmShimVersion(agentId, program) : undefined);
  if (fromPath) return fromPath;
  const key = await VersionCache.key(program).catch(() => undefined);
  const cached = key && cache ? await cache.get(key) : undefined;
  if (cached) return cached.version;
  const version = await programVersion(deps, agentId, program, signal, confirmedUnisolated);
  // A failed probe (timeout) is not remembered: the next detection tries again.
  if (key && cache && version !== null) await cache.set(key, version).catch(() => undefined);
  return version;
}

const codexBundleBinary = ["codex-cli", "CodexCLI.app", "Contents", "MacOS", "codex"];

async function codexWindowsDesktopProgram(localAppData: string, deps: LaunchDeps) {
  if (!win32.isAbsolute(localAppData)) return;
  const bin = win32.join(localAppData, "OpenAI", "Codex", "bin");
  // A hash in the path says nothing about install order. Compare the executable timestamps.
  const folders = await readdir(bin, { withFileTypes: true }).catch(() => []);
  const candidates = await Promise.all(
    folders
      .filter((folder) => folder.isDirectory())
      .map(async (folder) => {
        const candidate = win32.join(bin, folder.name, "codex.exe");
        const resolved = await resolveKnownAgentProgram("codex", candidate, deps);
        if (!resolved || win32.relative(candidate, resolved) !== "") return;
        const file = await open(resolved, "r").catch(() => undefined);
        if (!file) return;
        try {
          const magic = Buffer.alloc(2);
          const { bytesRead } = await file.read(magic, 0, magic.length, 0);
          if (bytesRead === 2 && magic.toString("ascii") === "MZ")
            return { program: resolved, modified: (await file.stat()).mtimeMs };
        } catch {
          // An installer may replace this copy during detection. The next candidate is still usable.
        } finally {
          await file.close();
        }
      }),
  );
  return candidates
    .filter((entry) => entry !== undefined)
    .sort((a, b) => b.modified - a.modified || a.program.localeCompare(b.program))[0]?.program;
}

function acceptProgram(id: KnownAgentId, platform: string) {
  const pkg = agentDescriptor(id).nodePackage;
  return async (program: string) =>
    pkg
      ? ((await nodePackageEntry(program, pkg, platform)) ??
        (pkg.standalone ? nativeProgram(program, platform) : undefined))
      : program;
}

/** The requested stock CLI, rechecked at create and at launch just like PATH detection. */
export async function resolveKnownAgentProgram(
  id: KnownAgentId,
  command: string,
  deps: LaunchDeps,
) {
  if (/[\p{Cc}\p{Cf}]/u.test(command)) return;
  const windows = deps.platform === "win32";
  const isAbsolutePath = windows ? win32.isAbsolute : isAbsolute;
  const name = (windows ? win32.basename(command) : basename(command))
    .replace(windows ? /\.(exe|cmd)$/i : /$/, "")
    .toLowerCase();
  if (!agentDescriptor(id).commands.includes(name)) return;
  if (!isAbsolutePath(command))
    return (windows ? command.toLowerCase() : command) === name
      ? findAgentProgram(id, deps)
      : undefined;

  // The ChatGPT bundle's launcher is a shell shim. Use its packaged native executable directly
  // (verified against codex-cli/codex-package.json and the bundle's own bin/codex launcher).
  const program =
    id === "codex" &&
    deps.platform === "darwin" &&
    command.endsWith("/Contents/Resources/codex-cli/bin/codex")
      ? join(dirname(dirname(command)), ...codexBundleBinary.slice(1))
      : command;
  const resolved = await executable(program, deps.platform);
  const dataDir = await realpath(deps.dataDir).catch(() => deps.dataDir);
  if (!resolved || inside(dataDir, resolved, deps.platform)) return;
  const accepted = await acceptProgram(id, deps.platform)(resolved);
  const canonical = accepted && (await realpath(accepted).catch(() => undefined));
  return canonical && !inside(dataDir, canonical, deps.platform) ? canonical : undefined;
}

export async function findAgentProgram(
  id: KnownAgentId,
  deps: LaunchDeps,
  registeredPath?: readonly string[],
): Promise<string | undefined> {
  const fromPath = await findOnPath(
    agentDescriptor(id).commands,
    deps,
    acceptProgram(id, deps.platform),
    registeredPath,
  );
  if (fromPath || id !== "codex") return fromPath;

  if (deps.platform === "win32") {
    const localAppData = Object.entries(deps.env).find(
      ([key]) => key.toUpperCase() === "LOCALAPPDATA",
    )?.[1];
    if (localAppData) return codexWindowsDesktopProgram(localAppData, deps);
  }
  if (deps.platform === "darwin") {
    for (const applications of ["/Applications", join(deps.userHome, "Applications")]) {
      for (const bundle of ["ChatGPT.app", "Codex.app"]) {
        const resources = join(applications, bundle, "Contents", "Resources");
        // Current nested CLI bundle, plus the standalone Codex app's earlier Resources/codex.
        for (const candidate of [join(resources, ...codexBundleBinary), join(resources, "codex")]) {
          const program = await resolveKnownAgentProgram(id, candidate, deps);
          if (program) return program;
        }
      }
    }
  }
  return undefined;
}

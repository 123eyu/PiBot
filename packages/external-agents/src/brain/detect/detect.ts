// Detection happens when the user opens the "external agents" category, the settings page, or
// the welcome model step. It looks up exact command names on PATH (never `codex*` wrappers), then
// in common install folders and desktop-app bundles (an app started from the Dock gets a minimal
// PATH; no login shell is started and no shell profile is read), and runs `--version` inside the
// agent's sandbox with no network. It reads no account or chat data.
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, delimiter as posixDelimiter, win32 } from "node:path";
import {
  isWindowsCommandInterpreter,
  windowsAdapterBinary,
  windowsAgentFileVersions,
  windowsInstalledPath,
  windowsQwenStandalone,
} from "@pibot/execution";
import {
  AGENTS,
  agentDescriptor,
  type CustomAgent,
  customAgentCommandIssue,
  type KnownAgentId,
  presetCommand,
} from "@pibot/external-agents-contract";
import { type LaunchDeps, launchAgent } from "../acp/launch.ts";
import {
  commonDirs,
  findBundledAgentPrograms,
  insidePath,
  probeExecutable,
  resolveStandaloneNodeWrapper,
  resolveWindowsNodeCmd,
} from "./install-dirs.ts";
import { agentNodeVersion, type NodePackage } from "./npm-package.ts";

/** Cursor took 3.3 s alone on an idle Mac (2026-11-14) and timed out at 10 s while the app ran. */
const VERSION_TIMEOUT_MS = 25_000;

async function executable(path: string, platform: string) {
  return (await probeExecutable(path, platform))?.path;
}

/**
 * First match of `names` on PATH, then in the common folders, as the launchable program path.
 * `accept` maps a match to the path to use, or refuses it (the next match is tried).
 */
async function* programsOnPath(
  names: readonly string[],
  deps: Pick<LaunchDeps, "env" | "platform" | "dataDir" | "userHome">,
  accept: (path: string) => Promise<string | undefined> = async (path) => path,
  registeredPath?: readonly string[],
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const env = Object.fromEntries(
    Object.entries(deps.env).map(([key, value]) => [key.toUpperCase(), value]),
  );
  const delimiter = deps.platform === "win32" ? ";" : posixDelimiter;
  const absolute = deps.platform === "win32" ? win32.isAbsolute : isAbsolute;
  const dirs = [
    ...new Set([
      ...(env.PATH ?? "").split(delimiter),
      ...(deps.platform === "win32"
        ? (registeredPath ?? (await windowsInstalledPath(env, signal)))
        : []),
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
    const found = await Promise.all(candidates.map((path) => probeExecutable(path, deps.platform)));
    for (const hit of found) {
      signal?.throwIfAborted();
      // Never treat something inside Pi Bot's own data as the user's agent.
      if (
        !hit ||
        insidePath(dataDir, hit.resolved, deps.platform) ||
        insidePath(deps.dataDir, hit.resolved, deps.platform) ||
        insidePath(dataDir, hit.path, deps.platform) ||
        insidePath(deps.dataDir, hit.path, deps.platform)
      )
        continue;
      const accepted = await accept(hit.path);
      if (!accepted) continue;
      // Preserve a Volta shim path when accept() kept it unchanged; otherwise use its realpath.
      const resolved = await realpath(accepted).catch(() => undefined);
      if (!resolved || insidePath(dataDir, resolved, deps.platform)) continue;
      yield accepted === hit.path ? hit.path : resolved;
    }
  }
}

export async function findOnPath(
  names: readonly string[],
  deps: Pick<LaunchDeps, "env" | "platform" | "dataDir" | "userHome">,
  accept?: (path: string) => Promise<string | undefined>,
  registeredPath?: readonly string[],
  signal?: AbortSignal,
) {
  for await (const program of programsOnPath(names, deps, accept, registeredPath, signal)) {
    return program;
  }
  return undefined;
}

/**
 * The entry script of an npm-published agent, or undefined when the command found is some other
 * program of the same name. macOS / Linux: the resolved command is the entry itself (npm, pnpm
 * and the Node managers link it) or a verified standalone wrapper. Windows: an npm/pnpm/standalone
 * `.cmd` shim resolving to the package's entry script.
 */
async function nodePackageEntry(command: string, pkg: NodePackage, platform: string, home: string) {
  const entry =
    platform === "win32"
      ? await resolveWindowsNodeCmd(command, pkg)
      : (await agentNodeVersion(command, pkg, platform)) !== undefined
        ? command
        : await resolveStandaloneNodeWrapper(command, pkg, platform, home);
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
  custom: Pick<CustomAgent, "command" | "presetId"> & Partial<Pick<CustomAgent, "args">>,
  deps: Pick<LaunchDeps, "env" | "platform" | "dataDir" | "userHome">,
) {
  if (custom.presetId && custom.command !== presetCommand(custom.presetId, deps.platform))
    return undefined;
  const issue = customAgentCommandIssue(custom.command, custom.args ?? [], deps.platform);
  if (issue === "systemShell" || issue === "shellScript") return undefined;
  const absolute = deps.platform === "win32" ? win32.isAbsolute : isAbsolute;
  if (!absolute(custom.command) && /[\\/]/.test(custom.command)) return undefined;
  const program = absolute(custom.command)
    ? await executable(custom.command, deps.platform)
    : await findOnPath(
        [deps.platform === "win32" ? custom.command.replace(/\.(exe|cmd)$/i, "") : custom.command],
        deps,
      );
  if (program && deps.platform === "win32" && isWindowsCommandInterpreter(program, deps.env))
    return undefined;
  return program;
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
    const dispose: (() => void)[] = [];
    try {
      return await new Promise<string | null>((resolve) => {
        const aborted = () => resolve(null);
        deadline.addEventListener("abort", aborted, { once: true });
        dispose.push(() => deadline.removeEventListener("abort", aborted));
        // The connector can deliver buffered stdout or an exit inside the registration call.
        dispose.push(
          stream.onMessage((line) => {
            // biome-ignore lint/suspicious/noControlCharactersInRegex: strip terminal escapes.
            const text = line.replace(/[\u0000-\u001f\u007f]/g, "").trim();
            if (text) resolve(text.slice(0, 100));
          }),
        );
        dispose.push(stream.onClose(() => resolve(null)));
        if (deadline.aborted) aborted();
      });
    } finally {
      for (const detach of dispose) detach();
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
    const version =
      /^(v?\d+\.\d+\.\d+(?:-[\w.-]+)?)-(?:aarch64|arm64|x86_64|x64)(?:-[\w.-]+)?$/.exec(at(3))?.[1];
    if (version) return `codex-cli ${version}`;
  }
  return undefined;
}

/**
 * `--version` results by program file (canonical path, size, mtime, inode): an unchanged binary
 * never starts a process again, also after a restart (a small JSON file in Pi Bot's data).
 */
export class VersionCache {
  private entries?: Promise<Map<string, string | null>>;
  private writes = Promise.resolve();
  private closed = false;

  /** Drain accepted writes. A probe that outlives its owner must not recreate the cache. */
  close() {
    this.closed = true;
    return this.writes;
  }

  constructor(private readonly file: string) {}
  private load() {
    this.entries ??= readFile(this.file, "utf8")
      .then((text) => {
        const parsed: unknown = JSON.parse(text);
        return new Map(
          parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? Object.entries(parsed).filter(
                (entry): entry is [string, string | null] =>
                  typeof entry[1] === "string" || entry[1] === null,
              )
            : [],
        );
      })
      .catch(() => new Map<string, string | null>());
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
    if (this.closed) return;
    const write = this.writes.then(async () => {
      const entries = await this.load();
      entries.set(key, version);
      // Bounded: old program versions fall out first.
      while (entries.size > 32) entries.delete(entries.keys().next().value as string);
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
      const temporary = `${this.file}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(Object.fromEntries(entries)), { mode: 0o600 });
      await rename(temporary, this.file);
    });
    this.writes = write.catch(() => undefined);
    return write;
  }
}

/** npm packages the agents' Windows installs come from (`<prefix>\\<name>.cmd` shims). */
const NPM_PACKAGES: Partial<Record<KnownAgentId, readonly string[]>> = {
  codex: ["@openai/codex"],
  claude: ["@anthropic-ai/claude-code"],
  opencode: ["@opencode/cli", "opencode-ai"],
};

/**
 * Windows: an npm shim's version from its package.json, read without starting anything (W6: the
 * card had no version on Windows because the sandboxed probe does not exist there).
 */
async function npmShimVersion(agentId: KnownAgentId, program: string) {
  const names = NPM_PACKAGES[agentId];
  if (!names?.length) return undefined;
  if (agentId === "codex" && /\.exe$/i.test(program)) {
    const pkg = win32.dirname(win32.dirname(win32.dirname(win32.dirname(program))));
    const file = win32.join(pkg, "package.json");
    const bundled =
      /\\vendor\\(?:aarch64|x86_64)-pc-windows-msvc\\(?:bin|codex)\\codex\.exe$/i.test(program);
    if (bundled) {
      try {
        const parsed = JSON.parse(await readFile(file, "utf8")) as {
          name?: unknown;
          version?: unknown;
        };
        if (
          typeof parsed.name === "string" &&
          /^@openai\/codex(?:-win32-(?:arm64|x64))?$/.test(parsed.name) &&
          typeof parsed.version === "string" &&
          /^[0-9][0-9A-Za-z.+-]{0,60}$/.test(parsed.version)
        )
          return parsed.version.replace(/-win32-(?:arm64|x64)$/, "");
      } catch {
        // The native binary can still declare a version resource or answer --version.
      }
    }
  }
  if (!/\.cmd$/i.test(program)) return undefined;
  for (const name of names) {
    const file = win32.join(
      win32.dirname(program),
      "node_modules",
      ...name.split("/"),
      "package.json",
    );
    try {
      const parsed = JSON.parse(await readFile(file, "utf8")) as { version?: unknown };
      if (typeof parsed.version === "string" && /^[0-9][0-9A-Za-z.+-]{0,60}$/.test(parsed.version))
        return parsed.version;
    } catch {
      // No package.json there (another kind of install): try the next package name.
    }
  }
  return undefined;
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
  fileVersion?: string,
) {
  const fromPath =
    versionFromPath(agentId, program) ??
    (await nodePackageVersion(agentId, program, deps.platform)) ??
    (deps.platform === "win32"
      ? agentId === "qwen"
        ? (await windowsQwenStandalone(program, signal))?.version
        : await npmShimVersion(agentId, program)
      : undefined) ??
    fileVersion;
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

function acceptProgram(id: KnownAgentId, deps: LaunchDeps, signal: AbortSignal) {
  const pkg = agentDescriptor(id).nodePackage;
  if (pkg) {
    return async (path: string) =>
      (await nodePackageEntry(path, pkg, deps.platform, deps.userHome)) ??
      (deps.platform === "win32" && id === "qwen" && (await windowsQwenStandalone(path, signal))
        ? path
        : pkg.standalone
          ? nativeProgram(path, deps.platform)
          : undefined);
  }
  if (deps.platform === "win32" && (id === "codex" || id === "claude")) {
    return async (path: string) => {
      if (!/\.cmd$/i.test(path)) return path;
      // The upstream adapters take a binary path, not a shell invocation with arguments.
      return windowsAdapterBinary(id, path, deps.env, signal);
    };
  }
  return async (path: string) => path;
}

/** The requested stock CLI, rechecked at create and at launch just like PATH detection. */
export async function resolveKnownAgentProgram(
  id: KnownAgentId,
  command: string,
  deps: LaunchDeps,
  signal: AbortSignal = AbortSignal.timeout(VERSION_TIMEOUT_MS),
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
      ? findAgentProgram(id, deps, undefined, signal)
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
  if (
    !resolved ||
    insidePath(dataDir, resolved, deps.platform) ||
    insidePath(deps.dataDir, resolved, deps.platform)
  )
    return;
  const accepted = await acceptProgram(id, deps, signal)(resolved);
  const canonical = accepted && (await realpath(accepted).catch(() => undefined));
  return canonical &&
    !insidePath(dataDir, canonical, deps.platform) &&
    !insidePath(deps.dataDir, canonical, deps.platform)
    ? canonical
    : undefined;
}

export async function agentPrograms(
  id: KnownAgentId,
  deps: LaunchDeps,
  registeredPath?: readonly string[],
  signal: AbortSignal = AbortSignal.timeout(VERSION_TIMEOUT_MS),
) {
  const descriptor = agentDescriptor(id);
  const accept = acceptProgram(id, deps, signal);
  const candidates = new Set<string>();
  for await (const program of programsOnPath(
    descriptor.commands,
    deps,
    accept,
    registeredPath,
    signal,
  ))
    candidates.add(program);
  for (const program of await findBundledAgentPrograms(id, deps, signal)) candidates.add(program);
  if (id === "codex" && deps.platform === "darwin") {
    for (const applications of ["/Applications", join(deps.userHome, "Applications")]) {
      for (const bundle of ["ChatGPT.app", "Codex.app"]) {
        const resources = join(applications, bundle, "Contents", "Resources");
        // Current nested CLI bundle, plus the standalone Codex app's earlier Resources/codex.
        for (const candidate of [join(resources, ...codexBundleBinary), join(resources, "codex")]) {
          const program = await resolveKnownAgentProgram(id, candidate, deps, signal);
          if (program) candidates.add(program);
        }
      }
    }
  }
  signal.throwIfAborted();
  return [...candidates];
}

export interface AgentInstallation {
  program: string;
  version: string | null;
}

/** Numeric versions, with the release after its prereleases. Unversioned hits keep search order. */
function compareVersions(left: AgentInstallation, right: AgentInstallation) {
  const parse = (version: string | null) =>
    /\bv?(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?/u.exec(version ?? "");
  const a = parse(left.version);
  const b = parse(right.version);
  if (!a || !b) return Number(!!b) - Number(!!a);
  for (const part of [1, 2, 3]) {
    const delta = Number(b[part]) - Number(a[part]);
    if (delta) return delta;
  }
  const prerelease = (a[4] ?? "").split(".");
  const other = (b[4] ?? "").split(".");
  if (!a[4] || !b[4]) return Number(!!a[4]) - Number(!!b[4]);
  for (let i = 0; i < Math.max(prerelease.length, other.length); i++) {
    const x = prerelease[i];
    const y = other[i];
    if (x === y) continue;
    if (!x || !y) return x ? -1 : 1;
    const numeric = /^\d+$/;
    if (numeric.test(x) && numeric.test(y)) return Number(y) - Number(x);
    if (numeric.test(x) !== numeric.test(y)) return numeric.test(x) ? 1 : -1;
    return x < y ? 1 : -1;
  }
  return 0;
}

export async function rankAgentPrograms(
  id: KnownAgentId,
  deps: LaunchDeps,
  programs: readonly string[],
  signal: AbortSignal,
  cache?: VersionCache,
  confirmedUnisolated = false,
) {
  const installed: AgentInstallation[] = [];
  const windowsVersions =
    deps.platform === "win32"
      ? await windowsAgentFileVersions(programs, deps.env, signal)
      : new Map<string, string>();
  // Bound concurrent probes. Static metadata and cached versions need no agent process.
  for (let start = 0; start < programs.length; start += 4) {
    signal.throwIfAborted();
    const batch = await Promise.all(
      programs.slice(start, start + 4).map(async (program) => ({
        program,
        version: await agentVersion(
          deps,
          id,
          program,
          signal,
          cache,
          confirmedUnisolated,
          windowsVersions.get(program),
        ).catch(() => {
          // File metadata is optional; a candidate may disappear between enumeration and probing.
          signal.throwIfAborted();
          return null;
        }),
      })),
    );
    installed.push(...batch);
  }
  return installed.sort(compareVersions);
}

export async function findAgentProgram(
  id: KnownAgentId,
  deps: LaunchDeps,
  registeredPath?: readonly string[],
  signal: AbortSignal = AbortSignal.timeout(VERSION_TIMEOUT_MS),
  cache?: VersionCache,
  confirmedUnisolated = false,
) {
  const candidates = await agentPrograms(id, deps, registeredPath, signal);
  if (candidates.length < 2) return candidates[0];
  return (await rankAgentPrograms(id, deps, candidates, signal, cache, confirmedUnisolated))[0]
    ?.program;
}

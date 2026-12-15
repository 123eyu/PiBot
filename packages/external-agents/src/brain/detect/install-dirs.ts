// Read-only discovery of official installer folders, version managers, and desktop-app-bundled
// agent CLIs. Never starts a login shell and never reads agent accounts, config or chat data.
import { constants } from "node:fs";
import { access, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, win32 } from "node:path";
import { findWindowsStoreCodex } from "@pibot/execution";
import type { KnownAgentId } from "@pibot/external-agents-contract";
import type { LaunchDeps } from "../acp/launch.ts";
import { agentNodeVersion, type NodePackage } from "./npm-package.ts";

const MAX_SHIM_BYTES = 8 * 1024;
const MAX_VERSION_DIRS = 64;

/** `path` is `root` or below it, compared by path segments (never a string prefix). */
export function insidePath(root: string, path: string, platform: string) {
  const rel = platform === "win32" ? win32.relative(root, path) : relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function compareSemverDesc(a: string, b: string) {
  const parts = (name: string) => name.replace(/^v/, "").split(/[.-]/).slice(0, 3).map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    const diff = (y[i] ?? 0) - (x[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}

/** Newest `~/.nvm/versions/node/v*` first (numeric compare), as their `bin` folders. */
async function nvmBins(home: string) {
  const root = join(home, ".nvm", "versions", "node");
  const versions = await readdir(root).catch(() => [] as string[]);
  return versions
    .filter((name) => /^v\d+\.\d+\.\d+$/.test(name))
    .sort(compareSemverDesc)
    .slice(0, MAX_VERSION_DIRS)
    .map((name) => join(root, name, "bin"));
}

/** Newest fnm-installed Node versions first, without starting a shell. */
async function fnmBins(
  platform: string,
  home: string,
  env: Readonly<Record<string, string | undefined>>,
) {
  const roots =
    platform === "win32"
      ? [...(env.APPDATA ? [win32.join(env.APPDATA, "fnm", "node-versions")] : [])]
      : [
          ...(platform === "darwin"
            ? [join(home, "Library", "Application Support", "fnm", "node-versions")]
            : [join(home, ".local", "share", "fnm", "node-versions")]),
          join(home, ".fnm", "node-versions"),
        ];
  const join_ = platform === "win32" ? win32.join : join;
  const dirs: string[] = [];
  for (const root of roots) {
    const versions = await readdir(root).catch(() => [] as string[]);
    const sorted = versions
      .filter((name) => /^v?\d+\.\d+\.\d+/.test(name))
      .sort(compareSemverDesc)
      .slice(0, MAX_VERSION_DIRS);
    for (const version of sorted) {
      dirs.push(
        platform === "win32"
          ? join_(root, version, "installation")
          : join_(root, version, "installation", "bin"),
      );
    }
  }
  return dirs;
}

/** Where official installers, package managers and Node managers put commands, after PATH. */
export async function commonDirs(
  platform: string,
  home: string,
  env: Readonly<Record<string, string | undefined>>,
) {
  if (platform === "win32") {
    const profile = env.USERPROFILE ?? home;
    const local = env.LOCALAPPDATA;
    const roaming = env.APPDATA;
    const programData = env.PROGRAMDATA;
    return [
      win32.join(profile, ".local", "bin"),
      ...(roaming ? [win32.join(roaming, "npm")] : []),
      ...(local ? [win32.join(local, "pnpm")] : []),
      ...(local ? [win32.join(local, "Microsoft", "WinGet", "Links")] : []),
      ...(env.PROGRAMFILES ? [win32.join(env.PROGRAMFILES, "WinGet", "Links")] : []),
      // Official Windows CLI installers for built-in and preset external agents.
      ...(local ? [win32.join(local, "Programs", "OpenAI", "Codex", "bin")] : []),
      ...(local ? [win32.join(local, "Programs", "OpenAI", "ChatGPT", "bin")] : []),
      ...(local ? [win32.join(local, "cursor-agent")] : []),
      win32.join(profile, ".claude", "local"),
      ...(local ? [win32.join(local, "agy", "bin")] : []),
      win32.join(profile, ".kimi-code", "bin"),
      ...(local ? [win32.join(local, "qwen-code", "bin")] : []),
      ...(local ? [win32.join(local, "copilot-cli")] : []),
      ...(local ? [win32.join(local, "GitHubCopilotCLI")] : []),
      win32.join(profile, ".kiro", "bin"),
      win32.join(profile, "bin"),
      ...(local ? [win32.join(local, "omp")] : []),
      ...(local ? [win32.join(local, "Programs", "muse")] : []),
      win32.join(profile, ".grok", "bin"),
      win32.join(profile, ".grok"),
      win32.join(profile, ".amp", "bin"),
      win32.join(profile, "goose"),
      ...(local ? [win32.join(local, "Programs", "Goose", "resources", "bin")] : []),
      win32.join(profile, "scoop", "shims"),
      ...(env.SCOOP ? [win32.join(env.SCOOP, "shims")] : []),
      ...(env.SCOOP_GLOBAL ? [win32.join(env.SCOOP_GLOBAL, "shims")] : []),
      ...(programData ? [win32.join(programData, "scoop", "shims")] : []),
      ...(programData ? [win32.join(programData, "chocolatey", "bin")] : []),
      win32.join(profile, ".bun", "bin"),
      win32.join(profile, ".opencode", "bin"),
      ...(local ? [win32.join(local, "Volta", "bin")] : []),
      ...(local ? [win32.join(local, "mise", "shims")] : []),
      win32.join(profile, ".local", "share", "mise", "shims"),
      ...(env.NVM_SYMLINK && win32.isAbsolute(env.NVM_SYMLINK) ? [env.NVM_SYMLINK] : []),
      ...(await fnmBins(platform, home, env)),
      win32.join(profile, ".cargo", "bin"),
      win32.join(profile, "go", "bin"),
    ];
  }
  return [
    join(home, ".local", "bin"),
    join(home, ".opencode", "bin"),
    join(home, ".claude", "local"),
    join(home, ".kimi-code", "bin"),
    join(home, ".local", "share", "agy", "bin"),
    join(home, ".kilo", "bin"),
    join(home, ".amp", "bin"),
    join(home, ".grok", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".volta", "bin"),
    join(home, ".npm-global", "bin"),
    ...(platform === "darwin" ? [join(home, "Library", "pnpm")] : []),
    join(home, ".local", "share", "pnpm"),
    join(home, ".local", "share", "mise", "shims"),
    join(home, ".asdf", "shims"),
    ...(await nvmBins(home)),
    ...(await fnmBins(platform, home, env)),
    join(home, ".cargo", "bin"),
    join(home, "go", "bin"),
    join(home, ".nix-profile", "bin"),
    "/run/current-system/sw/bin",
    ...(platform === "darwin"
      ? ["/opt/homebrew/bin", "/Applications/Goose.app/Contents/Resources/bin"]
      : []),
    "/usr/local/bin",
    ...(platform === "linux" ? ["/home/linuxbrew/.linuxbrew/bin", "/snap/bin"] : []),
  ];
}

/**
 * Checks whether a candidate path is an executable file.
 * Preserves Volta's multicall shim path (whose realpath is `volta-shim`) so `argv[0]` keeps the
 * tool name, while always returning `resolved` for security boundary checks.
 */
export async function probeExecutable(
  path: string,
  platform: string,
): Promise<{ path: string; resolved: string } | undefined> {
  try {
    const resolved = await realpath(path);
    if (!(await stat(resolved)).isFile()) return undefined;
    if (platform !== "win32") await access(resolved, constants.X_OK);
    const base = (
      platform === "win32" ? win32.basename(resolved) : basename(resolved)
    ).toLowerCase();
    // Volta symlinks every managed tool to `volta-shim`; executing the resolved target loses the tool name.
    const launchPath = base === "volta-shim" || base === "volta-shim.exe" ? path : resolved;
    return { path: launchPath, resolved };
  } catch {
    // Not there, not a file or not executable: the next candidate may have it.
    return undefined;
  }
}

/** Bounded 1-level scan for a file inside versioned or hashed subdirectories, newest first. */
async function findInVersionedSubdirs(
  parent: string,
  relativeTarget: readonly string[],
  platform: string,
  dataDir: string,
  rawDataDir: string,
  sortMode: "mtime" | "semver",
) {
  const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
  const dirs = entries.filter((entry) => entry.isDirectory()).slice(0, MAX_VERSION_DIRS);
  if (!dirs.length) return [];
  const join_ = platform === "win32" ? win32.join : join;
  let ordered: string[];
  if (sortMode === "semver") {
    ordered = dirs.map((entry) => entry.name).sort(compareSemverDesc);
  } else {
    const withMtime = await Promise.all(
      dirs.map(async (entry) => ({
        name: entry.name,
        mtime: await stat(join_(parent, entry.name)).then(
          (info) => info.mtimeMs,
          () => 0,
        ),
      })),
    );
    ordered = withMtime.sort((a, b) => b.mtime - a.mtime).map((entry) => entry.name);
  }
  const programs: string[] = [];
  for (const name of ordered) {
    const candidate = join_(parent, name, ...relativeTarget);
    const hit = await probeExecutable(candidate, platform);
    if (
      hit &&
      !insidePath(dataDir, hit.resolved, platform) &&
      !insidePath(rawDataDir, hit.resolved, platform)
    )
      programs.push(hit.path);
  }
  return programs;
}

async function bundledExecutables(
  candidates: readonly string[],
  platform: string,
  dataDir: string,
  rawDataDir: string,
) {
  const programs: string[] = [];
  for (const candidate of candidates) {
    const hit = await probeExecutable(candidate, platform);
    if (
      hit &&
      !insidePath(dataDir, hit.resolved, platform) &&
      !insidePath(rawDataDir, hit.resolved, platform)
    )
      programs.push(hit.path);
  }
  return programs;
}

/**
 * Desktop-app-bundled CLIs outside PATH (for example the ChatGPT/Codex desktop
 * app, Microsoft Store Codex, Claude Desktop, Cursor.app and Antigravity.app). Strictly read-only.
 */
export async function findBundledAgentPrograms(
  id: KnownAgentId,
  deps: Pick<LaunchDeps, "env" | "platform" | "dataDir" | "userHome">,
  signal?: AbortSignal,
): Promise<string[]> {
  const env = Object.fromEntries(
    Object.entries(deps.env).map(([key, value]) => [key.toUpperCase(), value]),
  );
  const dataDir = await realpath(deps.dataDir).catch(() => deps.dataDir);
  if (deps.platform === "win32") {
    if (id === "codex") {
      const programs: string[] = [];
      // ChatGPT / Codex desktop app stages hashed CLI folders under %LOCALAPPDATA%\OpenAI\{Codex,ChatGPT}\bin.
      if (env.LOCALAPPDATA) {
        for (const product of ["Codex", "ChatGPT"] as const) {
          const codexBin = win32.join(env.LOCALAPPDATA, "OpenAI", product, "bin");
          programs.push(
            ...(await bundledExecutables(
              [win32.join(codexBin, "codex.exe")],
              "win32",
              dataDir,
              deps.dataDir,
            )),
            ...(await findInVersionedSubdirs(
              codexBin,
              ["codex.exe"],
              "win32",
              dataDir,
              deps.dataDir,
              "mtime",
            )),
          );
        }
      }
      // Microsoft Store ChatGPT / Codex package (OpenAI.Codex / OpenAI.ChatGPT*), queried without starting the app.
      const store = await findWindowsStoreCodex(deps.env, signal);
      if (
        store &&
        !insidePath(dataDir, store, "win32") &&
        !insidePath(deps.dataDir, store, "win32")
      )
        programs.push(store);
      return programs;
    }
    if (id === "claude") {
      const programs: string[] = [];
      if (env.APPDATA) {
        programs.push(
          ...(await findInVersionedSubdirs(
            win32.join(env.APPDATA, "Claude", "claude-code"),
            ["claude.exe"],
            "win32",
            dataDir,
            deps.dataDir,
            "semver",
          )),
        );
      }
      // MSIX / Store Claude Desktop virtualizes Roaming AppData under LocalCache\Roaming.
      if (env.LOCALAPPDATA) {
        programs.push(
          ...(await findInVersionedSubdirs(
            win32.join(
              env.LOCALAPPDATA,
              "Packages",
              "Claude_pzs8sxrjxfjjc",
              "LocalCache",
              "Roaming",
              "Claude",
              "claude-code",
            ),
            ["claude.exe"],
            "win32",
            dataDir,
            deps.dataDir,
            "semver",
          )),
        );
      }
      return programs;
    }
    if (id === "opencode" && env.LOCALAPPDATA) {
      const roots = [
        win32.join(env.LOCALAPPDATA, "Programs", "ai.opencode.desktop", "resources"),
        win32.join(env.LOCALAPPDATA, "Programs", "OpenCode", "resources"),
        win32.join(env.LOCALAPPDATA, "Programs", "ai.opencode.desktop.staging", "resources"),
      ];
      return bundledExecutables(
        roots.flatMap((dir) => [
          win32.join(dir, "opencode-cli.exe"),
          win32.join(dir, "opencode.exe"),
        ]),
        "win32",
        dataDir,
        deps.dataDir,
      );
    }
    if (id === "antigravity") {
      const bases = [
        ...(env.LOCALAPPDATA
          ? [win32.join(env.LOCALAPPDATA, "Programs", "Antigravity", "resources", "app", "bin")]
          : []),
        ...(env.PROGRAMFILES
          ? [win32.join(env.PROGRAMFILES, "Antigravity", "resources", "app", "bin")]
          : []),
      ];
      return bundledExecutables(
        bases.flatMap((dir) => [win32.join(dir, "agy.cmd"), win32.join(dir, "agy.exe")]),
        "win32",
        dataDir,
        deps.dataDir,
      );
    }
    if (id === "cursor" && env.LOCALAPPDATA) {
      const bin = win32.join(env.LOCALAPPDATA, "Programs", "cursor", "resources", "app", "bin");
      return bundledExecutables(
        [win32.join(bin, "cursor-agent.cmd"), win32.join(bin, "cursor-agent.exe")],
        "win32",
        dataDir,
        deps.dataDir,
      );
    }
    return [];
  }
  if (deps.platform === "darwin") {
    if (id === "codex") {
      return bundledExecutables(
        [
          "/Applications/ChatGPT.app/Contents/Resources/codex",
          join(deps.userHome, "Applications", "ChatGPT.app", "Contents", "Resources", "codex"),
          "/Applications/Codex.app/Contents/Resources/codex",
          join(deps.userHome, "Applications", "Codex.app", "Contents", "Resources", "codex"),
        ],
        "darwin",
        dataDir,
        deps.dataDir,
      );
    }
    if (id === "opencode") {
      return bundledExecutables(
        [
          "/Applications/OpenCode.app/Contents/MacOS/opencode-cli",
          "/Applications/OpenCode.app/Contents/Resources/opencode-cli",
          join(deps.userHome, "Applications", "OpenCode.app", "Contents", "MacOS", "opencode-cli"),
          join(
            deps.userHome,
            "Applications",
            "OpenCode.app",
            "Contents",
            "Resources",
            "opencode-cli",
          ),
        ],
        "darwin",
        dataDir,
        deps.dataDir,
      );
    }
    if (id === "claude") {
      return findInVersionedSubdirs(
        join(deps.userHome, "Library", "Application Support", "Claude", "claude-code"),
        ["claude"],
        "darwin",
        dataDir,
        deps.dataDir,
        "semver",
      );
    }
    if (id === "cursor") {
      return bundledExecutables(
        [
          "/Applications/Cursor.app/Contents/Resources/app/bin/cursor-agent",
          join(
            deps.userHome,
            "Applications",
            "Cursor.app",
            "Contents",
            "Resources",
            "app",
            "bin",
            "cursor-agent",
          ),
        ],
        "darwin",
        dataDir,
        deps.dataDir,
      );
    }
    if (id === "antigravity") {
      return bundledExecutables(
        [
          "/Applications/Antigravity.app/Contents/Resources/app/bin/agy",
          join(
            deps.userHome,
            "Applications",
            "Antigravity.app",
            "Contents",
            "Resources",
            "app",
            "bin",
            "agy",
          ),
        ],
        "darwin",
        dataDir,
        deps.dataDir,
      );
    }
  }
  return [];
}

/**
 * Resolves a Windows `.cmd` shim (stock npm, pnpm global, or standalone Qwen installer) to the
 * verified JS entry script of `pkg`, reading at most 8 KB of shim text and never executing it.
 */
export async function resolveWindowsNodeCmd(command: string, pkg: NodePackage) {
  if (!/\.cmd$/i.test(command)) return undefined;
  const dir = win32.dirname(command);
  const stock = win32.join(dir, "node_modules", ...pkg.name.split("/"), ...pkg.bin.split("/"));
  if ((await agentNodeVersion(stock, pkg, "win32")) !== undefined) return stock;
  // Parse relative `%dp0%\...` or `%~dp0...` script targets written by pnpm and standalone shims.
  const text = await readFile(command, "utf8")
    .then((value) => (value.length <= MAX_SHIM_BYTES ? value : ""))
    .catch(() => "");
  if (!text) return undefined;
  const binLeaf = pkg.bin.split("/").at(-1) ?? pkg.bin;
  const matches = text.matchAll(/%(?:~?dp0|basedir)%[\\/]+([^"\r\n]+)/gi);
  for (const match of matches) {
    const rel = match[1]?.trim().replace(/^["']|["']$/g, "");
    if (!rel?.toLowerCase().endsWith(binLeaf.toLowerCase())) continue;
    const candidate = win32.resolve(dir, rel);
    if ((await agentNodeVersion(candidate, pkg, "win32")) !== undefined) return candidate;
  }
  return undefined;
}

/**
 * Accepts Qwen Code's official standalone shell wrapper on macOS / Linux (`~/.local/bin/qwen`
 * invoking `~/.local/lib/qwen-code`), verifying `package.json` matches `@qwen-code/qwen-code`.
 */
export async function resolveStandaloneNodeWrapper(
  command: string,
  pkg: NodePackage,
  platform: string,
  home: string,
) {
  if (platform === "win32" || pkg.name !== "@qwen-code/qwen-code") return undefined;
  const entry = join(home, ".local", "lib", "qwen-code", ...pkg.bin.split("/"));
  if ((await agentNodeVersion(entry, pkg, platform)) === undefined) return undefined;
  const text = await readFile(command, "utf8")
    .then((value) => (value.length <= MAX_SHIM_BYTES ? value : ""))
    .catch(() => "");
  return text.includes("qwen-code") ? entry : undefined;
}

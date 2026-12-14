import { open, readdir, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { win32 } from "node:path";
import { ConnectorStartError } from "../connectors/connector-diagnosis.ts";
import { windowsSystemRoot } from "../core/windows-environment.ts";
import { windowsInstalledPath } from "./windows-install-path.ts";

const SHIM_BYTES = 16 * 1024;

async function file(path: string) {
  const resolved = await realpath(path).catch(() => undefined);
  return resolved && (await stat(resolved).catch(() => undefined))?.isFile() ? resolved : undefined;
}

async function shimText(path: string) {
  const handle = await open(path, "r").catch(() => undefined);
  if (!handle) return "";
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > SHIM_BYTES) return "";
    const bytes = Buffer.alloc(SHIM_BYTES + 1);
    const { bytesRead } = await handle.read(bytes);
    return bytesRead <= SHIM_BYTES ? bytes.toString("utf8", 0, bytesRead) : "";
  } finally {
    await handle.close();
  }
}

function relativeTarget(folder: string, expression: string) {
  // Stock npm/pnpm and vendor launchers declare literal paths relative to the shim.
  // A batch program is never evaluated, including variable substitution and redirections.
  const relative = /^%(?:~dp0|dp0%|basedir%)[\\/]*([^%!"<>|:*?\r\n]+)$/i.exec(expression)?.[1];
  return relative && !win32.isAbsolute(relative) ? win32.resolve(folder, relative) : undefined;
}

async function nodeOnPath(folder: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const path = Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1];
  const find = async (locations: readonly string[]) => {
    for (const location of locations) {
      signal.throwIfAborted();
      const dir = location.replace(/^"|"$/g, "");
      if (!win32.isAbsolute(dir)) continue;
      const node = await file(win32.join(dir, "node.exe"));
      if (node) return node;
    }
    return undefined;
  };
  return (
    (await find([folder, ...(path ?? "").split(";")])) ??
    find(await windowsInstalledPath(env, signal))
  );
}

async function cursorShim(folder: string, text: string, signal: AbortSignal) {
  // Cursor's current installer publishes a native launcher. Older launchers delegated to
  // PowerShell and picked a versioned Node runtime and index.js next to each other.
  if (win32.basename(folder).toLowerCase() !== "cursor-agent" || !/\.ps1\b/i.test(text))
    return undefined;
  const native = await file(win32.join(folder, "cursor-agent.exe"));
  if (native) return { command: native, prefix: [] };
  const versions = win32.join(folder, "versions");
  const dirs = await readdir(versions, { withFileTypes: true }).catch(() => []);
  const names = dirs
    .filter((dir) => dir.isDirectory() && /^\d+\.\d+\.\d+(?:-[a-z\d.-]+)?$/i.test(dir.name))
    .map((dir) => dir.name)
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  for (const name of names) {
    signal.throwIfAborted();
    const command = await file(win32.join(versions, name, "node.exe"));
    const entry = await file(win32.join(versions, name, "index.js"));
    if (command && entry) return { command, prefix: [entry] };
  }
  return undefined;
}

export function isWindowsCommandInterpreter(path: string, env: NodeJS.ProcessEnv) {
  const normalized = win32.normalize(path).toLowerCase();
  if (/^cmd(?:\.exe)?$/.test(normalized)) return true;
  const root = windowsSystemRoot(env);
  return ["System32", "SysWOW64", "Sysnative"].some(
    (folder) => normalized === win32.join(root, folder, "cmd.exe").toLowerCase(),
  );
}

function spawnFailure(): never {
  throw new ConnectorStartError("process_spawn_failed", {
    exited: false,
    exitCode: null,
    signal: null,
    hostFailed: false,
    spawnFailed: true,
    outsideSandbox: true,
    stderrTail: "",
    denials: [],
  });
}

function shimTargets(text: string, folder: string) {
  const scripts = new Set<string>();
  const programs = new Set<string>();
  // Match only a recognized Node invocation or a direct executable forwarding the original
  // argument list. pnpm may repeat the same entry for the local and PATH Node branches.
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(
      /^\s*endlocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & (?:set PATHEXT=%PATHEXT:;\.JS;=;% & )?/i,
      "",
    );
    const node =
      /^\s*@?(?:"(?:%_prog%|%(?:~dp0|dp0%|basedir%)[\\/]*node\.exe|node(?:\.exe)?)"|node(?:\.exe)?)\s+"([^"]+)"\s+%\*\s*$/i.exec(
        line,
      );
    const entry = node?.[1] && relativeTarget(folder, node[1]);
    if (entry && /\.[cm]?js$/i.test(entry)) scripts.add(entry);
    const program = /^\s*@?(?:call\s+)?"([^"]+\.exe)"\s+%\*\s*$/i.exec(line);
    const target = program?.[1] && relativeTarget(folder, program[1]);
    if (
      target &&
      !/^(?:node|cmd|powershell|pwsh|wscript|cscript)\.exe$/i.test(win32.basename(target))
    )
      programs.add(target);
  }
  return { scripts, programs };
}

/** New standalone Qwen installations put a forwarding shim on PATH and ship their own runtime. */
export async function windowsQwenStandalone(shim: string, signal: AbortSignal) {
  if (!/^qwen\.cmd$/i.test(win32.basename(shim))) return undefined;
  const forwarding = await shimText(shim).catch(() => "");
  const target = /^\s*@?call "([a-z]:[\\/][^"%!\r\n]+[\\/]bin[\\/]qwen\.cmd)" +%\*\s*$/im.exec(
    forwarding,
  )?.[1];
  const launcher = target ?? shim;
  const root = win32.dirname(win32.dirname(launcher));
  const text = target ? await shimText(target).catch(() => "") : forwarding;
  const runtime =
    /^"%ROOT%\\(node\\node|bun\\bun)\.exe" "%ROOT%\\lib\\cli-entry\.js" %\*\s*$/im.exec(text)?.[1];
  if (!runtime || !/^set "ROOT=%~dp0\.\."$/im.test(text)) return undefined;
  const manifest = await shimText(win32.join(root, "manifest.json")).catch(() => "");
  let version: unknown;
  try {
    const metadata = JSON.parse(manifest);
    if (metadata.name !== "@qwen-code/qwen-code" || !/^win-(x64|arm64)$/.test(metadata.target))
      return undefined;
    version = metadata.version;
  } catch {
    return undefined;
  }
  signal.throwIfAborted();
  const command = await file(win32.join(root, `${runtime}.exe`));
  const entry = await file(win32.join(root, "lib", "cli-entry.js"));
  return command && entry
    ? {
        command,
        prefix: [entry],
        version: typeof version === "string" ? version.slice(0, 100) : undefined,
      }
    : undefined;
}

/** The adapters expect a native path. Follow the supported npm layout without running the shim. */
export async function windowsAdapterBinary(
  agent: "codex" | "claude",
  shim: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const { scripts, programs } = shimTargets(
    await shimText(shim).catch(() => ""),
    win32.dirname(shim),
  );
  signal.throwIfAborted();
  if (programs.size === 1 && scripts.size === 0) {
    const target = await file([...programs][0] ?? "");
    return target &&
      win32.basename(target).toLowerCase() === `${agent}.exe` &&
      !isWindowsCommandInterpreter(target, env)
      ? target
      : undefined;
  }
  if (agent !== "codex" || programs.size || scripts.size !== 1) return undefined;
  const entry = await file([...scripts][0] ?? "");
  if (!entry || win32.basename(entry).toLowerCase() !== "codex.js") return undefined;
  const pkg = win32.dirname(win32.dirname(entry));
  const metadata = await shimText(win32.join(pkg, "package.json")).catch(() => "");
  try {
    if (JSON.parse(metadata).name !== "@openai/codex") return undefined;
  } catch {
    return undefined;
  }
  const architecture = process.arch;
  const triple = architecture === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  let vendor = pkg;
  try {
    vendor = win32.dirname(
      createRequire(entry).resolve(`@openai/codex-win32-${architecture}/package.json`),
    );
  } catch {
    // Older distributions shipped the native binary inside the base package.
  }
  const folder = win32.join(vendor, "vendor", triple);
  return (
    (await file(win32.join(folder, "bin", "codex.exe"))) ??
    file(win32.join(folder, "codex", "codex.exe"))
  );
}

export async function resolveWindowsAgentShim(
  path: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  if (isWindowsCommandInterpreter(path, env)) spawnFailure();
  if (!/\.(cmd|bat|ps1)$/i.test(path)) return { command: path, prefix: [] };
  if (!/\.cmd$/i.test(path)) spawnFailure();
  const folder = win32.dirname(path);
  const text = await shimText(path).catch(() => "");
  if (/^(?:agent|cursor-agent)\.cmd$/i.test(win32.basename(path))) {
    const cursor = await cursorShim(folder, text, signal);
    if (cursor && !isWindowsCommandInterpreter(cursor.command, env)) return cursor;
  }

  if (/^qwen\.cmd$/i.test(win32.basename(path))) {
    const qwen = await windowsQwenStandalone(path, signal);
    if (qwen && !isWindowsCommandInterpreter(qwen.command, env)) return qwen;
  }
  const { scripts, programs } = shimTargets(text, folder);
  if (scripts.size === 1 && programs.size === 0) {
    const entry = await file([...scripts][0] ?? "");
    const command = await nodeOnPath(folder, env, signal);
    if (command && entry && !isWindowsCommandInterpreter(command, env))
      return { command, prefix: [entry] };
  }
  if (programs.size === 1 && scripts.size === 0) {
    const command = await file([...programs][0] ?? "");
    if (command && !isWindowsCommandInterpreter(command, env)) return { command, prefix: [] };
  }
  return spawnFailure();
}

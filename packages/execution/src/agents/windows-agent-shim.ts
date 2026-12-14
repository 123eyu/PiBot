import { open, readdir, realpath, stat } from "node:fs/promises";
import { win32 } from "node:path";
import { ConnectorStartError } from "../connectors/connector-diagnosis.ts";
import { windowsSystemRoot } from "../core/windows-environment.ts";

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
  for (const location of [folder, ...(path ?? "").split(";")]) {
    signal.throwIfAborted();
    const dir = location.replace(/^"|"$/g, "");
    if (!win32.isAbsolute(dir)) continue;
    const node = await file(win32.join(dir, "node.exe"));
    if (node) return node;
  }
  return undefined;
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
    if (cursor) return cursor;
  }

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
  if (scripts.size === 1 && programs.size === 0) {
    const entry = await file([...scripts][0] ?? "");
    const command = await nodeOnPath(folder, env, signal);
    if (command && entry) return { command, prefix: [entry] };
  }
  if (programs.size === 1 && scripts.size === 0) {
    const command = await file([...programs][0] ?? "");
    if (command && !isWindowsCommandInterpreter(command, env)) return { command, prefix: [] };
  }
  return spawnFailure();
}

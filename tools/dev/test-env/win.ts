import { cp, mkdir, rm } from "node:fs/promises";
import { basename, dirname, resolve, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { execCapture, isDirectory, isFile } from "./platform.ts";
import type {
  BrowserChoice,
  NativeBrowserKind,
  PlatformAdapter,
  ProcessObservation,
  ProcessRecord,
  StagedApp,
  TerminateOutcome,
} from "./types.ts";

const WIN_BROWSERS: { kind: NativeBrowserKind; exeName: string; relativePaths: string[] }[] = [
  {
    kind: "edge",
    exeName: "msedge.exe",
    relativePaths: ["Microsoft\\Edge\\Application\\msedge.exe"],
  },
  {
    kind: "chrome",
    exeName: "chrome.exe",
    relativePaths: ["Google\\Chrome\\Application\\chrome.exe"],
  },
  {
    kind: "brave",
    exeName: "brave.exe",
    relativePaths: ["BraveSoftware\\Brave-Browser\\Application\\brave.exe"],
  },
  {
    kind: "chromium",
    exeName: "chrome.exe",
    relativePaths: ["Chromium\\Application\\chrome.exe"],
  },
];

function inferBrowserKind(path: string): NativeBrowserKind {
  const lower = path.toLowerCase();
  if (lower.includes("msedge") || lower.includes("edge")) return "edge";
  if (lower.includes("brave")) return "brave";
  if (lower.includes("chromium")) return "chromium";
  return "chrome";
}

function normalizeWinPath(value: string): string {
  return win32
    .normalize(value)
    .replace(/[\\/]+$/, "")
    .toLowerCase();
}

function isInsideWinDir(target: string, parentDir: string): boolean {
  const normTarget = normalizeWinPath(target);
  const normParent = normalizeWinPath(parentDir);
  return normTarget === normParent || normTarget.startsWith(`${normParent}\\`);
}

function sameWinProcess(record: ProcessRecord, current: ProcessObservation): boolean {
  if (record.startedAt && current.startedAt !== record.startedAt) return false;
  return normalizeWinPath(current.executable) === normalizeWinPath(record.executable);
}

function powershellExe(): string {
  const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT;
  return systemRoot
    ? win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "powershell.exe";
}

function regExe(): string {
  const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT;
  return systemRoot ? win32.join(systemRoot, "System32", "reg.exe") : "reg.exe";
}

async function runPowerShell(script: string, signal: AbortSignal, timeoutMs = 10_000) {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return execCapture(
    powershellExe(),
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    { signal, timeoutMs },
  );
}

async function queryDefaultRegValue(key: string, signal: AbortSignal): Promise<string | undefined> {
  const result = await execCapture(regExe(), ["query", key, "/ve"], {
    signal,
    timeoutMs: 5_000,
  });
  if (result.code !== 0) return undefined;
  const match = /REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i.exec(result.stdout);
  return match?.[1]?.trim();
}

export function createWinAdapter(): PlatformAdapter {
  const planStagedApp = (
    sourcePath: string,
    appDir: string,
    sourceKind = "win-unpacked",
  ): StagedApp => {
    const resourcesDir = win32.join(appDir, "resources");
    return {
      stagedRoot: appDir,
      executable: win32.join(appDir, "Pi Bot.exe"),
      resourcesDir,
      helperNode: win32.join(resourcesDir, "bin", "node.exe"),
      nativeHostEntry: win32.join(
        resourcesDir,
        "app.asar.unpacked",
        "out",
        "main",
        "browser-native-host.js",
      ),
      sourcePath,
      sourceKind,
    };
  };

  const observeProcess = async (
    pid: number,
    signal: AbortSignal,
  ): Promise<ProcessObservation | undefined> => {
    if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
    const script = [
      `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction SilentlyContinue`,
      "if (-not $p) { exit 0 }",
      "$out = @{ pid = [int]$p.ProcessId; startedAt = $p.CreationDate.ToUniversalTime().ToString('O'); executable = [string]$p.ExecutablePath }",
      "$out | ConvertTo-Json -Compress",
    ].join("\n");
    const result = await runPowerShell(script, signal, 8_000);
    if (result.code !== 0 || !result.stdout.trim()) return undefined;
    try {
      const parsed = JSON.parse(result.stdout.trim()) as {
        pid?: unknown;
        startedAt?: unknown;
        executable?: unknown;
      };
      if (
        typeof parsed.pid !== "number" ||
        typeof parsed.startedAt !== "string" ||
        typeof parsed.executable !== "string" ||
        !parsed.executable
      ) {
        return undefined;
      }
      return {
        pid: parsed.pid,
        startedAt: parsed.startedAt,
        executable: parsed.executable,
      };
    } catch {
      // Unparseable PowerShell output is treated as unconfirmed process state.
      return undefined;
    }
  };

  return {
    platform: "win32",

    async describeBuildSource(buildPath: string) {
      const resolvedPath = resolve(buildPath);
      if (await isDirectory(resolvedPath)) {
        const exe = win32.join(resolvedPath, "Pi Bot.exe");
        if (await isFile(exe)) return { kind: "win-unpacked", resolvedPath };
        const nested = win32.join(resolvedPath, "win-unpacked");
        if (await isFile(win32.join(nested, "Pi Bot.exe"))) {
          return { kind: "win-unpacked", resolvedPath: nested };
        }
      }
      if (await isFile(resolvedPath)) {
        const name = basename(resolvedPath).toLowerCase();
        if (name === "pi bot.exe") {
          const parent = dirname(resolvedPath);
          if (await isDirectory(win32.join(parent, "resources"))) {
            return { kind: "win-unpacked", resolvedPath: parent };
          }
        }
        if (name.endsWith(".exe")) {
          throw new Error(
            `Refusing to run Windows installer "${resolvedPath}": NSIS silent installs touch %LOCALAPPDATA%\\Programs\\Pi Bot and user shortcuts/registry. Pass a win-unpacked directory or use --package (which builds --dir).`,
          );
        }
      }
      throw new Error(
        `Unsupported Windows build path "${buildPath}". Pass a win-unpacked directory (containing Pi Bot.exe) or use --package.`,
      );
    },

    planStagedApp,

    async stageBuild(sourcePath: string, appDir: string, signal: AbortSignal) {
      signal.throwIfAborted();
      const described = await this.describeBuildSource(sourcePath);
      await rm(appDir, { recursive: true, force: true });
      await mkdir(appDir, { recursive: true });
      await cp(described.resolvedPath, appDir, {
        recursive: true,
        verbatimSymlinks: true,
      });
      signal.throwIfAborted();
      const planned = planStagedApp(described.resolvedPath, appDir, described.kind);
      if (!(await isFile(planned.executable))) {
        throw new Error(`Staged Windows executable missing: ${planned.executable}`);
      }
      const hasHelper = planned.helperNode ? await isFile(planned.helperNode) : false;
      const hasEntry = planned.nativeHostEntry ? await isFile(planned.nativeHostEntry) : false;
      return {
        ...planned,
        helperNode: hasHelper ? planned.helperNode : undefined,
        nativeHostEntry: hasEntry ? planned.nativeHostEntry : undefined,
      };
    },

    async detectBrowser(choice: Exclude<BrowserChoice, "none">, customBin?: string) {
      if (customBin) {
        const resolved = resolve(customBin);
        if (!(await isFile(resolved))) {
          throw new Error(`Browser executable not found: ${resolved}`);
        }
        return {
          kind: choice === "auto" ? inferBrowserKind(resolved) : choice,
          executable: resolved,
        };
      }
      const candidates =
        choice === "auto" ? WIN_BROWSERS : WIN_BROWSERS.filter((item) => item.kind === choice);
      const roots = [
        process.env.ProgramFiles,
        process.env["ProgramFiles(x86)"],
        process.env.LOCALAPPDATA,
      ].filter((value): value is string => Boolean(value));

      const probeSignal = AbortSignal.timeout(8_000);
      for (const candidate of candidates) {
        // Query App Paths in HKCU/HKLM first so installations on any drive letter are found.
        if (candidate.kind !== "chromium") {
          for (const hive of ["HKCU", "HKLM"] as const) {
            const key = `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${candidate.exeName}`;
            const raw = await queryDefaultRegValue(key, probeSignal).catch(() => undefined);
            const cleaned = raw?.replace(/^"|"$/g, "");
            if (cleaned && (await isFile(cleaned))) {
              return { kind: candidate.kind, executable: cleaned };
            }
          }
        }
        for (const root of roots) {
          for (const rel of candidate.relativePaths) {
            const full = win32.join(root, rel);
            if (await isFile(full)) {
              return { kind: candidate.kind, executable: full };
            }
          }
        }
      }
      return undefined;
    },

    observeProcess,

    async isProcessRunning(record: ProcessRecord, signal: AbortSignal) {
      const current = await observeProcess(record.pid, signal);
      return current ? sameWinProcess(record, current) : false;
    },

    async terminateProcess(
      record: ProcessRecord,
      options: { gracefulTimeoutMs: number; signal: AbortSignal },
    ): Promise<TerminateOutcome> {
      const initial = await observeProcess(record.pid, options.signal);
      if (!initial) return "already_exited";
      if (!sameWinProcess(record, initial)) return "identity_mismatch";

      const expectedCreated = record.startedAt ?? initial.startedAt;
      const expectedPath = record.executable.replaceAll("'", "''");
      const closeScript = [
        `$c = Get-CimInstance Win32_Process -Filter 'ProcessId=${record.pid}' -ErrorAction SilentlyContinue`,
        `if (-not $c) { exit 0 }`,
        `if ($c.CreationDate.ToUniversalTime().ToString('O') -ne '${expectedCreated}') { exit 3 }`,
        `if (-not [string]::Equals([string]$c.ExecutablePath, '${expectedPath}', [StringComparison]::OrdinalIgnoreCase)) { exit 3 }`,
        `$p = Get-Process -Id ${record.pid} -ErrorAction SilentlyContinue`,
        `if ($p) { try { [void]$p.CloseMainWindow() } finally { $p.Dispose() } }`,
      ].join("\n");
      const closed = await runPowerShell(closeScript, options.signal, 8_000);
      if (closed.code === 3) return "identity_mismatch";

      const gracefulUntil = Date.now() + options.gracefulTimeoutMs;
      while (Date.now() < gracefulUntil) {
        const current = await observeProcess(record.pid, options.signal);
        if (!current || !sameWinProcess(record, current)) return "exited";
        await delay(200, undefined, { signal: options.signal });
      }

      const killScript = [
        `$c = Get-CimInstance Win32_Process -Filter 'ProcessId=${record.pid}' -ErrorAction SilentlyContinue`,
        `if (-not $c) { exit 0 }`,
        `if ($c.CreationDate.ToUniversalTime().ToString('O') -ne '${expectedCreated}') { exit 3 }`,
        `if (-not [string]::Equals([string]$c.ExecutablePath, '${expectedPath}', [StringComparison]::OrdinalIgnoreCase)) { exit 3 }`,
        `$p = Get-Process -Id ${record.pid} -ErrorAction SilentlyContinue`,
        `if ($p) { try { $p.Kill(); [void]$p.WaitForExit(5000) } finally { $p.Dispose() } }`,
      ].join("\n");
      const killed = await runPowerShell(killScript, options.signal, 10_000);
      if (killed.code === 3) return "identity_mismatch";

      const after = await observeProcess(record.pid, options.signal);
      return !after || !sameWinProcess(record, after) ? "exited" : "failed";
    },

    async registerWinNativeHost(
      key: string,
      manifestPath: string,
      envDir: string,
      signal: AbortSignal,
    ) {
      const existing = await queryDefaultRegValue(key, signal);
      if (existing && !isInsideWinDir(existing, envDir)) {
        throw new Error(
          `Refusing to overwrite existing Windows native-host registry key "${key}" pointing to "${existing}". ` +
            `Only test manifests inside "${envDir}" may be updated.`,
        );
      }
      const add = await execCapture(
        regExe(),
        ["add", key, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"],
        { signal, timeoutMs: 5_000 },
      );
      if (add.code !== 0) {
        throw new Error(`reg.exe add failed for "${key}": ${add.stderr.trim() || add.code}`);
      }
    },

    async unregisterWinNativeHost(key: string, manifestPath: string, signal: AbortSignal) {
      const existing = await queryDefaultRegValue(key, signal);
      if (!existing) return false;
      // Never delete a registry key that no longer points to this test-env's manifest.
      if (normalizeWinPath(existing) !== normalizeWinPath(manifestPath)) return false;
      const del = await execCapture(regExe(), ["delete", key, "/f"], {
        signal,
        timeoutMs: 5_000,
      });
      return del.code === 0;
    },
  };
}

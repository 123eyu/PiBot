import {
  chmod,
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
} from "node:fs/promises";
import { basename, delimiter, dirname, posix, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { execCapture, isDirectory, isExecutableFile, isFile } from "./platform.ts";
import type {
  BrowserChoice,
  NativeBrowserKind,
  PlatformAdapter,
  ProcessObservation,
  ProcessRecord,
  StagedApp,
  TerminateOutcome,
} from "./types.ts";

const LINUX_BROWSERS: { kind: NativeBrowserKind; commands: string[] }[] = [
  { kind: "chrome", commands: ["google-chrome", "google-chrome-stable"] },
  { kind: "chromium", commands: ["chromium", "chromium-browser"] },
  { kind: "edge", commands: ["microsoft-edge", "microsoft-edge-stable"] },
  { kind: "brave", commands: ["brave-browser", "brave-browser-stable"] },
];

function inferBrowserKind(path: string): NativeBrowserKind {
  const lower = path.toLowerCase();
  if (lower.includes("edge")) return "edge";
  if (lower.includes("brave")) return "brave";
  if (lower.includes("chromium")) return "chromium";
  return "chrome";
}

function sameLinuxProcess(record: ProcessRecord, current: ProcessObservation): boolean {
  if (record.startedAt && current.startedAt !== record.startedAt) return false;
  if (current.executable === record.executable) return true;
  // Linux packaged `pi-bot` is a shell launcher that execs `pi-bot-bin` in the same app directory.
  if (record.role === "app") {
    const dir = dirname(record.executable);
    return current.executable === posix.join(dir, "pi-bot-bin");
  }
  return false;
}

async function observeLinuxProc(pid: number): Promise<ProcessObservation | undefined> {
  try {
    const statText = await readFile(`/proc/${pid}/stat`, "utf8");
    const closeParen = statText.lastIndexOf(")");
    if (closeParen < 0) return undefined;
    // Fields after ") " start at index 0 = state (field 3), so starttime (field 22) is index 19.
    const fields = statText
      .slice(closeParen + 2)
      .trim()
      .split(/\s+/);
    const startTicks = fields[19];
    if (!startTicks || !/^\d+$/.test(startTicks)) return undefined;
    const executable = await readlink(`/proc/${pid}/exe`).catch(() => "");
    if (!executable) return undefined;
    return { pid, startedAt: `ticks:${startTicks}`, executable };
  } catch {
    // Process exited or /proc is unavailable; caller decides fallback.
    return undefined;
  }
}

async function findOnPath(name: string): Promise<string | undefined> {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = posix.join(dir, name);
    if (await isExecutableFile(candidate)) return candidate;
  }
  return undefined;
}

export function createLinuxAdapter(): PlatformAdapter {
  const planStagedApp = (
    sourcePath: string,
    appDir: string,
    sourceKind = "linux-unpacked",
  ): StagedApp => {
    const resourcesDir = posix.join(appDir, "resources");
    return {
      stagedRoot: appDir,
      executable: posix.join(appDir, "pi-bot"),
      resourcesDir,
      helperNode: posix.join(resourcesDir, "bin", "node"),
      nativeHostEntry: posix.join(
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
    const fromProc = await observeLinuxProc(pid);
    if (fromProc) return fromProc;
    const result = await execCapture(
      "/bin/ps",
      ["-p", String(pid), "-o", "lstart=", "-o", "comm="],
      {
        signal,
        timeoutMs: 5_000,
        env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
      },
    ).catch(() => undefined);
    if (result?.code !== 0) return undefined;
    const match = /^(.{24})\s+([^\r\n]+)\s*$/.exec(result.stdout.trim());
    if (!match?.[1] || !match[2]) return undefined;
    return { pid, startedAt: match[1], executable: match[2] };
  };

  return {
    platform: "linux",

    async describeBuildSource(buildPath: string) {
      const resolvedPath = resolve(buildPath);
      if (resolvedPath.toLowerCase().endsWith(".appimage") && (await isFile(resolvedPath))) {
        return { kind: "appimage", resolvedPath };
      }
      if (await isDirectory(resolvedPath)) {
        for (const name of ["pi-bot", "pibot", "AppRun"]) {
          if (await isFile(posix.join(resolvedPath, name))) {
            return { kind: "linux-unpacked", resolvedPath };
          }
        }
        for (const child of ["linux-unpacked", "linux-arm64-unpacked"]) {
          const nested = posix.join(resolvedPath, child);
          if (
            (await isFile(posix.join(nested, "pi-bot"))) ||
            (await isFile(posix.join(nested, "pibot")))
          ) {
            return { kind: "linux-unpacked", resolvedPath: nested };
          }
        }
      }
      if (await isFile(resolvedPath)) {
        const name = basename(resolvedPath);
        if (name === "pi-bot" || name === "pibot" || name === "AppRun") {
          return { kind: "linux-unpacked", resolvedPath: dirname(resolvedPath) };
        }
      }
      throw new Error(
        `Unsupported Linux build path "${buildPath}". Pass a linux-unpacked directory, pi-bot binary inside one, or an .AppImage.`,
      );
    },

    planStagedApp,

    async stageBuild(sourcePath: string, appDir: string, signal: AbortSignal) {
      signal.throwIfAborted();
      const described = await this.describeBuildSource(sourcePath);
      await rm(appDir, { recursive: true, force: true });
      await mkdir(appDir, { recursive: true, mode: 0o700 });

      if (described.kind === "appimage") {
        // Extracting avoids requiring FUSE and exposes bundled helper Node for the native-host bridge.
        const tempImage = posix.join(appDir, ".source.AppImage");
        await copyFile(described.resolvedPath, tempImage);
        await chmod(tempImage, 0o755);
        const extracted = await execCapture(tempImage, ["--appimage-extract"], {
          cwd: appDir,
          signal,
          timeoutMs: 180_000,
        });
        await rm(tempImage, { force: true });
        if (extracted.code !== 0) {
          throw new Error(
            `AppImage extraction failed: ${extracted.stderr.trim() || extracted.code}`,
          );
        }
        const squash = posix.join(appDir, "squashfs-root");
        for (const entry of await readdir(squash)) {
          await rename(posix.join(squash, entry), posix.join(appDir, entry));
        }
        await rm(squash, { recursive: true, force: true });
      } else {
        await cp(described.resolvedPath, appDir, { recursive: true, verbatimSymlinks: true });
      }

      const planned = planStagedApp(described.resolvedPath, appDir, described.kind);
      let executable = planned.executable;
      for (const candidate of ["pi-bot", "pibot", "AppRun"]) {
        const full = posix.join(appDir, candidate);
        if (await isFile(full)) {
          executable = full;
          await chmod(full, 0o755);
          break;
        }
      }
      if (!(await isExecutableFile(executable))) {
        throw new Error(`Staged Linux executable missing under: ${appDir}`);
      }
      const hasHelper = planned.helperNode ? await isExecutableFile(planned.helperNode) : false;
      const hasEntry = planned.nativeHostEntry ? await isFile(planned.nativeHostEntry) : false;
      return {
        ...planned,
        executable,
        helperNode: hasHelper ? planned.helperNode : undefined,
        nativeHostEntry: hasEntry ? planned.nativeHostEntry : undefined,
      };
    },

    async detectBrowser(choice: Exclude<BrowserChoice, "none">, customBin?: string) {
      if (customBin) {
        const resolved = resolve(customBin);
        if (!(await isExecutableFile(resolved))) {
          throw new Error(`Browser binary not executable: ${resolved}`);
        }
        return {
          kind: choice === "auto" ? inferBrowserKind(resolved) : choice,
          executable: resolved,
        };
      }
      const candidates =
        choice === "auto" ? LINUX_BROWSERS : LINUX_BROWSERS.filter((item) => item.kind === choice);
      for (const candidate of candidates) {
        for (const cmd of candidate.commands) {
          const found = await findOnPath(cmd);
          if (found) return { kind: candidate.kind, executable: found };
        }
      }
      return undefined;
    },

    observeProcess,

    async isProcessRunning(record: ProcessRecord, signal: AbortSignal) {
      const current = await observeProcess(record.pid, signal);
      return current ? sameLinuxProcess(record, current) : false;
    },

    async terminateProcess(
      record: ProcessRecord,
      options: { gracefulTimeoutMs: number; signal: AbortSignal },
    ): Promise<TerminateOutcome> {
      const initial = await observeProcess(record.pid, options.signal);
      if (!initial) return "already_exited";
      if (!sameLinuxProcess(record, initial)) return "identity_mismatch";

      try {
        process.kill(record.pid, "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return "already_exited";
        return "failed";
      }

      const gracefulUntil = Date.now() + options.gracefulTimeoutMs;
      while (Date.now() < gracefulUntil) {
        const current = await observeProcess(record.pid, options.signal);
        if (!current || !sameLinuxProcess(record, current)) return "exited";
        await delay(150, undefined, { signal: options.signal });
      }

      const beforeForce = await observeProcess(record.pid, options.signal);
      if (!beforeForce || !sameLinuxProcess(record, beforeForce)) return "exited";
      try {
        process.kill(record.pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return "exited";
        return "failed";
      }

      const forceUntil = Date.now() + 5_000;
      while (Date.now() < forceUntil) {
        const current = await observeProcess(record.pid, options.signal);
        if (!current || !sameLinuxProcess(record, current)) return "exited";
        await delay(150, undefined, { signal: options.signal });
      }
      return "failed";
    },
  };
}

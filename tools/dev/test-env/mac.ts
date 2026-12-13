import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, posix, resolve } from "node:path";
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

const BROWSER_CANDIDATES: { kind: NativeBrowserKind; relative: string }[] = [
  { kind: "chrome", relative: "Google Chrome.app/Contents/MacOS/Google Chrome" },
  { kind: "edge", relative: "Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
  { kind: "chromium", relative: "Chromium.app/Contents/MacOS/Chromium" },
  { kind: "brave", relative: "Brave Browser.app/Contents/MacOS/Brave Browser" },
];

function inferBrowserKind(path: string): NativeBrowserKind {
  const lower = path.toLowerCase();
  if (lower.includes("edge")) return "edge";
  if (lower.includes("brave")) return "brave";
  if (lower.includes("chromium")) return "chromium";
  return "chrome";
}

function sameMacProcess(record: ProcessRecord, current: ProcessObservation): boolean {
  if (record.startedAt && current.startedAt !== record.startedAt) return false;
  return current.executable === record.executable;
}

export function createMacAdapter(): PlatformAdapter {
  const planStagedApp = (
    sourcePath: string,
    appDir: string,
    sourceKind = "app-bundle",
  ): StagedApp => {
    const stagedRoot = posix.join(appDir, "Pi Bot.app");
    const resourcesDir = posix.join(stagedRoot, "Contents", "Resources");
    return {
      stagedRoot,
      executable: posix.join(stagedRoot, "Contents", "MacOS", "Pi Bot"),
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
    const result = await execCapture(
      "/bin/ps",
      ["-p", String(pid), "-o", "lstart=", "-o", "comm="],
      {
        signal,
        timeoutMs: 5_000,
        env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
      },
    );
    if (result.code === 1) return undefined;
    if (result.code !== 0) return undefined;
    const match = /^(.{24})\s+([^\r\n]+)\s*$/.exec(result.stdout.trim());
    if (!match?.[1] || !match[2]) return undefined;
    return { pid, startedAt: match[1], executable: match[2] };
  };

  return {
    platform: "darwin",

    async describeBuildSource(buildPath: string) {
      const resolvedPath = resolve(buildPath);
      if (resolvedPath.toLowerCase().endsWith(".dmg") && (await isFile(resolvedPath))) {
        return { kind: "dmg", resolvedPath };
      }
      if (resolvedPath.endsWith(".app") && (await isDirectory(resolvedPath))) {
        const exe = posix.join(resolvedPath, "Contents", "MacOS", "Pi Bot");
        if (!(await isExecutableFile(exe))) {
          throw new Error(`Expected macOS app executable at "${exe}"`);
        }
        return { kind: "app-bundle", resolvedPath };
      }
      if (await isDirectory(resolvedPath)) {
        const nested = posix.join(resolvedPath, "Pi Bot.app");
        if (await isDirectory(nested)) {
          return { kind: "app-bundle", resolvedPath: nested };
        }
      }
      throw new Error(
        `Unsupported macOS build path "${buildPath}". Pass a Pi Bot.app bundle, a directory containing Pi Bot.app (e.g. apps/desktop/dist/mac-arm64), or a .dmg image.`,
      );
    },

    planStagedApp,

    async stageBuild(sourcePath: string, appDir: string, signal: AbortSignal) {
      const described = await this.describeBuildSource(sourcePath);
      await rm(appDir, { recursive: true, force: true });
      await mkdir(appDir, { recursive: true, mode: 0o700 });
      const planned = planStagedApp(described.resolvedPath, appDir, described.kind);

      const dittoCopy = async (fromApp: string) => {
        // Use ditto to preserve macOS code signatures, resource forks, and framework symlinks.
        const copy = await execCapture("/usr/bin/ditto", [fromApp, planned.stagedRoot], {
          signal,
          timeoutMs: 180_000,
        });
        if (copy.code !== 0) {
          throw new Error(`ditto failed staging "${fromApp}": ${copy.stderr.trim() || copy.code}`);
        }
      };

      if (described.kind === "dmg") {
        const mountPoint = await mkdtemp(posix.join(appDir, ".dmg-mount-"));
        let attached = false;
        try {
          const attach = await execCapture(
            "/usr/bin/hdiutil",
            ["attach", "-nobrowse", "-readonly", "-mountpoint", mountPoint, described.resolvedPath],
            { signal, timeoutMs: 120_000 },
          );
          if (attach.code !== 0) {
            throw new Error(
              `hdiutil attach failed for "${basename(described.resolvedPath)}": ${attach.stderr.trim() || attach.code}`,
            );
          }
          attached = true;
          const mountedApp = posix.join(mountPoint, "Pi Bot.app");
          if (!(await isDirectory(mountedApp))) {
            throw new Error(`No "Pi Bot.app" found inside DMG "${described.resolvedPath}"`);
          }
          await dittoCopy(mountedApp);
        } finally {
          if (attached) {
            const detach = await execCapture("/usr/bin/hdiutil", ["detach", mountPoint], {
              timeoutMs: 30_000,
            }).catch(() => undefined);
            if (detach?.code !== 0) {
              await execCapture("/usr/bin/hdiutil", ["detach", "-force", mountPoint], {
                timeoutMs: 30_000,
              }).catch(() => {
                // Best-effort cleanup of read-only DMG mount; caller still gets staging outcome.
              });
            }
          }
          await rm(mountPoint, { recursive: true, force: true }).catch(() => {
            // Ignore temp mount directory cleanup failure if detach was still settling.
          });
        }
      } else {
        await dittoCopy(described.resolvedPath);
      }

      if (!(await isExecutableFile(planned.executable))) {
        throw new Error(`Staged macOS executable missing: ${planned.executable}`);
      }
      const hasHelper = planned.helperNode ? await isExecutableFile(planned.helperNode) : false;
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
        if (!(await isExecutableFile(resolved))) {
          throw new Error(`Browser binary not executable: ${resolved}`);
        }
        return {
          kind: choice === "auto" ? inferBrowserKind(resolved) : choice,
          executable: resolved,
        };
      }
      const roots = ["/Applications", posix.join(homedir(), "Applications")];
      const candidates =
        choice === "auto"
          ? BROWSER_CANDIDATES
          : BROWSER_CANDIDATES.filter((item) => item.kind === choice);
      for (const candidate of candidates) {
        for (const root of roots) {
          const full = posix.join(root, candidate.relative);
          if (await isExecutableFile(full)) {
            return { kind: candidate.kind, executable: full };
          }
        }
      }
      return undefined;
    },

    observeProcess,

    async isProcessRunning(record: ProcessRecord, signal: AbortSignal) {
      const current = await observeProcess(record.pid, signal);
      return current ? sameMacProcess(record, current) : false;
    },

    async terminateProcess(
      record: ProcessRecord,
      options: { gracefulTimeoutMs: number; signal: AbortSignal },
    ): Promise<TerminateOutcome> {
      const initial = await observeProcess(record.pid, options.signal);
      if (!initial) return "already_exited";
      if (!sameMacProcess(record, initial)) return "identity_mismatch";

      try {
        process.kill(record.pid, "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return "already_exited";
        return "failed";
      }

      const gracefulUntil = Date.now() + options.gracefulTimeoutMs;
      while (Date.now() < gracefulUntil) {
        const current = await observeProcess(record.pid, options.signal);
        if (!current || !sameMacProcess(record, current)) return "exited";
        await delay(150, undefined, { signal: options.signal });
      }

      const beforeForce = await observeProcess(record.pid, options.signal);
      if (!beforeForce || !sameMacProcess(record, beforeForce)) return "exited";
      try {
        process.kill(record.pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return "exited";
        return "failed";
      }

      const forceUntil = Date.now() + 5_000;
      while (Date.now() < forceUntil) {
        const current = await observeProcess(record.pid, options.signal);
        if (!current || !sameMacProcess(record, current)) return "exited";
        await delay(150, undefined, { signal: options.signal });
      }
      return "failed";
    },
  };
}

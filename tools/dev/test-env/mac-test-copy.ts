import { realpath } from "node:fs/promises";
import { createConnection } from "node:net";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Cdp } from "../cdp/cdp.ts";
import type { CdpIdentity } from "../cdp/identity.ts";
import { execCapture } from "./platform.ts";
import type { ProcessRecord } from "./types.ts";

const bundleName = "Pi Bot.app";
const executableInBundle = join("Contents", "MacOS", "Pi Bot");
const psEnvironment = { PATH: "/usr/bin:/bin", LC_ALL: "C" };

export async function canonicalMacPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const parent = dirname(path);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === path) throw error;
    return join(await canonicalMacPath(parent), basename(path));
  }
}

/** Only a bundle at the test environment's own staging location can confer ownership. */
export async function macTestCopy(envDir: string, appDir: string) {
  if (appDir !== join(envDir, "app")) throw new Error("test_env_copy_path_mismatch");
  const stagedBundle = join(appDir, bundleName);
  const bundle = join(await realpath(envDir), "app", bundleName);
  const actual = await realpath(stagedBundle).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (actual && actual !== bundle) throw new Error("test_env_copy_path_mismatch");
  return { bundle, stagedBundle, executable: join(bundle, executableInBundle) };
}

type MacTestCopy = Awaited<ReturnType<typeof macTestCopy>>;
type MacProcess = ProcessRecord & { startedAt: string };

async function ownedProcesses(copy: MacTestCopy, signal: AbortSignal, pid?: number) {
  const selection = pid ? ["-p", String(pid)] : ["-ax"];
  const result = await execCapture(
    "/bin/ps",
    [...selection, "-ww", "-o", "pid=", "-o", "lstart=", "-o", "comm="],
    { signal, timeoutMs: 3000, env: psEnvironment },
  );
  if (pid && result.code === 1 && !result.signal) return [];
  if (result.code !== 0 || result.signal) throw new Error("test_env_process_scan_failed");
  const owned: MacProcess[] = [];
  for (const line of result.stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(.{24})\s+(.+?)\s*$/.exec(line);
    if (!match?.[1] || !match[2] || !match[3]) continue;
    const [, id, startedAt, observedPath] = match;
    if (![copy.bundle, copy.stagedBundle].some((root) => observedPath.startsWith(root + sep)))
      continue;
    const executable = await realpath(observedPath);
    const inside = relative(copy.bundle, executable);
    if (!inside.startsWith(`Contents${sep}`) || isAbsolute(inside))
      throw new Error("test_env_process_path_mismatch");
    owned.push({
      pid: Number(id),
      startedAt,
      executable,
      role: executable === copy.executable ? "app" : "utility",
    });
  }
  return owned;
}

export async function hasMacTestProcesses(copy: MacTestCopy, signal: AbortSignal) {
  return (await ownedProcesses(copy, signal)).length > 0;
}

function listenerReachable(port: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({
      host: "127.0.0.1",
      port,
      signal: AbortSignal.any([signal, AbortSignal.timeout(1_000)]),
    });
    socket.once("connect", () => {
      resolve(true);
      socket.destroy();
    });
    socket.once("error", () => resolve(false));
    socket.once("close", () => resolve(false));
  });
}

async function listenerPid(port: number, signal: AbortSignal) {
  const result = await execCapture(
    "/usr/sbin/lsof",
    ["-nP", "-a", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpn"],
    { signal, timeoutMs: 10_000 },
  );
  if (result.code === 1 && !result.signal && !result.stdout) return undefined;
  if (result.code !== 0 || result.signal) throw new Error("test_env_listener_scan_failed");
  // lsof emits the file descriptor field even when requesting only pid and name.
  const fields = result.stdout
    .trim()
    .split("\n")
    .filter((field) => !/^f\d+$/.test(field));
  if (
    fields.length !== 2 ||
    !/^p[1-9]\d*$/.test(fields[0] ?? "") ||
    fields[1] !== `n127.0.0.1:${port}`
  )
    throw new Error("cdp_identity_mismatch:listener");
  return Number(fields[0]?.slice(1));
}

/** A replacement window must own the loopback listener and prove the same run/profile in CDP. */
export async function identifyMacTestWindow(
  copy: MacTestCopy,
  expected: Omit<CdpIdentity, "pid">,
  signal: AbortSignal,
): Promise<MacProcess> {
  for (;;) {
    signal.throwIfAborted();
    // Avoid scanning the host's open files repeatedly while the app is still starting.
    const pid = (await listenerReachable(expected.port, signal))
      ? await listenerPid(expected.port, signal)
      : undefined;
    if (pid !== undefined) {
      const [window] = await ownedProcesses(copy, signal, pid);
      if (window) {
        if (window.executable !== copy.executable)
          throw new Error("cdp_identity_mismatch:executable");
        try {
          await Cdp.checkOwnedBrowser({ ...expected, pid }, signal);
        } catch (error) {
          signal.throwIfAborted();
          if ((await listenerPid(expected.port, signal)) === pid) throw error;
          continue;
        }
        const [current] = await ownedProcesses(copy, signal, pid);
        if (current?.startedAt === window.startedAt && current.executable === window.executable)
          return current;
      } else if ((await listenerPid(expected.port, signal)) === pid) {
        throw new Error("cdp_identity_mismatch:listener_process");
      }
    }
    await delay(150, undefined, { signal });
  }
}

async function signalCopy(
  copy: MacTestCopy,
  records: MacProcess[],
  kind: "SIGTERM" | "SIGKILL",
  signal: AbortSignal,
) {
  for (const record of records) {
    const [current] = await ownedProcesses(copy, signal, record.pid);
    if (current?.startedAt !== record.startedAt || current.executable !== record.executable)
      continue;
    try {
      process.kill(record.pid, kind);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
}

async function waitForExit(copy: MacTestCopy, ms: number, signal: AbortSignal) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!(await hasMacTestProcesses(copy, signal))) return true;
    await delay(150, undefined, { signal });
  }
  return false;
}

export async function drainMacTestCopy(
  copy: MacTestCopy,
  window: ProcessRecord | undefined,
  signal: AbortSignal,
) {
  const owned = await ownedProcesses(copy, signal);
  if (!owned.length) return "already_exited";
  const gui = owned.find(
    (row) => row.role === "app" && row.pid === window?.pid && row.startedAt === window.startedAt,
  );
  if (gui) {
    await signalCopy(copy, [gui], "SIGTERM", signal);
    if (await waitForExit(copy, 4000, signal)) return "exited";
  }
  // Desktop handles TERM through its quit hooks. Give both mains time to drain their helpers.
  const main = (await ownedProcesses(copy, signal)).filter((row) => row.role === "app");
  await signalCopy(copy, main, "SIGTERM", signal);
  if (await waitForExit(copy, 8000, signal)) return "exited";

  // Scan the private bundle again in case a helper started during shutdown.
  for (let attempt = 0; attempt < 3; attempt++) {
    const survivors = await ownedProcesses(copy, signal);
    await signalCopy(copy, survivors, "SIGKILL", signal);
    if (await waitForExit(copy, 1000, signal)) return "force_exited";
  }
  throw new Error("test_env_copy_cleanup_unconfirmed");
}

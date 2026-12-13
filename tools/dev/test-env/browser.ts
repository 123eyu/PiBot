import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { waitForCdpReady } from "./state.ts";
import type { AliveBrowserRecord, BrowserPlan, PlatformAdapter } from "./types.ts";

/**
 * Calls Chromium's `Extensions.loadUnpacked` over the browser's loopback CDP WebSocket so the
 * extension installs into the isolated profile without relying on deprecated `--load-extension`.
 */
async function loadUnpackedExtensionViaCdp(
  wsUrl: string,
  cdpPort: number,
  extensionDir: string,
  signal: AbortSignal,
): Promise<string> {
  const parsed = new URL(wsUrl);
  if (
    parsed.protocol !== "ws:" ||
    parsed.hostname !== "127.0.0.1" ||
    Number(parsed.port) !== cdpPort
  ) {
    throw new Error(`Refusing non-loopback browser CDP URL: ${wsUrl}`);
  }
  const socket = new WebSocket(parsed);
  try {
    await new Promise<void>((resolve, reject) => {
      const finish = (err?: Error) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        if (err) reject(err);
        else resolve();
      };
      const onAbort = () => finish(new Error("browser_cdp_aborted"));
      const timer = setTimeout(() => finish(new Error("browser_cdp_open_timeout")), 8_000);
      socket.addEventListener("open", () => finish(), { once: true });
      socket.addEventListener("error", () => finish(new Error("browser_cdp_socket_error")), {
        once: true,
      });
      signal.addEventListener("abort", onAbort, { once: true });
    });

    const response = await new Promise<{ id?: string; error?: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("extension_load_timeout")), 15_000);
      const onMessage = (event: MessageEvent) => {
        try {
          const payload = JSON.parse(String(event.data)) as {
            id?: number;
            result?: { id?: string };
            error?: { message?: string };
          };
          if (payload.id !== 1) return;
          clearTimeout(timer);
          socket.removeEventListener("message", onMessage);
          if (payload.error) {
            resolve({ error: payload.error.message ?? JSON.stringify(payload.error) });
          } else {
            resolve({ id: payload.result?.id });
          }
        } catch {
          // Ignore malformed event frames unrelated to our request id.
        }
      };
      socket.addEventListener("message", onMessage);
      socket.send(
        JSON.stringify({
          id: 1,
          method: "Extensions.loadUnpacked",
          params: { path: extensionDir },
        }),
      );
    });
    if (response.error) throw new Error(response.error);
    if (!response.id) throw new Error("Extensions.loadUnpacked returned no extension id");
    return response.id;
  } finally {
    socket.close();
  }
}

export interface StartedBrowser {
  record: AliveBrowserRecord;
  warnings: string[];
}

export async function startIsolatedBrowser(options: {
  plan: BrowserPlan;
  envDir: string;
  logsDir: string;
  adapter: PlatformAdapter;
  signal: AbortSignal;
}): Promise<StartedBrowser> {
  const { plan, envDir, logsDir, adapter, signal } = options;
  const warnings: string[] = [];
  if (plan.nativeHost.warning) warnings.push(plan.nativeHost.warning);

  await mkdir(plan.profileDir, { recursive: true, mode: 0o700 });
  await mkdir(dirname(plan.nativeHost.launcherPath), { recursive: true, mode: 0o700 });
  await mkdir(dirname(plan.nativeHost.manifestPath), { recursive: true, mode: 0o700 });

  await writeFile(plan.nativeHost.launcherPath, plan.nativeHost.launcherContent, {
    mode: adapter.platform === "win32" ? undefined : 0o700,
  });
  if (adapter.platform !== "win32") {
    await chmod(plan.nativeHost.launcherPath, 0o700);
  }
  await writeFile(plan.nativeHost.manifestPath, plan.nativeHost.manifestContent, {
    mode: adapter.platform === "win32" ? undefined : 0o600,
  });

  if (
    adapter.platform === "win32" &&
    plan.nativeHost.mode === "windows-hkcu-opt-in" &&
    plan.nativeHost.winRegistryKey &&
    adapter.registerWinNativeHost
  ) {
    await adapter.registerWinNativeHost(
      plan.nativeHost.winRegistryKey,
      plan.nativeHost.manifestPath,
      envDir,
      signal,
    );
  }

  const stdoutFd = openSync(join(logsDir, "browser.stdout.log"), "a", 0o600);
  const stderrFd = openSync(join(logsDir, "browser.stderr.log"), "a", 0o600);
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(plan.executable, plan.args, {
      detached: true,
      stdio: ["ignore", stdoutFd, stderrFd],
      env: process.env,
      windowsHide: false,
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", (error) =>
        reject(new Error(`Failed to launch test browser "${plan.executable}": ${error.message}`)),
      );
    });
  } finally {
    closeSync(stdoutFd);
    closeSync(stderrFd);
  }
  const pid = child.pid;
  child.unref();
  if (!pid) throw new Error(`Test browser "${plan.executable}" exited before assigning a PID`);

  const observed = await adapter.observeProcess(pid, signal).catch(() => undefined);
  let extensionId: string | undefined;
  const cdpInfo = await waitForCdpReady(plan.cdpPort, 15_000, signal).catch(() => undefined);
  if (cdpInfo?.webSocketDebuggerUrl) {
    try {
      extensionId = await loadUnpackedExtensionViaCdp(
        cdpInfo.webSocketDebuggerUrl,
        plan.cdpPort,
        plan.extensionDir,
        signal,
      );
    } catch (error) {
      warnings.push(
        `Could not auto-load unpacked extension via CDP (${error instanceof Error ? error.message : String(error)}). ` +
          `Open chrome://extensions in the test browser, enable Developer mode, and load unpacked: ${plan.extensionDir}`,
      );
    }
  } else {
    warnings.push(
      `Test browser CDP endpoint on 127.0.0.1:${plan.cdpPort} did not become ready in time to auto-load the extension. ` +
        `Load unpacked manually from: ${plan.extensionDir}`,
    );
  }

  return {
    record: {
      role: "browser",
      pid,
      startedAt: observed?.startedAt,
      executable: observed?.executable ?? plan.executable,
      kind: plan.kind,
      profileDir: plan.profileDir,
      cdpPort: plan.cdpPort,
      cdpUrl: plan.cdpUrl,
      extensionDir: plan.extensionDir,
      extensionId,
      nativeHostMode: plan.nativeHost.mode,
      manifestPath: plan.nativeHost.manifestPath,
      winRegistryKey:
        plan.nativeHost.mode === "windows-hkcu-opt-in" ? plan.nativeHost.winRegistryKey : undefined,
    },
    warnings,
  };
}

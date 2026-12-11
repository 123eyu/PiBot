import { execFile } from "node:child_process";
import { join } from "node:path";
import type { Logger } from "@pibot/observability";
import type { ComputerResetPermissionError, ComputerResetPermissionsResult } from "@pibot/protocol";

const BUNDLE_ID_RE = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const READ_BUNDLE_TIMEOUT_MS = 3_000;
const TCCUTIL_TIMEOUT_MS = 10_000;
const DEV_BUNDLE_IDS = new Set(["com.github.electron", "com.github.electron.framework"]);

const execOutput = (file: string, args: string[], timeoutMs: number, signal?: AbortSignal) =>
  new Promise<string>((resolve, reject) => {
    const combined = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);
    execFile(file, args, { signal: combined, maxBuffer: 64 * 1024 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout.trim()),
    );
  });

const isTimeoutError = (error: unknown) =>
  error instanceof Error &&
  (error.name === "TimeoutError" ||
    (error as { code?: unknown }).code === "ETIMEDOUT" ||
    (error as { killed?: unknown }).killed === true);

/**
 * Reads the running macOS app's own CFBundleIdentifier from its enclosing `.app/Contents/Info.plist`.
 * Never accepts a caller-supplied id or falls back to a hard-coded id, so tccutil can only ever
 * touch the running Pi Bot bundle.
 */
async function readOwnMacBundleId(
  execPath: string,
  signal?: AbortSignal,
): Promise<{ id: string } | { errorCode: ComputerResetPermissionError }> {
  const appPath =
    /^(\/.+?\.app)\/Contents\/(?:MacOS|Frameworks)\//.exec(execPath)?.[1] ?? undefined;
  if (!appPath) return { errorCode: "bundle_id_unavailable" };
  let id: string;
  try {
    id = await execOutput(
      "/usr/bin/defaults",
      ["read", join(appPath, "Contents", "Info"), "CFBundleIdentifier"],
      READ_BUNDLE_TIMEOUT_MS,
      signal,
    );
  } catch (error) {
    return { errorCode: isTimeoutError(error) ? "timed_out" : "bundle_id_unavailable" };
  }
  if (!id || id.length > 200 || !BUNDLE_ID_RE.test(id))
    return { errorCode: "bundle_id_unavailable" };
  if (DEV_BUNDLE_IDS.has(id.toLowerCase())) return { errorCode: "dev_bundle_unsupported" };
  return { id };
}

/**
 * Resets macOS TCC Accessibility and ScreenCapture entries for Pi Bot's own bundle id, then opens
 * System Settings on the matching privacy pane so macOS can ask again cleanly.
 */
export async function resetMacComputerPermissions(options: {
  pane?: "accessibility" | "screenRecording";
  openPane(pane: "accessibility" | "screenRecording"): Promise<void>;
  logger: Logger;
  execPath?: string;
  signal?: AbortSignal;
}): Promise<ComputerResetPermissionsResult> {
  const own = await readOwnMacBundleId(options.execPath ?? process.execPath, options.signal);
  if ("errorCode" in own) {
    options.logger.warn(
      JSON.stringify({
        module: "computer",
        event: "permissions_reset",
        ok: false,
        errorCode: own.errorCode,
      }),
    );
    return {
      ok: false,
      reset: [],
      settingsOpened: false,
      needsRestart: false,
      errorCode: own.errorCode,
    };
  }

  const targets: Array<{
    kind: "accessibility" | "screen";
    service: "Accessibility" | "ScreenCapture";
  }> = [
    { kind: "accessibility", service: "Accessibility" },
    { kind: "screen", service: "ScreenCapture" },
  ];

  const reset: Array<"accessibility" | "screen"> = [];
  let errorCode: ComputerResetPermissionError | undefined;
  for (const target of targets) {
    try {
      await execOutput(
        "/usr/bin/tccutil",
        ["reset", target.service, own.id],
        TCCUTIL_TIMEOUT_MS,
        options.signal,
      );
      reset.push(target.kind);
    } catch (error) {
      errorCode ??= isTimeoutError(error) ? "timed_out" : "tccutil_failed";
    }
  }

  let settingsOpened = false;
  if (reset.length > 0) {
    try {
      await options.openPane(options.pane ?? "accessibility");
      settingsOpened = true;
    } catch (error) {
      options.logger.warn(
        JSON.stringify({
          module: "computer",
          event: "permissions_reset_open_settings_failed",
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
    }
  }

  const ok = reset.length === targets.length && !errorCode;
  options.logger.info(
    JSON.stringify({
      module: "computer",
      event: "permissions_reset",
      ok,
      reset,
      settingsOpened,
      ...(errorCode ? { errorCode } : {}),
    }),
  );
  return {
    ok,
    reset,
    settingsOpened,
    needsRestart: reset.length > 0,
    ...(errorCode ? { errorCode } : {}),
  };
}

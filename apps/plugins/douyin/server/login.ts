// Connection-details QR sign-in controller for Douyin's official CLI.
// QR PNG bytes stay strictly in memory as a data URL returned to the desktop Connection Details
// panel — never written to chat, never logged, never audited, and never sent to mobile or IM.
import {
  type PluginSignInController,
  type PluginSignInStatus,
  readVerifiedTempPng,
  removeTempFile,
} from "@pibot/plugin-sdk";
import { Blocked, type DouyinService } from "./service.ts";

const MAX_LOGIN_WINDOW_MS = 10 * 60_000;
const MIN_INTERVAL_S = 2;
const MAX_QR_BYTES = 1024 * 1024;
const START_TIMEOUT_MS = 205_000;
const STATUS_TIMEOUT_MS = 18_000;
/**
 * Polls in a row that may fail for a passing reason (the official program's own 10 s request
 * timeout, a busy machine) before the QR code is given up. Dropping it on the first one replaced
 * every code within seconds on a loaded Windows machine (acceptance 2026-12-12); a few in a row
 * still end the wait instead of showing a code that can no longer sign in.
 */
const QR_TRANSIENT_FAILURES = 4;
/** The official usage notes the CLI requires next to every sign-in QR code. */
const USAGE_NOTES =
  "https://lf3-cdn-tos.draftstatic.com/obj/ies-hotsoon-draft/microapp/86028a46-aa98-44d8-96eb-7b6add11cbe9.html";

interface LoginState {
  status?: unknown;
  scanned?: unknown;
  qr_image_path?: unknown;
  expires_at?: unknown;
  retry_after_seconds?: unknown;
  interval_seconds?: unknown;
  nickname?: unknown;
  display_name?: unknown;
  account_name?: unknown;
  user?: { nickname?: unknown; display_name?: unknown };
}

interface AuthStatusData {
  logged_in?: unknown;
  reauthorization_required?: unknown;
  nickname?: unknown;
  display_name?: unknown;
  account_name?: unknown;
  user?: { nickname?: unknown; display_name?: unknown };
}

const pollSeconds = (value: unknown, fallback = MIN_INTERVAL_S) =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 60
    ? Math.max(value, MIN_INTERVAL_S)
    : Math.max(fallback, MIN_INTERVAL_S);

function parseExpiry(value: unknown): { iso?: string; deadlineMs: number } {
  const maxDeadline = Date.now() + MAX_LOGIN_WINDOW_MS;
  if (typeof value !== "string" || !value.trim())
    return { iso: new Date(maxDeadline).toISOString(), deadlineMs: maxDeadline };
  const parsed = Date.parse(value.trim().slice(0, 64));
  if (Number.isNaN(parsed))
    return { iso: new Date(maxDeadline).toISOString(), deadlineMs: maxDeadline };
  const bounded = Math.min(Math.max(parsed, Date.now() + 5_000), maxDeadline);
  return { iso: new Date(bounded).toISOString(), deadlineMs: bounded };
}

export function extractAccountDisplayName(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const record = data as AuthStatusData;
  for (const candidate of [
    record.nickname,
    record.display_name,
    record.account_name,
    record.user?.nickname,
    record.user?.display_name,
  ]) {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim().slice(0, 120);
      if (trimmed) return trimmed;
    }
  }
  return undefined;
}

interface ActiveQrSession {
  qrDataUrl: string;
  expiresAt?: string;
  deadlineMs: number;
  pollIntervalSec: number;
  scanned: boolean;
  /** Transient poll failures in a row. */
  failures: number;
}

export function createDouyinSignIn(service: DouyinService): PluginSignInController {
  let activeQr: ActiveQrSession | undefined;
  let starting: Promise<PluginSignInStatus> | undefined;
  let verifiedRuntime = false;
  // The official program also answers "re-authorize" when it cannot read this computer's device
  // information, even for an account that never signed in (acceptance VM). "Sign in again" /
  // "your sign-in expired" is only true once a sign-in existed: an expired token, an account the
  // program still names, or a sign-in this process saw.
  let signedInBefore = false;
  const reauthOrSignedOut = (data?: unknown): PluginSignInStatus =>
    signedInBefore || extractAccountDisplayName(data)
      ? { state: "reauth_required", runtimeInstalled: true }
      : { state: "signed_out", runtimeInstalled: true };

  function errorStatus(
    error: unknown,
    signal: AbortSignal,
    runtimeInstalled: boolean,
  ): PluginSignInStatus {
    const code =
      (signal.aborted && signal.reason?.name === "TimeoutError") ||
      (error instanceof DOMException && error.name === "TimeoutError")
        ? "REQUEST_TIMEOUT"
        : signal.aborted
          ? "REQUEST_CANCELED"
          : error instanceof Blocked
            ? error.message
            : error instanceof Error && error.message === "runtime_spawn_failed"
              ? "runtime_spawn_failed"
              : "SIGN_IN_UNAVAILABLE";
    return { state: "error", errorCode: code, runtimeInstalled };
  }

  async function readSignedInAccount(signal: AbortSignal): Promise<string | undefined> {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(2_000)]);
    const status = await service.run({ kind: "auth_status" }, bounded).catch(() => undefined);
    // The sign-in itself succeeded; the optional display name is not worth turning it into an error.
    return status?.ok ? extractAccountDisplayName(status.data) : undefined;
  }

  async function status(signal: AbortSignal): Promise<PluginSignInStatus> {
    signal = AbortSignal.any([signal, AbortSignal.timeout(STATUS_TIMEOUT_MS)]);
    const progress = service.installProgress();
    if (progress) return { state: "installing", progress, runtimeInstalled: false };
    // During QR generation an auth-status command would queue behind login_begin, delaying both
    // progress feedback and later attempts. The start request owns the actual sign-in result.
    if (starting)
      return verifiedRuntime
        ? { state: "signed_out", runtimeInstalled: true }
        : { state: "installing", progress: { phase: "verifying" }, runtimeInstalled: false };
    let runtimeInstalled = false;
    try {
      const installed = await service.installedStatus(signal);
      if (!installed) {
        activeQr = undefined;
        return { state: "not_installed", runtimeInstalled: false };
      }
      runtimeInstalled = true;
      if (activeQr && Date.now() < activeQr.deadlineMs) {
        return {
          state: activeQr.scanned ? "scanned" : "pending_qr",
          qrDataUrl: activeQr.qrDataUrl,
          ...(activeQr.expiresAt ? { expiresAt: activeQr.expiresAt } : {}),
          pollIntervalSec: activeQr.pollIntervalSec,
          usageNotesUrl: USAGE_NOTES,
          runtimeInstalled: true,
        };
      }
      const result = await service.run({ kind: "auth_status" }, signal);
      if (!result.ok) {
        if (result.code === "AUTH_REQUIRED") return { state: "signed_out", runtimeInstalled: true };
        if (result.code === "AUTH_EXPIRED")
          return { state: "reauth_required", runtimeInstalled: true };
        if (result.code === "AUTH_DEVICE_CHANGED") return reauthOrSignedOut();
        return { state: "error", errorCode: result.code, runtimeInstalled: true };
      }
      const auth = result.data as AuthStatusData;
      if (auth.reauthorization_required === true) return reauthOrSignedOut(auth);
      if (auth.logged_in === true) {
        activeQr = undefined;
        signedInBefore = true;
        const accountDisplayName = extractAccountDisplayName(auth);
        return {
          state: "signed_in",
          ...(accountDisplayName ? { accountDisplayName } : {}),
          runtimeInstalled: true,
        };
      }
      return { state: "signed_out", runtimeInstalled: true };
    } catch (error) {
      return errorStatus(error, signal, runtimeInstalled);
    }
  }

  async function startNow(force: boolean, signal: AbortSignal): Promise<PluginSignInStatus> {
    const started = performance.now();
    activeQr = undefined;
    verifiedRuntime = false;
    let stage = "login_prepare_runtime";
    service.trace?.(stage, "started");
    try {
      await service.ensureInstalled(signal);
      signal.throwIfAborted();
      verifiedRuntime = true;
      // The long budget is only for downloading the verified runtime. Once it is available,
      // queueing, CLI startup and PNG retrieval must finish within the short QR budget.
      signal = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
      service.trace?.(stage, "ok", Math.round(performance.now() - started));
      stage = "login_request_qr";
      service.trace?.(stage, "started");
      const begin = await service.run({ kind: "login_begin", force }, signal);
      signal.throwIfAborted();
      if (!begin.ok) {
        service.trace?.(stage, begin.code, Math.round(performance.now() - started));
        return { state: "error", errorCode: begin.code, runtimeInstalled: true };
      }
      const data = begin.data as LoginState;
      if (data?.status === "success") {
        service.trace?.(stage, "signed_in", Math.round(performance.now() - started));
        activeQr = undefined;
        signedInBefore = true;
        const accountDisplayName =
          extractAccountDisplayName(data) ?? (await readSignedInAccount(signal));
        return {
          state: "signed_in",
          ...(accountDisplayName ? { accountDisplayName } : {}),
          runtimeInstalled: true,
        };
      }
      if (!data || data.status !== "pending") {
        service.trace?.(stage, "INVALID_RESPONSE");
        return { state: "error", errorCode: "INVALID_RESPONSE", runtimeInstalled: true };
      }
      service.trace?.(stage, "pending", Math.round(performance.now() - started));

      stage = "login_read_qr";
      service.trace?.(stage, "started");
      const stateDir = service.stateDir();
      const qr = stateDir
        ? await readVerifiedTempPng({
            filePath: data.qr_image_path,
            stateDir,
            platform: service.platform,
            signal,
            maxBytes: MAX_QR_BYTES,
          })
        : undefined;
      signal.throwIfAborted();
      if (!qr) {
        service.trace?.(stage, "QR_UNAVAILABLE");
        return { state: "error", errorCode: "QR_UNAVAILABLE", runtimeInstalled: true };
      }
      // Immediately remove the temporary PNG on disk once encoded into the in-memory data URL.
      await removeTempFile(qr.path);
      signal.throwIfAborted();
      service.trace?.(stage, "ok");
      stage = "login_qr_ready";

      const { iso: expiresAt, deadlineMs } = parseExpiry(data.expires_at);
      const pollIntervalSec = pollSeconds(data.retry_after_seconds ?? data.interval_seconds);
      const qrDataUrl = `data:image/png;base64,${qr.base64}`;
      activeQr = { qrDataUrl, expiresAt, deadlineMs, pollIntervalSec, scanned: false, failures: 0 };
      service.trace?.(stage, "ok", Math.round(performance.now() - started));
      return {
        state: "pending_qr",
        qrDataUrl,
        ...(expiresAt ? { expiresAt } : {}),
        pollIntervalSec,
        usageNotesUrl: USAGE_NOTES,
        runtimeInstalled: true,
      };
    } catch (error) {
      const result = errorStatus(error, signal, verifiedRuntime);
      service.trace?.(
        stage,
        result.errorCode ?? "unknown",
        Math.round(performance.now() - started),
      );
      return result;
    }
  }

  function start(input: { force?: boolean }, signal: AbortSignal): Promise<PluginSignInStatus> {
    if (starting) return starting;
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(START_TIMEOUT_MS)]);
    const work = startNow(input.force === true, bounded).finally(() => {
      if (starting === work) starting = undefined;
    });
    starting = work;
    return work;
  }

  // The official CLI forbids concurrent `--complete` calls; two open drawers (or a slow check
  // overlapping the next tick) would otherwise race, and the loser's error would replace the
  // winner's success on screen.
  let polling: Promise<PluginSignInStatus> | undefined;
  function poll(signal: AbortSignal): Promise<PluginSignInStatus> {
    if (polling) return polling;
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(STATUS_TIMEOUT_MS)]);
    const work = pollNow(bounded).finally(() => {
      if (polling === work) polling = undefined;
    });
    polling = work;
    return work;
  }

  /** A failed check may still have finished the sign-in (another check won the race). */
  async function settledAfterFailure(
    fallback: PluginSignInStatus,
    signal: AbortSignal,
  ): Promise<PluginSignInStatus> {
    const auth = await service.run({ kind: "auth_status" }, signal).catch(() => undefined);
    if (!auth?.ok || activeQr) return fallback;
    const data = auth.data as AuthStatusData;
    if (data.logged_in !== true || data.reauthorization_required === true) return fallback;
    activeQr = undefined;
    signedInBefore = true;
    const accountDisplayName = extractAccountDisplayName(data);
    return {
      state: "signed_in",
      ...(accountDisplayName ? { accountDisplayName } : {}),
      runtimeInstalled: true,
    };
  }

  function waitingView(session: ActiveQrSession): PluginSignInStatus {
    return {
      state: session.scanned ? "scanned" : "pending_qr",
      qrDataUrl: session.qrDataUrl,
      ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
      pollIntervalSec: session.pollIntervalSec,
      usageNotesUrl: USAGE_NOTES,
      runtimeInstalled: true,
    };
  }

  async function pollNow(signal: AbortSignal): Promise<PluginSignInStatus> {
    const progress = service.installProgress();
    if (progress) return { state: "installing", progress, runtimeInstalled: false };
    const session = activeQr;
    if (!session) return status(signal);
    if (Date.now() >= session.deadlineMs) {
      activeQr = undefined;
      return { state: "expired", runtimeInstalled: true };
    }
    try {
      const check = await service.run({ kind: "login_complete" }, signal);
      signal.throwIfAborted();
      if (activeQr !== session) return status(signal);
      if (!check.ok) {
        if (check.code === "AUTH_EXPIRED" || check.code === "AUTH_NO_PENDING") {
          activeQr = undefined;
          return settledAfterFailure({ state: "expired", runtimeInstalled: true }, signal);
        }
        if (check.code === "AUTH_DENIED") {
          activeQr = undefined;
          return { state: "error", errorCode: "AUTH_DENIED", runtimeInstalled: true };
        }
        // A failed request must not look like another successful pending poll for ten minutes.
        if (check.retryable || check.code === "REQUEST_TIMEOUT") {
          if (++session.failures < QR_TRANSIENT_FAILURES) return waitingView(session);
          activeQr = undefined;
          return { state: "error", errorCode: check.code, runtimeInstalled: true };
        }
        activeQr = undefined;
        return settledAfterFailure(
          { state: "error", errorCode: check.code, runtimeInstalled: true },
          signal,
        );
      }
      const data = check.data as LoginState;
      if (data?.status === "success") {
        activeQr = undefined;
        signedInBefore = true;
        const accountDisplayName =
          extractAccountDisplayName(data) ?? (await readSignedInAccount(signal));
        return {
          state: "signed_in",
          ...(accountDisplayName ? { accountDisplayName } : {}),
          runtimeInstalled: true,
        };
      }
      if (!data || !["pending", "scanned", "confirming"].includes(String(data.status))) {
        activeQr = undefined;
        return { state: "error", errorCode: "INVALID_RESPONSE", runtimeInstalled: true };
      }
      session.failures = 0;
      const scanned =
        data.scanned === true || data.status === "scanned" || data.status === "confirming";
      activeQr.scanned = scanned || activeQr.scanned;
      activeQr.pollIntervalSec = pollSeconds(
        data.retry_after_seconds ?? data.interval_seconds,
        activeQr.pollIntervalSec,
      );
      return waitingView(activeQr);
    } catch (error) {
      const failed = errorStatus(error, signal, true);
      if (
        activeQr === session &&
        failed.state === "error" &&
        failed.errorCode === "REQUEST_TIMEOUT" &&
        ++session.failures < QR_TRANSIENT_FAILURES
      )
        return waitingView(session);
      if (activeQr === session) activeQr = undefined;
      return failed;
    }
  }

  async function signOut(
    input: { removeRuntime?: boolean },
    signal: AbortSignal,
  ): Promise<PluginSignInStatus> {
    activeQr = undefined;
    if (input.removeRuntime) {
      await service.disconnect(signal);
      signal.throwIfAborted();
      return { state: "not_installed", runtimeInstalled: false };
    }
    await service.signOutOnly(signal);
    signal.throwIfAborted();
    const installed = Boolean(await service.installedStatus(signal).catch(() => undefined));
    return {
      state: installed ? "signed_out" : "not_installed",
      runtimeInstalled: installed,
    };
  }

  return { status, start, poll, signOut };
}

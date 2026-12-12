import { PhoneDataErrorSchema, RpcError, RpcErrorCodes } from "@pibot/protocol";
import { type PibotAndroidModule, pibotAndroid } from "../../../modules/pibot-android/index.ts";
import type { PhoneSmsSource } from "./serve.ts";

const POLL_MS = 3_000;
/**
 * Messages from just before the request still count: the page may have sent the SMS first, or the
 * user solved a slider while no run was waiting (phone test 2026-12-12: two minutes missed a code
 * sent during a human check). Codes usually stay valid about five minutes.
 */
const LEAD_MS = 300_000;
const failure = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return new RpcError(
    RpcErrorCodes.unsupported,
    PhoneDataErrorSchema.safeParse(code).data ?? "phone_failed",
  );
};
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(done, ms);
    function done() {
      signal.removeEventListener("abort", stop);
      resolve();
    }
    function stop() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", stop, { once: true });
  });

function smsSource(android: PibotAndroidModule): PhoneSmsSource {
  return {
    capabilities: () => android.smsCapabilities(),
    async lookBack(senderHint, sources) {
      const since = Date.now() - LEAD_MS;
      const hint = senderHint ?? null;
      // A failed look-back is not a failed request: the consent wait that follows still runs.
      const inbox = sources.inbox
        ? await android.readRecentCode(hint, since).catch(() => null)
        : null;
      if (inbox) return inbox;
      return sources.notifications
        ? await android.recentNotificationCode(hint, since).catch(() => null)
        : null;
    },
    async waitConsent(senderHint, waitMs, signal) {
      signal.throwIfAborted();
      // The computer gave up (session ended or the Bot's call was cancelled): stop listening.
      const cancel = () => void android.cancelConsentCode().catch(() => undefined);
      signal.addEventListener("abort", cancel, { once: true });
      try {
        return await android.waitForConsentCode(senderHint ?? null, waitMs);
      } catch (error) {
        throw failure(error);
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
    async scanRecent(senderHint, waitMs, signal) {
      const since = Date.now() - LEAD_MS;
      const deadline = performance.now() + waitMs;
      for (;;) {
        signal.throwIfAborted();
        // Include a final query at the cutoff. A loop conditioned on time before the query
        // skips the last poll after the final shortened sleep, missing the end of the window.
        const last = performance.now() >= deadline;
        let found: Awaited<ReturnType<typeof android.readRecentCode>>;
        try {
          found = await android.readRecentCode(senderHint ?? null, since);
        } catch {
          throw new RpcError(RpcErrorCodes.unsupported, "phone_permission_denied");
        }
        signal.throwIfAborted();
        if (found) return found;
        if (last) break;
        await sleep(
          Math.min(POLL_MS, Math.max(0, Math.ceil(deadline - performance.now()))),
          signal,
        );
      }
      throw new RpcError(RpcErrorCodes.unsupported, "phone_sms_timeout");
    },
  };
}
/** The Android module; undefined on iOS and in builds without the module. */
export const nativeSms = pibotAndroid ? smsSource(pibotAndroid) : undefined;

/** The READ_SMS fallback switch asks the system permission; false when this build lacks it. */
export async function requestSmsRead() {
  if (!pibotAndroid) return false;
  try {
    return (await pibotAndroid.requestReadSms()).granted;
  } catch {
    return false;
  }
}

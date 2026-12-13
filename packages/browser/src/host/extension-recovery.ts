import { RpcError, RpcErrorCodes } from "@pibot/browser-contract/full";

type Extension = { call(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> };

/** A cheap call that touches no page: the extension answers it unless it is wedged itself. */
const PING_MS = 4_000;
/** Waiting for a dropped connection to say hello again, inside the step's own time. */
const RECONNECT_MS = 8_000;
/** The one retry gets less than a first try: the brain gives the whole step 60 s. */
export const RETRY_MS = 15_000;
/** Steps that only read, or open an address again: safe to repeat after a timeout. */
const REPEATABLE = new Set(["open", "snapshot", "tabs", "screenshot", "sleeping"]);

const LOST = new Set([
  "browser_extension_timeout",
  "browser_extension_cancelled",
  "browser_extension_disconnected",
]);

export const extensionTimedOut = (error: unknown) =>
  error instanceof RpcError && error.message === "browser_extension_timeout";

/** A retry that ran into the same silence (or its own deadline), not a real answer. */
export const extensionLost = (error: unknown) =>
  error instanceof RpcError && LOST.has(error.message);

export type TimeoutDiagnosis = {
  /** The extension still answers; the page (loading, busy or behind a dialog) did not. */
  answered: boolean;
  reconnected: boolean;
  /** Repeat the step once (in a new tab for an open whose old tab is stuck). */
  retry: "same" | "new_tab" | undefined;
};

/**
 * After a step timed out: is it the extension or the page? A wedged connection is dropped so the
 * extension reconnects (it does so by itself within seconds); a repeatable step then runs once
 * more. Nothing here waits longer than the brain's 60 s for the whole step allows.
 */
export async function diagnoseTimeout(input: {
  name: string;
  botId: string;
  extension: Extension;
  reconnect?: (signal: AbortSignal) => Promise<boolean>;
  signal?: AbortSignal;
}): Promise<TimeoutDiagnosis> {
  const bounded = (ms: number) =>
    input.signal
      ? AbortSignal.any([input.signal, AbortSignal.timeout(ms)])
      : AbortSignal.timeout(ms);
  let answered = false;
  try {
    await input.extension.call("tabs", { botId: input.botId }, bounded(PING_MS));
    answered = true;
  } catch (error) {
    input.signal?.throwIfAborted();
    // A coded refusal (the person took the tab over, a dialog holds the tabs) is still an
    // answer; only silence means the connection itself is stuck.
    answered = error instanceof RpcError && !LOST.has(error.message);
  }
  let reconnected = false;
  if (!answered && input.reconnect) {
    reconnected = await input.reconnect(bounded(RECONNECT_MS)).catch(() => false);
    input.signal?.throwIfAborted();
  }
  const repeatable = REPEATABLE.has(input.name);
  return {
    answered,
    reconnected,
    retry: !repeatable
      ? undefined
      : answered
        ? input.name === "open"
          ? "new_tab"
          : undefined
        : reconnected
          ? "same"
          : undefined,
  };
}

/** What the model reads when recovery did not help. */
export function timeoutError(diagnosis: TimeoutDiagnosis) {
  return new RpcError(
    RpcErrorCodes.timeout,
    diagnosis.answered
      ? "browser_page_not_responding"
      : diagnosis.reconnected
        ? "browser_extension_reconnected"
        : "browser_extension_not_responding",
  );
}

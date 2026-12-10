import { type LinkReason, linkReason, NoiseHandshakeError, plannedLinkEnd } from "@pibot/link";
import { RoomClosedError } from "../link/socket.ts";

export { linkReason as transportReason, linkSummaryKey as summaryKey } from "@pibot/link";
export const plannedEnd = plannedLinkEnd;

/** Own error codes only (snake_case); anything else may carry addresses or keys. */
export const FIXED_CODE = /^[a-z][a-z0-9_]{2,60}$/;
/** A drop this soon after the computer woke or changed networks is put down to that. */
const WAKE_WINDOW_MS = 30_000;

export interface WakeCause {
  reason: "wake" | "network_change";
  at: number;
}

/** Why one connect attempt ended before a session was up. */
export function attemptReason(error: unknown, watchdog: boolean): LinkReason {
  if (error instanceof NoiseHandshakeError)
    return { reason: "handshake_failed", detail: error.phase };
  if (error instanceof RoomClosedError) {
    if (error.code === "relay_unreachable")
      return { reason: "relay_unreachable", ...(error.detail ? { detail: error.detail } : {}) };
    if (error.code === "local_close")
      return { reason: watchdog ? "watchdog_timeout" : "local_close" };
    return linkReason(error.code);
  }
  if (watchdog) return { reason: "watchdog_timeout" };
  const message = error instanceof Error ? error.message : "";
  return { reason: FIXED_CODE.test(message) ? message : "unexpected" };
}

/** A drop right after a host wake or network change is put down to it; the raw code stays. */
export function withWake(value: LinkReason, wake: WakeCause | undefined, now: number): LinkReason {
  if (!wake || now - wake.at > WAKE_WINDOW_MS || plannedLinkEnd(value.reason)) return value;
  if (value.reason === "handshake_failed") return value;
  return {
    reason: wake.reason === "wake" ? "sleep_wake" : "network_change",
    transport: value.reason,
    ...(value.detail !== undefined ? { detail: value.detail } : {}),
  };
}

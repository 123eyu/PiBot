import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import { AUTO_STUN_URLS, DEFAULT_STUN_URL, type RemoteDirect } from "@pibot/remote-contract";
import { desktopNetworkHint } from "./network-hint.ts";

/**
 * With the default STUN address, Pi Bot asks every listed lookup service once per network and then
 * uses the one that answered fastest (maintainers 2026-12-02): Cloudflare took 200–330 ms from
 * mainland China while a domestic service answered in about 20 ms. Only with the choice 「自动」;
 * otherwise the chosen address is used as is.
 */
const RESULT_MS = 6 * 60 * 60_000;
/**
 * A comparison where nobody answered is retried soon once, then every few minutes. In the owner's
 * logs about half of those ran in the first seconds after the computer woke, before its network
 * was back (the host's wake event arrived 3 s later); the next comparison then answered.
 */
const FIRST_FAILED_MS = 30_000;
const FAILED_MS = 5 * 60_000;
/** Cloudflare answered in up to ~1 s right after a wake from mainland China; 1.5 s was too tight. */
const ANSWER_MS = 3000;
const RESEND_MS = [500, 1500];
/** A timer that fires this late means the event loop was stalled, not that nobody answered. */
const STALL_MS = 2000;
const MAGIC_COOKIE = 0x2112a442;

export interface StunChoiceLog {
  info(message: string): void;
}
/** Why one service gave no answer: fixed codes for the log, never an address. */
export type StunFailure = "invalid" | "dns" | "socket" | "timeout" | "stalled" | "cancelled";
export interface StunMeasurement {
  ms?: number;
  fail?: StunFailure;
}

/** Interfaces only: changes whenever the machine joins another network (Wi-Fi, VPN, cable). */
function networkKey() {
  return Object.values(networkInterfaces())
    .flatMap((items) => items ?? [])
    .filter((item) => !item.internal)
    .map((item) => item.address)
    .sort()
    .join(",");
}

/** One STUN Binding request (RFC 8489); resolves the round trip in ms or why there was none. */
export async function measureStunDetailed(
  url: string,
  signal: AbortSignal,
): Promise<StunMeasurement> {
  const match = /^stun:(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(url);
  if (!match) return { fail: "invalid" };
  const host = (match[1] as string).replace(/^\[|\]$/g, "");
  const port = Number(match[2] ?? 3478);
  let address: { address: string; family: number };
  try {
    // IPv4 first: a host with a broken IPv6 route (common behind a TUN proxy) otherwise got the
    // AAAA answer and waited out the whole window for a packet that could never leave.
    const all = await lookup(host, { all: true });
    const pick = all.find((item) => item.family === 4) ?? all[0];
    if (!pick) return { fail: "dns" };
    address = pick;
  } catch {
    return { fail: "dns" };
  }
  if (signal.aborted) return { fail: "cancelled" };
  const socket = createSocket(address.family === 6 ? "udp6" : "udp4");
  const transaction = randomBytes(12);
  const request = Buffer.alloc(20);
  request.writeUInt16BE(0x0001, 0);
  request.writeUInt16BE(0, 2);
  request.writeUInt32BE(MAGIC_COOKIE, 4);
  transaction.copy(request, 8);
  return new Promise((resolve) => {
    const started = performance.now();
    const resends: ReturnType<typeof setTimeout>[] = [];
    let sendFailed = false;
    const finish = (value: StunMeasurement) => {
      clearTimeout(timer);
      for (const resend of resends) clearTimeout(resend);
      signal.removeEventListener("abort", aborted);
      socket.removeAllListeners("message");
      try {
        socket.close();
      } catch {
        /* Already closed after a socket error. */
      }
      resolve(value);
    };
    const aborted = () => finish({ fail: "cancelled" });
    const timer = setTimeout(() => {
      const late = performance.now() - started - ANSWER_MS;
      finish({ fail: late > STALL_MS ? "stalled" : sendFailed ? "socket" : "timeout" });
    }, ANSWER_MS);
    signal.addEventListener("abort", aborted, { once: true });
    socket.on("error", () => finish({ fail: "socket" }));
    socket.on("message", (data) => {
      if (
        data.length >= 20 &&
        data.readUInt16BE(0) === 0x0101 &&
        data.readUInt32BE(4) === MAGIC_COOKIE &&
        data.subarray(8, 20).equals(transaction)
      )
        finish({ ms: performance.now() - started });
    });
    // A send error (no route) is kept for the result instead of ending at once: the route may
    // come back within the window right after a wake.
    const send = () =>
      socket.send(request, port, address.address, (error) => {
        if (error) sendFailed = true;
      });
    send();
    // A lost UDP datagram is normal; resends keep a lossy network from losing the comparison.
    for (const at of RESEND_MS) resends.push(setTimeout(send, at));
  });
}

/** The round trip in ms, or undefined when the service did not answer. */
export async function measureStun(url: string, signal: AbortSignal): Promise<number | undefined> {
  return (await measureStunDetailed(url, signal)).ms;
}

export function createStunChoice(log: StunChoiceLog, measure = measureStunDetailed) {
  let chosen:
    | { url: string; network: string; until: number; failed: boolean; tun: boolean }
    | undefined;
  let failures = 0;
  let running: AbortController | undefined;
  const listeners = new Set<() => void>();
  const refresh = (network: string) => {
    if (running) return;
    const attempt = new AbortController();
    running = attempt;
    void Promise.all(
      AUTO_STUN_URLS.map(
        async (url): Promise<{ url: string } & StunMeasurement> => ({
          url,
          ...(await measure(url, attempt.signal)),
        }),
      ),
    )
      .then((results) => {
        if (attempt.signal.aborted) return;
        const answered = results
          .filter((result): result is { url: string; ms: number } => result.ms !== undefined)
          .sort((a, b) => a.ms - b.ms);
        const best = answered[0];
        failures = best ? 0 : failures + 1;
        // The connection-method settings explain a failed comparison; a TUN proxy changes what
        // they say. Diagnostic hint only.
        const tun = desktopNetworkHint([]) === "local_tun_proxy";
        chosen = {
          url: best?.url ?? DEFAULT_STUN_URL,
          network,
          until: Date.now() + (best ? RESULT_MS : failures > 1 ? FAILED_MS : FIRST_FAILED_MS),
          failed: !best,
          tun,
        };
        // Service names, timings and fixed failure codes only: no address of this machine.
        log.info(
          JSON.stringify({
            module: "remote-stun",
            event: "stun_chosen",
            chosen: chosen.url,
            results: results.map(({ url, ms, fail }) => ({
              url,
              ms: ms === undefined ? null : Math.round(ms),
              ...(fail ? { fail } : {}),
            })),
            ...(tun ? { tun: 1 } : {}),
            ...(best ? {} : { failures }),
          }),
        );
        for (const listener of listeners) {
          try {
            listener();
          } catch {
            /* A state listener never breaks the comparison. */
          }
        }
      })
      .finally(() => {
        if (running === attempt) running = undefined;
      });
  };
  return {
    /**
     * The address to hand to WebRTC now. Never waits: until the first comparison on this network
     * finishes, the default is used and the comparison runs in the background.
     */
    url(direct: RemoteDirect, compare: boolean): string | undefined {
      if (direct.mode !== "stun") return undefined;
      if (direct.stunUrl !== DEFAULT_STUN_URL || !compare) return direct.stunUrl;
      const network = networkKey();
      const fresh = chosen && chosen.network === network && chosen.until > Date.now();
      if (!fresh) refresh(network);
      return chosen?.network === network ? chosen.url : DEFAULT_STUN_URL;
    },
    /**
     * Whether the last automatic comparison on this network got no answer at all, and whether a
     * local TUN proxy was up then. For the plain-words note in the connection-method settings.
     */
    status(): { noAnswer: boolean; tun: boolean } {
      const current = chosen && chosen.network === networkKey() ? chosen : undefined;
      return { noAnswer: current?.failed === true, tun: current?.tun === true };
    },
    /** After a wake or network change: a comparison nobody answered is retried on next use. */
    reset() {
      if (chosen?.failed) chosen.until = 0;
    },
    onResult(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      running?.abort();
      running = undefined;
      listeners.clear();
    },
  };
}
export type StunChoice = ReturnType<typeof createStunChoice>;

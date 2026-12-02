import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import { AUTO_STUN_URLS, DEFAULT_STUN_URL, type RemoteDirect } from "@pibot/remote-contract";

/**
 * With the default STUN address, Pi Bot asks every listed lookup service once per network and then
 * uses the one that answered fastest (maintainers 2026-12-02): Cloudflare took 200–330 ms from
 * mainland China while a domestic service answered in about 20 ms. Only with the choice 「自动」;
 * otherwise the chosen address is used as is.
 */
const RESULT_MS = 6 * 60 * 60_000;
const FAILED_MS = 5 * 60_000;
const ANSWER_MS = 1500;
const RESEND_MS = 500;
const MAGIC_COOKIE = 0x2112a442;

export interface StunChoiceLog {
  info(message: string): void;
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

/** One STUN Binding request (RFC 8489); resolves the round trip in ms, or undefined. */
export async function measureStun(url: string, signal: AbortSignal): Promise<number | undefined> {
  const match = /^stun:(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(url);
  if (!match) return undefined;
  const host = (match[1] as string).replace(/^\[|\]$/g, "");
  const port = Number(match[2] ?? 3478);
  let address: { address: string; family: number };
  try {
    address = await lookup(host);
  } catch {
    return undefined;
  }
  if (signal.aborted) return undefined;
  const socket = createSocket(address.family === 6 ? "udp6" : "udp4");
  const transaction = randomBytes(12);
  const request = Buffer.alloc(20);
  request.writeUInt16BE(0x0001, 0);
  request.writeUInt16BE(0, 2);
  request.writeUInt32BE(MAGIC_COOKIE, 4);
  transaction.copy(request, 8);
  return new Promise((resolve) => {
    const started = performance.now();
    let resend: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: number | undefined) => {
      clearTimeout(timer);
      clearTimeout(resend);
      signal.removeEventListener("abort", aborted);
      socket.removeAllListeners("message");
      socket.close();
      resolve(value);
    };
    const aborted = () => finish(undefined);
    const timer = setTimeout(() => finish(undefined), ANSWER_MS);
    signal.addEventListener("abort", aborted, { once: true });
    // A lost UDP datagram is normal; one resend keeps a lossy network from losing the comparison.
    socket.on("error", () => finish(undefined));
    socket.on("message", (data) => {
      if (
        data.length >= 20 &&
        data.readUInt16BE(0) === 0x0101 &&
        data.readUInt32BE(4) === MAGIC_COOKIE &&
        data.subarray(8, 20).equals(transaction)
      )
        finish(performance.now() - started);
    });
    const send = () => socket.send(request, port, address.address, () => {});
    send();
    resend = setTimeout(send, RESEND_MS);
  });
}

export function createStunChoice(log: StunChoiceLog, measure = measureStun) {
  let chosen: { url: string; network: string; until: number } | undefined;
  let running: AbortController | undefined;
  const refresh = (network: string) => {
    if (running) return;
    const attempt = new AbortController();
    running = attempt;
    void Promise.all(
      AUTO_STUN_URLS.map(
        async (url): Promise<{ url: string; ms: number | undefined }> => ({
          url,
          ms: await measure(url, attempt.signal),
        }),
      ),
    )
      .then((results) => {
        if (attempt.signal.aborted) return;
        const answered = results
          .filter((result): result is { url: string; ms: number } => result.ms !== undefined)
          .sort((a, b) => a.ms - b.ms);
        const best = answered[0];
        chosen = {
          url: best?.url ?? DEFAULT_STUN_URL,
          network,
          until: Date.now() + (best ? RESULT_MS : FAILED_MS),
        };
        // Service names and timings only: no address of this machine.
        log.info(
          JSON.stringify({
            module: "remote-stun",
            event: "stun_chosen",
            chosen: chosen.url,
            results: results.map(({ url, ms }) => ({
              url,
              ms: ms === undefined ? null : Math.round(ms),
            })),
          }),
        );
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
    dispose() {
      running?.abort();
      running = undefined;
    },
  };
}
export type StunChoice = ReturnType<typeof createStunChoice>;

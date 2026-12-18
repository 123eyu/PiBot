import { rateKey } from "@pibot/link/room";
import type { RateLimitBinding, RelayEnv } from "./types.ts";

/** Per minute; the Rate Limiting bindings in wrangler.jsonc carry the same numbers. */
export const LIMITS = {
  connection: 60,
  push: 30,
  /** High enough for many computers behind one shared address (an office, a VPN exit). */
  pushIp: 300,
  /** One phone, whichever computers it is paired with. */
  pushToken: 60,
} as const;
export type LimitKind = keyof typeof LIMITS;

async function allowed(
  kind: LimitKind,
  key: string,
  object: string,
  binding: RateLimitBinding | undefined,
  env: RelayEnv,
) {
  if (binding) {
    try {
      return (await binding.limit({ key })).success;
    } catch {
      // The binding is unavailable: count in memory below instead of letting everything through.
    }
  }
  const stub = env.ROOMS.get(env.ROOMS.idFromName(object));
  const url = `https://room.internal/_limit/${kind}`;
  return (await stub.fetch(url, { method: "POST" })).status === 204;
}

/** The /64 of an IPv6 address: one client can use any address in it. */
export function clientNetwork(ip: string) {
  if (!ip.includes(":") || ip.includes(".")) return ip.slice(ip.lastIndexOf(":") + 1);
  const [head = "", tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const gap = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array<string>(gap).fill("0"), ...right]
    .slice(0, 4)
    .map((part) => part.toLowerCase().replace(/^0+(?=.)/, ""))
    .join(":");
}
const clientKey = (request: Request) =>
  rateKey(clientNetwork(request.headers.get("CF-Connecting-IP") ?? "local"));

export function connectionAllowed(request: Request, env: RelayEnv) {
  const key = clientKey(request);
  return allowed("connection", key, `ip:${key}`, env.CONNECTION_LIMITER, env);
}
/**
 * Anyone can make a valid room ticket, so the per-room limit alone does not hold a caller who
 * uses a new room for every request. Checked before the body is read.
 */
export function pushSenderAllowed(request: Request, env: RelayEnv) {
  const key = clientKey(request);
  return allowed("pushIp", key, `push-ip:${key}`, env.PUSH_IP_LIMITER, env);
}
/** The room limit, plus one per phone that holds across rooms and senders. */
export async function pushAllowed(roomId: string, expoToken: string, env: RelayEnv) {
  const token = rateKey(`push-token:${expoToken}`);
  return (
    (await allowed("pushToken", token, `push-token:${token}`, env.PUSH_TOKEN_LIMITER, env)) &&
    (await allowed("push", roomId, `room:${roomId}`, env.PUSH_LIMITER, env))
  );
}

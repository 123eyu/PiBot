import { randomInt } from "node:crypto";
import { ChannelError } from "./types.ts";

/** Every sign-in starts here; the confirmed sign-in names the host for everything after it. */
export const WEIXIN_API = "https://ilinkai.weixin.qq.com";
/** Release of the platform's own client whose protocol this follows. */
const PROTOCOL_VERSION = [2, 4, 10] as const;
const CLIENT_VERSION = String(
  (PROTOCOL_VERSION[0] << 16) | (PROTOCOL_VERSION[1] << 8) | PROTOCOL_VERSION[2],
);
/** `ret` or `errcode` of a sign-in that ended. */
const SIGN_IN_ENDED = -14;

/** An https origin of the platform itself, or undefined: a token never goes anywhere else. */
export function weixinOrigin(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    const ours = url.hostname === "weixin.qq.com" || url.hostname.endsWith(".weixin.qq.com");
    return url.protocol === "https:" && ours && !url.port && !url.username && !url.password
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}

export interface WeixinRequest {
  fetch: typeof fetch;
  base: string;
  /** Path and query. */
  path: string;
  signal: AbortSignal;
  timeoutMs: number;
  /** Absent: a GET with the application headers only. */
  body?: Record<string, unknown>;
  token?: string;
  appVersion?: string;
}

/** The answer and the server's clock. Failures carry fixed codes only, never the platform's text. */
export async function weixinRequest(
  request: WeixinRequest,
): Promise<{ data: Record<string, unknown>; at: number }> {
  const { body, token } = request;
  const version = (request.appVersion ?? "0").replace(/[^0-9A-Za-z.+-]/g, "").slice(0, 40) || "0";
  const headers: Record<string, string> = {
    "iLink-App-Id": "bot",
    "iLink-App-ClientVersion": CLIENT_VERSION,
    ...(body
      ? {
          "content-type": "application/json",
          AuthorizationType: "ilink_bot_token",
          "X-WECHAT-UIN": Buffer.from(String(randomInt(2 ** 32))).toString("base64"),
        }
      : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const info = {
    channel_version: `${PROTOCOL_VERSION.join(".")}/pibot-${version}`,
    bot_agent: `PiBot/${version}`,
  };
  let response: Response;
  let raw: string;
  try {
    response = await request.fetch(`${request.base}${request.path}`, {
      method: body ? "POST" : "GET",
      headers,
      // A redirect must not carry the token to another host.
      redirect: "error",
      ...(body ? { body: JSON.stringify(token ? { ...body, base_info: info } : body) } : {}),
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(request.timeoutMs)]),
    });
    raw = await response.text();
  } catch (error) {
    if (request.signal.aborted) throw error;
    throw new ChannelError("network_unreachable");
  }
  if (response.status === 429) throw new ChannelError("rate_limited");
  if (!response.ok) throw new ChannelError("platform_unavailable");
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ChannelError("platform_unavailable");
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new ChannelError("platform_unavailable");
  return {
    data: data as Record<string, unknown>,
    at: Date.parse(response.headers.get("date") ?? "") || Date.now(),
  };
}

/** Bot calls answer 200 with their own result code; most leave it out when all went well. */
export function weixinResult(data: Record<string, unknown>): "ok" | "ended" | "refused" {
  if (data.ret === SIGN_IN_ENDED || data.errcode === SIGN_IN_ENDED) return "ended";
  return (data.ret ?? 0) === 0 && (data.errcode ?? 0) === 0 ? "ok" : "refused";
}

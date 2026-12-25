/*
 * One GET through Electron's network stack for a voice model file. Chromium follows the system
 * proxy (Clash, a corporate PAC) the same way the updater does, which an undici request would
 * ignore; the app's own proxy setting replaces it when the user saved one. Redirects are taken
 * one hop at a time and only to the model hosts' HTTPS CDNs.
 */
import type { IncomingMessage } from "electron";
import { net } from "electron";
import { sourceHostAllowed } from "./voice-catalog.ts";

const MAX_REDIRECTS = 5;

export class VoiceFetchError extends Error {
  constructor(readonly reason: "network" | "status" | "host" | "aborted") {
    super(reason);
  }
}

export interface VoiceResponse {
  status: number;
  /** Total size from Content-Range when the server honoured the range. */
  rangeTotal?: number;
  body: IncomingMessage;
}

function checkedUrl(input: string) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new VoiceFetchError("host");
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443"))
    throw new VoiceFetchError("host");
  if (!sourceHostAllowed(url.hostname)) throw new VoiceFetchError("host");
  return url;
}

function header(response: IncomingMessage, name: string) {
  const value = response.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Resolves with the response once headers arrive; the caller reads or destroys the body. */
export function voiceGet(options: {
  session: Electron.Session;
  url: string;
  /** Byte offset to resume from; 0 asks for the whole file. */
  start: number;
  /** Last byte wanted, for the small speed probe. */
  end?: number;
  signal: AbortSignal;
  proxyLogin?: (auth: Electron.AuthInfo) => { username: string; password: string } | undefined;
}): Promise<VoiceResponse> {
  const url = checkedUrl(options.url);
  return new Promise((resolve, reject) => {
    if (options.signal.aborted) {
      reject(new VoiceFetchError("aborted"));
      return;
    }
    const request = net.request({
      method: "GET",
      url: url.href,
      session: options.session,
      redirect: "manual",
      useSessionCookies: false,
      credentials: "omit",
      cache: "no-store",
    });
    request.setHeader("User-Agent", "Pi Bot");
    request.setHeader("Accept-Encoding", "identity");
    if (options.start > 0 || options.end !== undefined)
      request.setHeader("Range", `bytes=${options.start}-${options.end ?? ""}`);
    let hops = 0;
    let settled = false;
    const fail = (error: VoiceFetchError) => {
      if (settled) return;
      settled = true;
      options.signal.removeEventListener("abort", abort);
      request.abort();
      reject(error);
    };
    // After the headers the body is the caller's, but cancelling still has to stop the socket.
    const abort = () => {
      if (settled) request.abort();
      else fail(new VoiceFetchError("aborted"));
    };
    options.signal.addEventListener("abort", abort, { once: true });
    request.on("redirect", (_status, _method, redirectUrl) => {
      try {
        checkedUrl(redirectUrl);
      } catch (error) {
        fail(error as VoiceFetchError);
        return;
      }
      if (++hops > MAX_REDIRECTS) fail(new VoiceFetchError("host"));
      else request.followRedirect();
    });
    request.on("login", (auth, callback) => {
      const credentials = auth.isProxy ? options.proxyLogin?.(auth) : undefined;
      // Answering with nothing cancels the request instead of looping on a 407.
      if (credentials) callback(credentials.username, credentials.password);
      else callback();
    });
    request.on("response", (response) => {
      if (settled) return;
      settled = true;
      const release = () => options.signal.removeEventListener("abort", abort);
      response.once("end", release);
      response.once("error", release);
      response.once("aborted", release);
      const range = /^bytes \d+-\d+\/(\d+)$/.exec(header(response, "content-range") ?? "");
      resolve({
        status: response.statusCode,
        ...(range?.[1] ? { rangeTotal: Number(range[1]) } : {}),
        body: response,
      });
    });
    request.on("error", () => fail(new VoiceFetchError("network")));
    request.end();
  });
}

/**
 * Reads a response body chunk by chunk, waiting for each `onChunk` before taking the next.
 * Electron's response can end with only an "aborted" event, which a for-await loop would wait
 * on forever; this settles on every ending, and on `signal`.
 */
export function readBody(
  body: IncomingMessage,
  signal: AbortSignal,
  onChunk: (chunk: Buffer) => Promise<void> | void,
): Promise<void> {
  // Electron's typings leave out the Readable flow control its response implements.
  const flow = body as unknown as { pause(): void; resume(): void };
  return new Promise((resolve, reject) => {
    let settled = false;
    let pending: Promise<void> = Promise.resolve();
    const settle = (error?: unknown) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      body.removeAllListeners("data");
      if (error === undefined) resolve();
      else reject(error);
    };
    const abort = () => settle(new VoiceFetchError("aborted"));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    body.on("data", (chunk: Buffer) => {
      flow.pause();
      pending = pending
        .then(() => (settled ? undefined : onChunk(chunk)))
        .then(
          () => {
            if (!settled) flow.resume();
          },
          (error: unknown) => settle(error),
        );
    });
    body.on("end", () => {
      void pending.then(() => settle());
    });
    body.on("error", () => settle(new VoiceFetchError("network")));
    body.on("aborted", () => settle(new VoiceFetchError("network")));
  });
}

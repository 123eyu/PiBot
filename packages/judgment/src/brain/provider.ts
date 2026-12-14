import https from "node:https";
import tls from "node:tls";
import {
  type Answer,
  type JudgmentState,
  type Outcome,
  type Questions,
  ResponseSchema,
} from "@pibot/judgment-contract";

export type ProviderResult =
  | { outcome: "ok"; answers: Record<string, Answer> }
  | { outcome: Exclude<Outcome, "ok"> };
export interface JudgmentProvider {
  readonly id: "typesafe-user-key" | "pibot-gateway" | "fake";
  ask(
    state: JudgmentState,
    questions: Questions,
    options: { signal: AbortSignal; onOutbound: () => void },
  ): Promise<ProviderResult>;
  /** Non-blocking TLS pre-connect; sends no HTTP request, credentials, or content. */
  warm?(): void;
  dispose?(): void;
}
const TYPESAFE_ENDPOINT = "https://api.typesafe.ai/v1/systemone";
const TYPESAFE_HOST = "api.typesafe.ai";
const TYPESAFE_PORT = 443;
const PREWARM_IDLE_MS = 28_000;

/**
 * Keep-alive HTTPS agent that can hand out one pre-warmed TLS socket to the next request,
 * avoiding an ~850-980 ms cold TLS handshake against the 800 ms runtime budget without sending
 * any HTTP bytes or credentials during warm-up.
 */
class PrewarmHttpsAgent extends https.Agent {
  private prewarmed: tls.TLSSocket | undefined;
  private prewarmTimer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: tls.TLSSocket | undefined;
  private disposed = false;

  constructor() {
    super({ keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 4 });
  }

  private hasFreeSocket(): boolean {
    return Object.values(this.freeSockets).some((sockets) => (sockets?.length ?? 0) > 0);
  }

  private clearPrewarmed(destroy: boolean) {
    if (this.prewarmTimer) {
      clearTimeout(this.prewarmTimer);
      this.prewarmTimer = undefined;
    }
    const socket = this.prewarmed;
    this.prewarmed = undefined;
    if (destroy && socket && !socket.destroyed) socket.destroy();
  }

  warm() {
    if (this.disposed || this.inFlight) return;
    if (this.prewarmed && !this.prewarmed.destroyed && this.prewarmed.writable) return;
    if (this.hasFreeSocket()) return;
    let socket: tls.TLSSocket;
    try {
      socket = tls.connect({
        host: TYPESAFE_HOST,
        port: TYPESAFE_PORT,
        servername: TYPESAFE_HOST,
      });
    } catch {
      // Warm-up is best-effort; never throw into caller paths.
      return;
    }
    this.inFlight = socket;
    socket.setKeepAlive(true, 30_000);
    // A pre-warmed idle socket must never keep a CLI/background process alive on exit.
    socket.unref();
    const drop = () => {
      if (this.inFlight === socket) this.inFlight = undefined;
      if (this.prewarmed === socket) this.clearPrewarmed(false);
    };
    socket.once("error", () => {
      drop();
      if (!socket.destroyed) socket.destroy();
    });
    socket.once("close", drop);
    socket.once("secureConnect", () => {
      if (this.inFlight === socket) this.inFlight = undefined;
      if (this.disposed || socket.destroyed || !socket.writable) {
        if (!socket.destroyed) socket.destroy();
        return;
      }
      this.clearPrewarmed(true);
      this.prewarmed = socket;
      const timer = setTimeout(() => {
        if (this.prewarmed === socket) this.clearPrewarmed(true);
      }, PREWARM_IDLE_MS);
      timer.unref();
      this.prewarmTimer = timer;
    });
  }

  override createConnection(
    options: https.RequestOptions,
    callback?: (err: Error | null, socket: tls.TLSSocket) => void,
  ) {
    const socket = this.prewarmed;
    const host = options.host ?? options.hostname;
    const port = Number(options.port ?? TYPESAFE_PORT);
    if (
      socket &&
      !socket.destroyed &&
      socket.writable &&
      host === TYPESAFE_HOST &&
      port === TYPESAFE_PORT
    ) {
      this.clearPrewarmed(false);
      socket.ref();
      if (callback) callback(null, socket);
      return socket;
    }
    return super.createConnection(options as never, callback as never);
  }

  override destroy() {
    this.disposed = true;
    this.clearPrewarmed(true);
    if (this.inFlight && !this.inFlight.destroyed) this.inFlight.destroy();
    this.inFlight = undefined;
    super.destroy();
  }
}

/** Permit only the pinned TypeSafe endpoint or an explicit IPv4 loopback relay for local testing. */
export function isAllowedJudgmentEndpoint(endpointUrl: string): boolean {
  if (endpointUrl === TYPESAFE_ENDPOINT) return true;
  try {
    const parsed = new URL(endpointUrl);
    return (
      parsed.protocol === "http:" &&
      parsed.hostname === "127.0.0.1" &&
      /^\d+$/.test(parsed.port) &&
      Number(parsed.port) > 0 &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    // Reject malformed URLs rather than parsing loosely.
    return false;
  }
}

function classifyHttpStatus(status: number): Exclude<Outcome, "ok"> {
  if (status === 401 || status === 403) return "authentication";
  if (status === 429) return "rate_limit";
  return "provider_error";
}

function postTypeSafeKeepAlive(
  agent: https.Agent,
  endpoint: string,
  headers: Record<string, string>,
  payload: string,
  signal: AbortSignal,
): Promise<ProviderResult> {
  return new Promise<ProviderResult>((resolve) => {
    let settled = false;
    const done = (result: ProviderResult) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const req = https.request(
      endpoint,
      {
        method: "POST",
        agent,
        headers: {
          ...headers,
          "Content-Length": Buffer.byteLength(payload, "utf8"),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        // Never follow redirects with the credential or retain non-2xx error bodies.
        if (status < 200 || status >= 300) {
          res.resume();
          done({ outcome: classifyHttpStatus(status) });
          return;
        }
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          if (signal.aborted) {
            done({ outcome: "cancelled" });
            return;
          }
          try {
            const parsed = ResponseSchema.safeParse(
              JSON.parse(Buffer.concat(chunks).toString("utf8")),
            );
            done(
              parsed.success
                ? { outcome: "ok", answers: parsed.data.answers }
                : { outcome: "invalid" },
            );
          } catch {
            done({ outcome: "invalid" });
          }
        });
        res.on("error", () => done({ outcome: signal.aborted ? "cancelled" : "network" }));
      },
    );
    const onAbort = () => {
      req.destroy();
      done({ outcome: "cancelled" });
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    req.on("error", () => done({ outcome: signal.aborted ? "cancelled" : "network" }));
    req.end(payload);
  });
}

export function typeSafeProvider(
  getKey: () => Promise<string | null | undefined>,
  fetchImpl: typeof fetch,
  endpointUrl: string = TYPESAFE_ENDPOINT,
): JudgmentProvider {
  const endpoint = isAllowedJudgmentEndpoint(endpointUrl) ? endpointUrl : undefined;
  // Node's default fetch drops idle HTTPS sockets after 4s, causing cold TLS handshakes
  // (~850-980ms) to hit the 800ms runtime timeout between turns. Keep the socket warm
  // when using the default production fetch against the pinned HTTPS endpoint.
  const keepAliveAgent =
    endpoint === TYPESAFE_ENDPOINT && fetchImpl === globalThis.fetch
      ? new PrewarmHttpsAgent()
      : undefined;
  return {
    id: "typesafe-user-key",
    warm() {
      keepAliveAgent?.warm();
    },
    dispose() {
      keepAliveAgent?.destroy();
    },
    async ask(state, questions, { signal, onOutbound }) {
      if (!endpoint) return { outcome: "unsupported" };
      let key: string | null | undefined;
      try {
        key = await getKey();
      } catch {
        return { outcome: "storage_error" };
      }
      if (!key) return { outcome: "no_key" };
      if (signal.aborted) return { outcome: "cancelled" };
      const images = !!Object.keys(state.assets ?? {}).length;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      };
      if (images) headers["TypeSafe-Danger-Zone-Images"] = "true";
      // Never follow redirects with the credential or include the response body in diagnostics.
      try {
        onOutbound();
      } catch {
        return { outcome: signal.aborted ? "cancelled" : "storage_error" };
      }
      const payload = JSON.stringify({
        model: images ? "jev-1.14.0" : "jev-latest",
        state: state.content,
        questions,
        ...(images ? { assets: state.assets } : {}),
      });
      if (keepAliveAgent) {
        return postTypeSafeKeepAlive(keepAliveAgent, endpoint, headers, payload, signal);
      }
      try {
        const response = await fetchImpl(endpoint, {
          method: "POST",
          redirect: "error",
          headers,
          signal,
          body: payload,
        });
        if (!response.ok) {
          await response.body?.cancel();
          return { outcome: classifyHttpStatus(response.status) };
        }
        let body: unknown;
        try {
          body = await response.json();
        } catch {
          return { outcome: signal.aborted ? "cancelled" : "invalid" };
        }
        const parsed = ResponseSchema.safeParse(body);
        return parsed.success
          ? { outcome: "ok", answers: parsed.data.answers }
          : { outcome: "invalid" };
      } catch {
        // Network or abort errors can contain URLs or echoed request content; keep only a class.
        return { outcome: signal.aborted ? "cancelled" : "network" };
      }
    },
  };
}
export const gatewayProvider: JudgmentProvider = {
  id: "pibot-gateway",
  async ask() {
    return { outcome: "unsupported" };
  },
};
export function fakeProvider(
  answer: (state: JudgmentState, questions: Questions) => Record<string, Answer>,
): JudgmentProvider {
  return {
    id: "fake",
    async ask(state, questions, { signal }) {
      return signal.aborted
        ? { outcome: "cancelled" }
        : { outcome: "ok", answers: answer(state, questions) };
    },
  };
}

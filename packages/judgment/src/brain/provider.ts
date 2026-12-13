import https from "node:https";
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
  dispose?(): void;
}
const TYPESAFE_ENDPOINT = "https://api.typesafe.ai/v1/systemone";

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
      ? new https.Agent({ keepAlive: true, keepAliveMsecs: 30_000, maxSockets: 4 })
      : undefined;
  return {
    id: "typesafe-user-key",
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

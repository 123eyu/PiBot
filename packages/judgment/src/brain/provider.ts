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
}
export function typeSafeProvider(
  getKey: () => Promise<string | null | undefined>,
  fetchImpl: typeof fetch,
): JudgmentProvider {
  return {
    id: "typesafe-user-key",
    async ask(state, questions, { signal, onOutbound }) {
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
      try {
        const response = await fetchImpl("https://api.typesafe.ai/v1/systemone", {
          method: "POST",
          redirect: "error",
          headers,
          signal,
          body: JSON.stringify({
            model: images ? "jev-1.14.0" : "jev-latest",
            state: state.content,
            questions,
            ...(images ? { assets: state.assets } : {}),
          }),
        });
        if (!response.ok) {
          await response.body?.cancel();
          return {
            outcome:
              response.status === 401 || response.status === 403
                ? "authentication"
                : response.status === 429
                  ? "rate_limit"
                  : "provider_error",
          };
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

import { useRuntime } from "../../../runtime/context.tsx";
import { readPhones, revokePhones } from "./calls.ts";
import { type ChatScope, scopeKey } from "./scope.ts";
import { useRemoteValue } from "./use-remote-value.ts";

/**
 * Phones this conversation lets Bots operate without asking. An older computer cannot answer;
 * it has no such consent either, so a failed read simply shows nothing.
 */
export function usePhoneConsent(scope: ChatScope | undefined) {
  const runtime = useRuntime();
  const state = useRemoteValue(
    scope ? `phones:${scopeKey(scope)}` : undefined,
    (signal) => readPhones(runtime, scope as ChatScope, signal),
    ["conversations.phones.changed"],
  );
  return {
    ...state,
    allowed: !!state.value?.phones.length,
    takeBack: () =>
      state.write.run(async (signal) => {
        if (!scope) return;
        const next = await revokePhones(runtime, scope, signal);
        signal.throwIfAborted();
        state.setValue(next);
        return true;
      }),
  };
}

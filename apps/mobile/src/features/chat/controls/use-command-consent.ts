import { useRuntime } from "../../../runtime/context.tsx";
import { readCommandConsent, revokeCommandConsent } from "./calls.ts";
import { type ChatScope, scopeKey } from "./scope.ts";
import { useRemoteValue } from "./use-remote-value.ts";

/**
 * Commands this conversation lets Bots run outside the sandbox without asking. An older computer
 * cannot answer; it has no such consent either, so a failed read simply shows nothing.
 */
export function useCommandConsent(scope: ChatScope | undefined) {
  const runtime = useRuntime();
  const state = useRemoteValue(
    scope ? `commands:${scopeKey(scope)}` : undefined,
    (signal) => readCommandConsent(runtime, scope as ChatScope, signal),
    ["conversations.commands.changed"],
  );
  return {
    ...state,
    allowed: !!state.value?.commands.length,
    takeBack: () =>
      state.write.run(async (signal) => {
        if (!scope) return;
        const next = await revokeCommandConsent(runtime, scope, signal);
        signal.throwIfAborted();
        state.setValue(next);
        return true;
      }),
  };
}

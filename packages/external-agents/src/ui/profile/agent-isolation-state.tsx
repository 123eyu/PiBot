import type { AgentBotSummary } from "@pibot/external-agents-contract";
import { useRpc, useRpcEvent } from "@pibot/renderer-kit";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

const IsolationContext = createContext<{ strict: boolean; bots: readonly AgentBotSummary[] }>({
  strict: false,
  bots: [],
});

/** One snapshot for chat headers, avatars and member lists in this window. */
export function AgentIsolationProvider({
  strict,
  children,
}: {
  strict: boolean;
  children: ReactNode;
}) {
  const { peer } = useRpc();
  const [bots, setBots] = useState<AgentBotSummary[]>([]);
  const [revision, setRevision] = useState(0);
  useRpcEvent("bots.changed", () => setRevision((value) => value + 1));
  useRpcEvent("chat.done", ({ botId }) => {
    if (bots.some((bot) => bot.botId === botId && bot.runningUnisolated))
      setRevision((value) => value + 1);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: Bot changes invalidate the snapshot.
  useEffect(() => {
    if (!peer) return;
    const controller = new AbortController();
    void peer
      .call("externalAgents.list", {}, { signal: controller.signal })
      .then(({ bots }) => {
        if (!controller.signal.aborted) setBots(bots);
      })
      .catch(() => {
        // Keep the last observed labels during a reconnect.
      });
    return () => controller.abort();
  }, [peer, revision]);
  return <IsolationContext.Provider value={{ strict, bots }}>{children}</IsolationContext.Provider>;
}

export function useStrictSandbox() {
  return useContext(IsolationContext).strict;
}

export function useAgentUnisolated(botId: string) {
  const { strict, bots } = useContext(IsolationContext);
  const bot = bots.find((bot) => bot.botId === botId);
  return !!(bot?.runningUnisolated || (!strict && bot?.confirmedUnisolated));
}

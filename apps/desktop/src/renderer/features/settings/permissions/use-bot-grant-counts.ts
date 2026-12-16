import { useRpc, useRpcEvent } from "@pibot/renderer-kit";
import { useCallback, useEffect, useRef, useState } from "react";

export interface BotGrantCount {
  botId: string;
  name: string;
  count: number;
}

const PAGE = 100;

/**
 * How many answers are remembered in each Bot's own profile, so the global page does not read
 * "None yet" while a Bot has some. One page of each list: this is a pointer, not a ledger.
 */
export function useBotGrantCounts() {
  const { peer } = useRpc();
  const [data, setData] = useState<{ bots: BotGrantCount[]; more: boolean }>();
  const request = useRef<AbortController | undefined>(undefined);
  const load = useCallback(() => {
    request.current?.abort();
    if (!peer) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    void Promise.all([
      peer.call("grants.list", { limit: PAGE }, { signal }),
      peer.call("bots.list", undefined, { signal }),
    ]).then(
      ([grants, bots]) => {
        if (signal.aborted) return;
        const counts = new Map<string, number>();
        for (const grant of grants)
          if (!grant.groupId) counts.set(grant.botId, (counts.get(grant.botId) ?? 0) + 1);
        setData({
          bots: bots.flatMap((bot) => {
            const count = counts.get(bot.id);
            return count ? [{ botId: bot.id, name: bot.name, count }] : [];
          }),
          more: grants.length >= PAGE,
        });
      },
      () => {
        // Only a pointer to each Bot's own page, which reports its own errors.
      },
    );
  }, [peer]);
  useEffect(() => {
    load();
    return () => request.current?.abort();
  }, [load]);
  useRpcEvent("permissions.changed", load);
  useRpcEvent("approval.resolved", load);
  return data;
}

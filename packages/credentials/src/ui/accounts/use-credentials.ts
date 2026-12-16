import type { Credential, CredentialStatus, MethodResults } from "@pibot/credentials-contract/full";
import { RpcError } from "@pibot/credentials-contract/full";
import { isKeychainError, useRpc, useRpcEvent } from "@pibot/renderer-kit";
import { useCallback, useEffect, useRef, useState } from "react";

type Bot = MethodResults["bots.list"][number];
const PAGE = 100;

/** Chat Bots that can own a browser (image Bots never browse); refreshed on bots.changed. */
export function useBrowserBots() {
  const { peer } = useRpc();
  const [bots, setBots] = useState<Bot[]>([]);
  const load = useCallback(async () => {
    if (!peer) return;
    const list = await peer.call("bots.list", { limit: 200 });
    setBots(list.filter((bot) => !bot.archivedAt && bot.category !== "image"));
  }, [peer]);
  useEffect(() => {
    void load().catch(() => setBots([]));
  }, [load]);
  useRpcEvent("bots.changed", () => void load().catch(() => {}));
  return bots;
}

export function useCredentialStatus(enabled = true) {
  const { peer } = useRpc();
  const [status, setStatus] = useState<CredentialStatus>();
  const [loading, setLoading] = useState(false);
  const version = useRef(0);
  const reload = useCallback(async () => {
    if (!peer) return;
    const mine = ++version.current;
    setLoading(true);
    try {
      const next = await peer.call("credentials.status", undefined);
      if (mine === version.current) setStatus(next);
    } catch {
      if (mine === version.current) setStatus({ storage: false, reveal: false });
    } finally {
      if (mine === version.current) setLoading(false);
    }
  }, [peer]);
  useEffect(() => {
    if (!enabled) return;
    void reload();
    return () => {
      version.current++;
    };
  }, [enabled, reload]);
  return { status, loading, reload };
}

/**
 * Saved accounts, paged by `after` (site, display name order). A change event reloads the pages
 * already shown; at most one load runs at a time and a newer one supersedes an older result.
 */
export function useCredentialList(botId?: string) {
  const { peer } = useRpc();
  const [items, setItems] = useState<Credential[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<false | "failed" | "keychain">(false);
  const version = useRef(0);
  const shown = useRef(PAGE);
  const load = useCallback(
    async (more = false) => {
      if (!peer) return;
      const mine = ++version.current;
      setLoading(true);
      setError(false);
      try {
        const after = more ? items.at(-1)?.id : undefined;
        const limit = more ? PAGE : Math.min(Math.max(shown.current, PAGE), 200);
        const page = await peer.call("credentials.list", {
          limit,
          ...(botId ? { botId } : {}),
          ...(after ? { after } : {}),
        });
        if (mine !== version.current) return;
        const next = more ? [...items, ...page] : page;
        shown.current = next.length;
        setItems(next);
        setHasMore(page.length === limit);
      } catch (failure) {
        if (mine === version.current) setError(isKeychainError(failure) ? "keychain" : "failed");
      } finally {
        if (mine === version.current) setLoading(false);
      }
    },
    [peer, botId, items],
  );
  const loadRef = useRef(load);
  loadRef.current = load;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reload only when the peer or Bot changes.
  useEffect(() => {
    void loadRef.current();
  }, [peer, botId]);
  useRpcEvent("credentials.changed", () => void loadRef.current());
  return { items, hasMore, loading, error, load };
}

export function errorKey(error: unknown) {
  if (isKeychainError(error)) return "credentials.error.storage";
  if (error instanceof RpcError) {
    if (error.message === "credential_totp_invalid") return "credentials.error.totp";
    if (error.message === "credential_site_invalid") return "credentials.error.site";
    if (error.message === "credential_secret_required") return "credentials.error.secret";
  }
  return "credentials.error.generic";
}

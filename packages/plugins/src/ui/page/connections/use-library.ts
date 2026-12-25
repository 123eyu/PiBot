import type { ConnectorCatalogState } from "@pibot/plugins-contract/full";
import { useRpc } from "@pibot/renderer-kit";
import { useCallback, useEffect, useState } from "react";

export interface Library {
  state: ConnectorCatalogState | undefined;
  checking: boolean;
  /** False once known that this build has no key it may trust, so nothing can be listed. */
  usable: boolean | undefined;
  check(): Promise<void>;
  refresh(): Promise<void>;
}

/**
 * The signed library as this computer last verified it. Reading it stays off the network, so the
 * Apps tab can show updates and withdrawn versions on its own rows; only `check` downloads.
 */
export function useLibrary(snapshot: number): Library {
  const { peer } = useRpc();
  const [state, setState] = useState<ConnectorCatalogState>();
  const [checking, setChecking] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed snapshot still re-reads the install states, even though the call sends nothing.
  useEffect(() => {
    if (!peer) return;
    const abort = new AbortController();
    void peer
      .call("connectorCatalog.get", undefined, { signal: abort.signal })
      .then(setState)
      // Without it the page simply shows no library marks; opening the library reports the reason.
      .catch(() => undefined);
    return () => abort.abort();
  }, [peer, snapshot]);
  const refresh = useCallback(async () => {
    if (!peer) return;
    const value = await peer.call("connectorCatalog.get", undefined).catch(() => undefined);
    if (value) setState(value);
  }, [peer]);
  const check = useCallback(async () => {
    if (!peer) return;
    setChecking(true);
    try {
      setState(await peer.call("connectorCatalog.check", undefined, { timeoutMs: 75_000 }));
    } catch {
      // The state read here still shows the last verified library and why the check failed.
      await refresh();
    } finally {
      setChecking(false);
    }
  }, [peer, refresh]);
  return {
    state,
    checking,
    usable: state ? state.status !== "untrusted" : undefined,
    check,
    refresh,
  };
}

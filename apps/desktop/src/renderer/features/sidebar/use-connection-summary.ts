import { pickLocalized } from "@pibot/i18n";
import type { MethodResults } from "@pibot/protocol";
import { type Peer, useSettings } from "@pibot/renderer-kit";
import { useEffect, useState } from "react";

type Connections = MethodResults["connectors.list"];
type Withdrawn = MethodResults["connectorCatalog.get"]["entries"][number];

export function useConnectionSummary(peer: Peer | null | undefined) {
  const { t, language } = useSettings();
  const [snapshot, setSnapshot] = useState<{
    peer: Peer;
    connections: Connections;
    withdrawn?: Withdrawn;
  }>();
  useEffect(() => {
    if (!peer) return;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      void Promise.all([
        peer.call("connectors.list", { limit: 100 }, { signal, timeoutMs: 10_000 }),
        // Read from this computer only; without it the rest of the summary still stands.
        peer
          .call("connectorCatalog.get", undefined, { signal, timeoutMs: 10_000 })
          .then((library) => library.entries.find((entry) => entry.state === "revoked"))
          .catch(() => undefined),
      ]).then(
        ([connections, withdrawn]) => {
          if (!signal.aborted) setSnapshot({ peer, connections, withdrawn });
        },
        () => {
          // The sidebar can still open Connections when the advisory summary is unavailable.
          if (!signal.aborted) setSnapshot(undefined);
        },
      );
    };
    const changed = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(refresh, 150);
    };
    const dispose = [peer.on("connectors.changed", changed), peer.on("plugins.changed", changed)];
    refresh();
    return () => {
      if (timer) clearTimeout(timer);
      request?.abort();
      for (const off of dispose) off();
    };
  }, [peer]);
  if (!snapshot || snapshot.peer !== peer) return undefined;
  // A withdrawn app is off, so nothing below would mention it.
  if (snapshot.withdrawn)
    return {
      text: t("workspace.connectionWithdrawn", {
        name: pickLocalized(snapshot.withdrawn.name, language),
      }),
      flagged: true,
    };
  const active = snapshot.connections.items.filter((connector) => connector.enabled);
  const needsSignIn = active.find(
    (connector) =>
      connector.signInStatus === "reauth_required" || connector.status === "needs_auth",
  );
  const failed = active.find((connector) => connector.status === "error");
  if (needsSignIn)
    return { text: t("workspace.connectionSignIn", { name: needsSignIn.name }), flagged: true };
  if (failed)
    return { text: t("workspace.connectionNeedsAttention", { name: failed.name }), flagged: true };
  if (!active.length || snapshot.connections.nextCursor) return undefined;
  return { text: t("workspace.connectionCount", { count: active.length }), flagged: false };
}

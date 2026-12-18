// Single-line action bar when the user's browser extension cannot do one step: too old, or
// disabled by the browser until the user accepts its new permission.
import type { ChatNotice } from "@pibot/protocol";
import { useRpc, useT } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { useEffect, useState } from "react";
import { browserExtensionStores } from "../../../app/browser-extension-store.ts";
import styles from "../chat.module.css";

export function BrowserExtensionUpdateLine({
  notice,
}: {
  notice: Extract<ChatNotice, { kind: "browser_extension" }>;
}) {
  const t = useT();
  const { peer } = useRpc();
  const [store, setStore] = useState<string>();
  useEffect(() => {
    if (!peer) return;
    const lifetime = new AbortController();
    void peer
      .call("browserExtension.status", {}, { signal: lifetime.signal, timeoutMs: 5000 })
      .then((status) => {
        const id = status.defaultBrowser?.id;
        if (!lifetime.signal.aborted) setStore(id ? browserExtensionStores[id] : undefined);
      })
      .catch(() => {
        // Without a status the line still explains the step; only the link is missing.
      });
    return () => lifetime.abort();
  }, [peer]);
  const approval = notice.reason === "needs_approval";
  return (
    <div className={styles.extensionActionBar} role="note" data-notice-id={notice.id}>
      <Icon name="info" size={15} className={styles.extensionActionIcon} />
      <span className={styles.extensionActionText}>
        {t(approval ? "browserExtension.update.needsApproval" : "browserExtension.update.required")}
      </span>
      {store && (
        <Button
          variant="secondary"
          className={styles.extensionActionBtn}
          // The store page offers the update, or names the extension to re-enable; the
          // browser's own extensions page cannot be opened from outside the browser.
          onClick={() => window.open(store, "_blank", "noopener,noreferrer")}
        >
          {t(approval ? "browserExtension.update.openPage" : "browserExtension.update.how")}
        </Button>
      )}
    </div>
  );
}

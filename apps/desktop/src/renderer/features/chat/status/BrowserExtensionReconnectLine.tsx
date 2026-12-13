// Single-line action bar when the extension in the user's browser stopped answering: one click
// drops the stuck connection, wakes the browser if needed, and retries the failed step.
import type { ChatNotice } from "@pibot/protocol";
import { useRpc, useT } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import styles from "../chat.module.css";

type State = "idle" | "connecting" | "connected" | "failed";

export function BrowserExtensionReconnectLine({
  notice,
  onRetry,
}: {
  notice: Extract<ChatNotice, { kind: "browser_extension" }>;
  onRetry?: () => void;
}) {
  const t = useT();
  const { peer } = useRpc();
  const [state, setState] = useState<State>("idle");
  const [browserName, setBrowserName] = useState<string>();
  const lifetime = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    if (!peer) return;
    const controller = new AbortController();
    void peer
      .call("browserExtension.status", {}, { signal: controller.signal, timeoutMs: 5000 })
      .then((status) => {
        if (!controller.signal.aborted && status.defaultBrowser?.name) {
          setBrowserName(status.defaultBrowser.name);
        }
      })
      .catch(() => {
        // Generic copy still reads accurately without the browser name.
      });
    return () => controller.abort();
  }, [peer]);
  useEffect(() => () => lifetime.current?.abort(), []);
  const reconnect = () => {
    if (!peer || state === "connecting") return;
    lifetime.current?.abort();
    const controller = new AbortController();
    lifetime.current = controller;
    setState("connecting");
    // Dropping and waiting for the extension takes up to 8 s, starting the browser up to 15 s more.
    void peer
      .call("browserExtension.reconnect", {}, { signal: controller.signal, timeoutMs: 30_000 })
      .then(
        ({ connected }) => {
          if (controller.signal.aborted) return;
          setState(connected ? "connected" : "failed");
          if (connected) onRetry?.();
        },
        () => {
          // The line itself says it did not work; the person can press again.
          if (!controller.signal.aborted) setState("failed");
        },
      );
  };
  const status =
    state === "connecting"
      ? t("browserExtension.notResponding.connecting")
      : state === "connected"
        ? t(
            onRetry
              ? "browserExtension.notResponding.connected"
              : "browserExtension.notResponding.connectedManual",
          )
        : state === "failed"
          ? t("browserExtension.notResponding.failed")
          : undefined;
  return (
    <div className={styles.extensionActionBar} role="note" data-notice-id={notice.id}>
      <Icon name="info" size={15} className={styles.extensionActionIcon} />
      <span className={styles.extensionActionText}>
        {browserName
          ? t("browserExtension.notResponding.lineNamed", { browser: browserName })
          : t("browserExtension.notResponding.line")}
        {status && (
          <span className={styles.extensionActionStatus} aria-live="polite">
            {" "}
            {status}
          </span>
        )}
      </span>
      {state !== "connected" && (
        <Button
          variant="secondary"
          className={styles.extensionActionBtn}
          loading={state === "connecting"}
          disabled={!peer}
          onClick={reconnect}
        >
          {t("browserExtension.notResponding.reconnect")}
        </Button>
      )}
    </div>
  );
}

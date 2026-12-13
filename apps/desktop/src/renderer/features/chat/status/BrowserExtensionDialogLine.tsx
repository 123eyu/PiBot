// Single-line action bar when a dialog in the user's browser (a file picker, print or permission
// prompt) holds the Bot's tabs: one click brings that window forward and retries once resolved.
import type { ChatNotice } from "@pibot/protocol";
import { useRpc, useT } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import styles from "../chat.module.css";

type State = "idle" | "showing" | "shown" | "failed";

export function BrowserExtensionDialogLine({
  notice,
  onRetry,
}: {
  notice: Extract<ChatNotice, { kind: "browser_extension" }>;
  onRetry?: () => void;
}) {
  const t = useT();
  const { peer } = useRpc();
  const [state, setState] = useState<State>("idle");
  const lifetime = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => lifetime.current?.abort(), []);
  const show = () => {
    if (!peer || state === "showing") return;
    lifetime.current?.abort();
    const controller = new AbortController();
    lifetime.current = controller;
    setState("showing");
    void peer
      .call(
        "browserExtension.reveal",
        { botId: notice.botId },
        { signal: controller.signal, timeoutMs: 10_000 },
      )
      .then(
        ({ shown }) => {
          if (controller.signal.aborted) return;
          setState(shown ? "shown" : "failed");
          if (shown) onRetry?.();
        },
        () => {
          // The line itself says it did not work; the person can press again.
          if (!controller.signal.aborted) setState("failed");
        },
      );
  };
  const status =
    state === "shown"
      ? t("browserExtension.dialogOpen.shown")
      : state === "failed"
        ? t("browserExtension.dialogOpen.failed")
        : undefined;
  return (
    <div className={styles.extensionActionBar} role="note" data-notice-id={notice.id}>
      <Icon name="info" size={15} className={styles.extensionActionIcon} />
      <span className={styles.extensionActionText}>
        {t("browserExtension.dialogOpen.line")}
        {status && (
          <span className={styles.extensionActionStatus} aria-live="polite">
            {" "}
            {status}
          </span>
        )}
      </span>
      <Button
        variant="secondary"
        className={styles.extensionActionBtn}
        loading={state === "showing"}
        disabled={!peer}
        onClick={show}
      >
        {t("browserExtension.dialogOpen.show")}
      </Button>
    </div>
  );
}

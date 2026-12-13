// The grey line when a dialog in the user's browser (a file picker, a print or permission prompt)
// holds the Bot's tabs: only the person can close it, so one click brings that window forward.
import type { ChatNotice } from "@pibot/protocol";
import { useRpc, useT } from "@pibot/renderer-kit";
import { useEffect, useRef, useState } from "react";
import styles from "../chat.module.css";

type State = "idle" | "showing" | "shown" | "failed";

export function BrowserExtensionDialogLine({
  notice,
}: {
  notice: Extract<ChatNotice, { kind: "browser_extension" }>;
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
          if (!controller.signal.aborted) setState(shown ? "shown" : "failed");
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
    <p className={styles.systemLine} role="note" data-notice-id={notice.id}>
      {t("browserExtension.dialogOpen.line")}{" "}
      {state !== "showing" && (
        <button type="button" className={styles.sandboxLink} onClick={show}>
          {t("browserExtension.dialogOpen.show")}
        </button>
      )}
      {status && <span aria-live="polite"> {status}</span>}
    </p>
  );
}

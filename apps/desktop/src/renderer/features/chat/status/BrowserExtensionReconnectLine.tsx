// The grey line when the extension in the user's browser stopped answering and reconnecting by
// itself did not work: one click drops the stuck connection and, if needed, starts the browser.
import type { ChatNotice } from "@pibot/protocol";
import { useRpc, useT } from "@pibot/renderer-kit";
import { useEffect, useRef, useState } from "react";
import styles from "../chat.module.css";

type State = "idle" | "connecting" | "connected" | "failed";

export function BrowserExtensionReconnectLine({
  notice,
}: {
  notice: Extract<ChatNotice, { kind: "browser_extension" }>;
}) {
  const t = useT();
  const { peer } = useRpc();
  const [state, setState] = useState<State>("idle");
  const lifetime = useRef<AbortController | undefined>(undefined);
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
          if (!controller.signal.aborted) setState(connected ? "connected" : "failed");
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
        ? t("browserExtension.notResponding.connected")
        : state === "failed"
          ? t("browserExtension.notResponding.failed")
          : undefined;
  return (
    <p className={styles.systemLine} role="note" data-notice-id={notice.id}>
      {t("browserExtension.notResponding.line")}{" "}
      {state !== "connected" && state !== "connecting" && (
        <button type="button" className={styles.sandboxLink} onClick={reconnect}>
          {t("browserExtension.notResponding.reconnect")}
        </button>
      )}
      {status && <span aria-live="polite"> {status}</span>}
    </p>
  );
}

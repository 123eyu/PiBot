import { useComputerStates } from "@pibot/computer-use/ui";
import { useRpc, useSettings } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { useCallback, useEffect, useState } from "react";
import { openWebsite, REPOSITORY_URL } from "../app-menu/AppPanels.tsx";
import styles from "./global-state.module.css";
import { claimStarPrompt, countSuccess, finishStarPrompt, starState } from "./star-prompt.ts";

export function StarPrompt() {
  const { peer, state } = useRpc();
  const { settings } = useSettings();
  const [phase, setPhase] = useState(() => {
    const saved = starState();
    return Array.isArray(saved) ? "counting" : saved === "pending" ? "pending" : "finished";
  });
  const finish = useCallback(() => setPhase("finished"), []);
  useEffect(() => {
    if (!peer || phase !== "counting") return;
    const lifetime = new AbortController();
    const off = peer.on("chat.done", ({ runId, groupId, stopReason }) => {
      // The done event also fires when interrupted. Only count a final successful receipt.
      if (groupId || stopReason !== "stop") return;
      void peer.call("runs.receipt", { runId }, { signal: lifetime.signal, timeoutMs: 5000 }).then(
        (receipt) => {
          if (!lifetime.signal.aborted && receipt.runId === runId && countSuccess(receipt))
            setPhase("pending");
        },
        () => {
          /* A missing receipt is not evidence of success. */
        },
      );
    });
    return () => {
      lifetime.abort();
      off();
    };
  }, [peer, phase]);

  if (phase !== "pending" || !peer || state !== "ready" || !settings || settings.voiceConversation)
    return null;
  return <IdlePrompt onDone={finish} />;
}

function IdlePrompt({ onDone }: { onDone(): void }) {
  const { peer } = useRpc();
  const { t } = useSettings();
  const usingComputer = useComputerStates().size > 0;
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!peer) return;
    if (starState() !== "pending") {
      onDone();
      return;
    }
    if (usingComputer) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let check: AbortController | undefined;
    const foreground = () =>
      document.visibilityState === "visible" &&
      document.hasFocus() &&
      !document.querySelector('[aria-modal="true"],dialog[open]');
    let shown = false;
    const reschedule = () => {
      clearTimeout(timer);
      check?.abort();
      if (shown) return onDone();
      if (!foreground()) return;
      timer = setTimeout(async () => {
        check = new AbortController();
        const options = { signal: check.signal, timeoutMs: 5000 };
        try {
          const [now, approvals, computers] = await Promise.all([
            peer.call("inbox.now", { limit: 1 }, options),
            peer.call("approvals.pending", { limit: 1 }, options),
            peer.call("computer.status", undefined, options),
          ]);
          if (
            options.signal.aborted ||
            now.running.length ||
            now.more.running ||
            approvals.length ||
            computers.some((computer) => computer.state !== "idle") ||
            !foreground()
          )
            return;
          if (!claimStarPrompt()) return onDone();
          shown = true;
          setVisible(true);
          timer = setTimeout(onDone, 18_000);
        } catch {
          // Stay quiet on an unknown snapshot. Retry on the next idle transition.
        }
      }, 3000);
    };
    const deferWhileTyping = () => {
      if (!shown) reschedule();
    };
    const off = [
      peer.on("approval.requested", reschedule),
      peer.on("approval.resolved", reschedule),
      peer.on("runtime.activeRuns", reschedule),
    ];
    document.addEventListener("keydown", deferWhileTyping);
    window.addEventListener("focus", reschedule);
    window.addEventListener("blur", reschedule);
    document.addEventListener("visibilitychange", reschedule);
    reschedule();
    return () => {
      clearTimeout(timer);
      check?.abort();
      for (const unsubscribe of off) unsubscribe();
      document.removeEventListener("keydown", deferWhileTyping);
      window.removeEventListener("focus", reschedule);
      window.removeEventListener("blur", reschedule);
      document.removeEventListener("visibilitychange", reschedule);
    };
  }, [peer, usingComputer, onDone]);

  if (!visible || usingComputer) return null;
  const close = (open: boolean) => {
    finishStarPrompt(open ? "opened" : "dismissed");
    onDone();
    if (open)
      void openWebsite(peer, REPOSITORY_URL).catch(() => {
        // The permanent About link remains available if the browser could not open.
      });
  };
  return (
    <div className={styles.starPrompt}>
      <span role="status">{t("appMenu.starPrompt")}</span>
      <Button variant="secondary" onClick={() => close(true)}>
        {t("appMenu.starOpen")}
      </Button>
      <Button variant="ghost" onClick={() => close(false)}>
        {t("appMenu.starDismiss")}
      </Button>
    </div>
  );
}

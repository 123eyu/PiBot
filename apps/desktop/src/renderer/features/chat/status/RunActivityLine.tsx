import { type LiveRunActivity, runActivityText } from "@pibot/client-core";
import { useT } from "@pibot/renderer-kit";
import { useEffect, useState } from "react";
import styles from "../chat.module.css";

export function RunActivityLine({
  activity,
  inline = false,
}: {
  activity: LiveRunActivity;
  /** Embed inside the typing pill before text arrives so two status pills never stack. */
  inline?: boolean;
}) {
  const t = useT();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    // Not a live region: the seconds tick every second and would be announced every second.
    <span className={inline ? undefined : styles.runActivity} aria-live="off">
      {runActivityText(activity, now, t, {
        waiting: (seconds) => t("chat.activity.waiting", { seconds }),
        preparing: (tool, characters, seconds) =>
          t("chat.activity.preparing", { tool, characters, seconds }),
        executing: (tool, seconds) => t("chat.activity.executing", { tool, seconds }),
        generatingImage: (seconds) => t("chat.activity.generatingImage", { seconds }),
      })}
    </span>
  );
}

/** Between two phases of a step the model says nothing for a moment. */
const LINGER_MS = 800;

/** The status line under a reply being written; a short gap between phases does not blink it. */
export function LiveActivityLine({ activity }: { activity: LiveRunActivity | undefined }) {
  const [last, setLast] = useState(activity);
  useEffect(() => {
    if (activity) {
      setLast(activity);
      return;
    }
    const timer = setTimeout(() => setLast(undefined), LINGER_MS);
    return () => clearTimeout(timer);
  }, [activity]);
  const shown = activity ?? last;
  return shown ? <RunActivityLine activity={shown} /> : null;
}

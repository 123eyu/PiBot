import type { LiveRunActivity } from "@pibot/client-core";
import { useRpc } from "@pibot/renderer-kit";
import { useEffect, useState } from "react";
import { RunActivityLine } from "../chat/status/RunActivityLine.tsx";
import styles from "./execution.module.css";

export function TaskLiveActivity({
  runIds,
  initial,
}: {
  runIds: readonly string[];
  initial?: LiveRunActivity;
}) {
  const { peer } = useRpc();
  const key = JSON.stringify(runIds);
  const [recent, setRecent] = useState<{ key: string; activity?: LiveRunActivity }>();
  useEffect(() => {
    const ids = new Set<string>(JSON.parse(key));
    if (!peer || !ids.size) return;
    let latest: LiveRunActivity | undefined;
    let visible: LiveRunActivity | undefined;
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publish = () => {
      timer = undefined;
      visible = latest;
      last = Date.now();
      setRecent({ key, activity: visible });
    };
    const off = peer.on("chat.activity", (event) => {
      if (!ids.has(event.runId)) return;
      if (event.phase === "clear") {
        if (latest?.runId === event.runId) latest = undefined;
        if (visible?.runId !== event.runId) return;
      } else {
        const prior = latest ?? visible;
        latest = {
          ...event,
          startedAt:
            prior?.runId === event.runId &&
            prior.phase === event.phase &&
            (event.phase === "waiting_model" ||
              (prior.phase !== "waiting_model" && prior.tool === event.tool))
              ? prior.startedAt
              : Date.now(),
        };
      }
      if (!timer) timer = setTimeout(publish, Math.max(0, 1200 - (Date.now() - last)));
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [peer, key]);
  const activity = recent?.key === key ? recent.activity : initial;
  if (!activity || !runIds.includes(activity.runId)) return null;
  return (
    <div className={styles.liveAction}>
      <RunActivityLine activity={activity} />
    </div>
  );
}

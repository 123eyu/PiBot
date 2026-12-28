import type { PiDispatchTarget } from "@pibot/protocol";
import { useT } from "@pibot/renderer-kit";
import { useEffect, useEffectEvent } from "react";
import { safeToSay, speakable } from "./conversation-text.ts";
import { dispatchSummary, spokenFigures } from "./dispatch-speech.ts";

// One instance per conversation-mode session. Never replay history when the mic comes back.
export class DispatchReports {
  private since = Date.now();
  private message?: string;
  private stops = 0;
  private enabled = false;

  listen(enabled: boolean, stops: number) {
    if (this.enabled !== enabled || this.stops !== stops) this.reset();
    this.enabled = enabled;
    this.stops = stops;
  }
  private seen = new Set<string>();
  private pending = new Map<string, PiDispatchTarget>();

  reset() {
    this.since = Date.now();
    this.pending.clear();
  }

  read(item: PiDispatchTarget) {
    if (this.message && this.message !== item.messageId) return;
    this.message = item.messageId;
    this.seen.add(item.id);
    this.pending.delete(item.id);
  }

  observe(message: string, tasks: PiDispatchTarget[]) {
    if (this.message !== message) {
      this.message = message;
      this.seen.clear();
    }
    this.pending.clear();
    for (const item of tasks) {
      if (item.messageId !== message || this.seen.has(item.id)) continue;
      if (
        Date.parse(item.createdAt) < this.since ||
        !item.finishedAt ||
        Date.parse(item.finishedAt) < this.since ||
        !item.runId ||
        item.status !== "done"
      )
        continue;
      if (safeToSay(item.targetName) && dispatchSummary(item)) this.pending.set(item.id, item);
    }
  }

  take(message: string) {
    if (message !== this.message) return [];
    const batch = [...this.pending.values()];
    for (const item of batch) this.read(item);
    return batch;
  }
}

export function useDispatchReports(
  reports: DispatchReports,
  snapshot: PiDispatchTarget[] | undefined,
  message: string | undefined,
  enabled: boolean,
  busy: boolean,
  stops: number,
  speak: (line: string, keep: boolean, run: undefined, reply: string) => Promise<void>,
) {
  const t = useT();
  const announce = useEffectEvent((id: string) => {
    for (const item of reports.take(id)) {
      const text = t("voice.conversation.receipt", {
        bot: speakable(item.targetName, 30),
        summary: spokenFigures(dispatchSummary(item)),
      });
      void speak(text, false, undefined, `dispatch:${id}`);
    }
  });

  useEffect(() => {
    reports.listen(enabled, stops);
  }, [reports, enabled, stops]);
  useEffect(() => {
    if (!enabled || !message || !snapshot) return;
    reports.observe(message, snapshot);
    if (busy) return;
    const timer = setTimeout(() => announce(message), 600);
    return () => clearTimeout(timer);
  }, [reports, enabled, message, snapshot, busy]);
}

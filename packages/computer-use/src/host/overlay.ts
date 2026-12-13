import { setTimeout as delay } from "node:timers/promises";
import type { ComputerGuardEntry } from "@pibot/computer-use-contract/full";
import type {
  AgentOverlayWindow,
  GuardRenderState,
  OverlayRenderState,
  OverlayTarget,
} from "./types.ts";

type Labels = OverlayRenderState["labels"];

// Let the compositor drop the concealed overlay before the capture reads pixels (as the island).
const SCREENSHOT_SETTLE_MS = 40;

/**
 * The on-window half of the run protections: while a foreground run works in a window the
 * person can see, its controls sit on that window (glow, cursor, corner pill) instead of in the
 * island. Background runs, and platforms whose host cannot lay a window over another app
 * (`createOverlay` returns undefined), stay in the island exactly as before.
 */
export function createOverlayPresenter(options: {
  createOverlay?(input: { onAction(raw: unknown): void }): AgentOverlayWindow | undefined;
  onAction(raw: unknown): void;
}) {
  const targets = new Map<string, OverlayTarget & { seq: number }>();
  const overlays = new Map<string, AgentOverlayWindow>();
  let seq = 0;
  let concealed = 0;

  const drop = (botId: string) => {
    overlays.get(botId)?.destroy();
    overlays.delete(botId);
  };

  return {
    /** Records where a run acts; the caller re-presents when that run has a row. */
    acted(runId: string, target: OverlayTarget) {
      seq += 1;
      targets.set(runId, { ...target, seq });
    },
    /**
     * Lays the eligible rows over their windows and returns the Bots shown there, which the
     * island then leaves out so no control appears twice.
     */
    present(
      entries: ComputerGuardEntry[],
      rows: GuardRenderState["rows"],
      labels: Labels,
      theme: "light" | "dark" | undefined,
    ): Set<string> {
      const live = new Set(entries.map((entry) => entry.runId));
      for (const runId of [...targets.keys()]) if (!live.has(runId)) targets.delete(runId);
      const shown = new Set<string>();
      const byBot = new Map(rows.map((row) => [row.botId, row]));
      for (const entry of entries) {
        if (entry.mode === "background" || !options.createOverlay) continue;
        const target = targets.get(entry.runId);
        const row = byBot.get(entry.botId);
        if (!target || !row || target.window.width < 80 || target.window.height < 60) continue;
        let overlay = overlays.get(entry.botId);
        if (!overlay) {
          overlay = options.createOverlay({ onAction: options.onAction });
          if (!overlay) continue;
          overlays.set(entry.botId, overlay);
          if (concealed > 0) overlay.conceal();
        }
        const at = target.at;
        overlay.show(
          {
            ...(theme ? { theme } : {}),
            botId: entry.botId,
            botName: entry.botName,
            avatar: row.avatar,
            ...(row.color ? { color: row.color } : {}),
            mode: entry.mode,
            text: row.text,
            ...(at
              ? {
                  pointer: {
                    x: at.x - target.window.x,
                    y: at.y - target.window.y,
                    kind: target.kind,
                    seq: target.seq,
                  },
                }
              : {}),
            canResume: row.canResume,
            showEscHint: row.showEscHint,
            confirm: row.confirm,
            labels: { ...labels, label: labels.label.replace("{bot}", entry.botName) },
          },
          target.window,
        );
        shown.add(entry.botId);
      }
      for (const botId of [...overlays.keys()]) if (!shown.has(botId)) drop(botId);
      return shown;
    },
    /** Screenshots never contain the overlay: it steps out for the capture and comes back. */
    async withHidden<T>(fn: () => Promise<T>): Promise<T> {
      concealed += 1;
      if (concealed === 1 && overlays.size > 0) {
        for (const overlay of overlays.values()) overlay.conceal();
        await delay(SCREENSHOT_SETTLE_MS);
      }
      try {
        return await fn();
      } finally {
        concealed -= 1;
        if (concealed === 0) for (const overlay of overlays.values()) overlay.reveal();
      }
    },
    dispose() {
      for (const botId of [...overlays.keys()]) drop(botId);
      targets.clear();
    },
  };
}

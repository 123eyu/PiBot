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
 * How often a shown overlay re-reads whether its window is on screen. The overlay window lives on
 * one Space and cannot be stacked onto a window on another, so when the person changed Space after
 * a step (to watch the Bot, then back to their own app) the glow stayed lit over their app until
 * the run ended: the step's own snapshot said the window was on screen.
 */
const VISIBILITY_POLL_MS = 250;
/** Shortest glide so a short hop is still seen as motion rather than a jump. */
const GLIDE_MIN_MS = 90;
/**
 * Longest glide. An element is acted on through accessibility, without a pointer, and does not
 * wait: the cursor may arrive after it. The ring follows the arrival, never comes before the input.
 */
const GLIDE_MAX_MS = 480;
/** For a click at a point: its checks and the wait for the cursor take about this long. */
const GLIDE_BRISK_MS = 200;
/** Milliseconds per doubling on the logarithmic distance-to-duration glide curve. */
const GLIDE_SCALE_MS = 260;
/** Reference hop distance in points for the logarithmic glide curve. */
const GLIDE_DISTANCE = 400;
const glideMs = (distance: number, brisk: boolean) =>
  Math.round(
    Math.min(
      brisk ? GLIDE_BRISK_MS : GLIDE_MAX_MS,
      Math.max(GLIDE_MIN_MS, GLIDE_SCALE_MS * Math.log2(1 + distance / GLIDE_DISTANCE)),
    ),
  );

/**
 * The on-window half of a run's signs: the glow, the cursor and the Bot's avatar over the window
 * it works in. The controls are in the island for every run; platforms whose host cannot lay a
 * window over another app (`createOverlay` returns undefined) have only that.
 */
export function createOverlayPresenter(options: {
  createOverlay?(): AgentOverlayWindow | undefined;
  /** The person asked the system for less motion: the cursor jumps, and nothing waits for it. */
  reducedMotion?(): boolean;
}) {
  /** `ringSeq` changes only with a step at a point of its own: the ring marks that point. */
  const targets = new Map<
    string,
    OverlayTarget & { seq: number; ringSeq: number; arrivesAt: number; resting?: boolean }
  >();
  const overlays = new Map<string, AgentOverlayWindow>();
  let seq = 0;
  let concealed = 0;
  /** Per Bot: the live on-screen answer for the target it was started for (by `seq`). */
  const watches = new Map<
    string,
    { seq: number; hidden?: boolean; show(hidden: boolean): void; timer: NodeJS.Timeout }
  >();

  const unwatch = (botId: string) => {
    const watch = watches.get(botId);
    if (watch) clearInterval(watch.timer);
    watches.delete(botId);
  };
  const drop = (botId: string) => {
    unwatch(botId);
    overlays.get(botId)?.destroy();
    overlays.delete(botId);
  };
  /** Keeps `hidden` true to the screen between steps while the overlay is shown. */
  const watch = (
    botId: string,
    target: OverlayTarget & { seq: number },
    show: (hidden: boolean) => void,
  ) => {
    const current = watches.get(botId);
    if (current?.seq === target.seq) {
      current.show = show;
      return current.hidden;
    }
    unwatch(botId);
    const visible = target.visible;
    if (!visible) return undefined;
    let busy = false;
    const entry = {
      seq: target.seq,
      hidden: undefined as boolean | undefined,
      show,
      timer: setInterval(() => void tick(), VISIBILITY_POLL_MS),
    };
    entry.timer.unref?.();
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const hidden = !(await visible());
        if (watches.get(botId) !== entry) return;
        const was = entry.hidden ?? target.hidden === true;
        entry.hidden = hidden;
        if (hidden !== was) entry.show(hidden);
      } catch {
        // Unknown: keep the last answer; the next tick asks again.
      } finally {
        busy = false;
      }
    };
    watches.set(botId, entry);
    void tick();
    return undefined;
  };

  return {
    /** Records where a run acts; the caller re-presents when that run has a row. */
    acted(runId: string, target: OverlayTarget) {
      seq += 1;
      const last = targets.get(runId);
      // Keys sent to whatever has the focus come without a point: the cursor stays where it was
      // in this window, and no ring says that something was clicked there.
      // A place it only waited at gives way to a better one.
      const waits = !last?.at || last.resting || last.windowId !== target.windowId;
      const rest = !target.at && waits ? target.rest : undefined;
      const stays =
        !target.at && !rest && last?.at && last.windowId === target.windowId ? last : undefined;
      const { x = 0, y = 0 } = last?.window ?? {};
      const at = stays?.at
        ? { x: stays.at.x - x + target.window.x, y: stays.at.y - y + target.window.y }
        : (target.at ?? rest);
      const now = performance.now();
      const same = last?.windowId === target.windowId ? last : undefined;
      const from = same?.at;
      const distance = from && at ? Math.hypot(at.x - from.x, at.y - from.y) : 0;
      // The first point in a window is where the cursor appears; it glides from there on.
      const glides = distance > 0 && !options.reducedMotion?.();
      const ms = glides ? glideMs(distance, target.brisk === true) : 0;
      targets.set(runId, {
        ...target,
        ...(at ? { at } : {}),
        resting: rest !== undefined || stays?.resting === true,
        // An aim is followed by its step, which asks for the window's visibility itself.
        seq: target.aim && same ? same.seq : seq,
        ringSeq: target.at && !target.aim ? seq : (last?.ringSeq ?? 0),
        arrivesAt: distance > 0 ? now + ms : (last?.arrivesAt ?? 0),
      });
    },
    /** How long the cursor of this run still travels; 0 when nobody can see it. */
    travels(runId: string, botId: string) {
      const target = targets.get(runId);
      const overlay = overlays.get(botId);
      if (!target || !overlay || concealed > 0) return 0;
      if (watches.get(botId)?.hidden ?? target.hidden) return 0;
      return Math.max(0, Math.ceil(target.arrivesAt - performance.now()));
    },
    /**
     * Lays the eligible rows over their windows and returns the Bots shown there. The island
     * keeps their rows too: it has the only stop, the overlay takes no click.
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
      const byRun = new Map(rows.map((row) => [row.runId, row]));
      for (const entry of entries) {
        if (entry.mode === "done" || !options.createOverlay) continue;
        const target = targets.get(entry.runId);
        const row = byRun.get(entry.runId);
        if (!target || !row || target.window.width < 80 || target.window.height < 60) continue;
        let overlay = overlays.get(entry.botId);
        if (!overlay) {
          overlay = options.createOverlay();
          if (!overlay) continue;
          overlays.set(entry.botId, overlay);
          if (concealed > 0) overlay.conceal();
        }
        const at = target.at;
        const shownOverlay = overlay;
        const state: OverlayRenderState = {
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
                  seq: target.ringSeq,
                  glideMs: Math.max(0, Math.round(target.arrivesAt - performance.now())),
                },
              }
            : {}),
          canResume: false,
          showEscHint: false,
          confirm: null,
          labels: { ...labels, label: labels.label.replace("{bot}", entry.botName) },
        };
        const show = (hidden: boolean) =>
          shownOverlay.show(state, target.window, {
            ...(target.windowId ? { windowId: target.windowId } : {}),
            ...(hidden ? { hidden: true } : {}),
          });
        const live = watch(entry.botId, target, show);
        show(live ?? target.hidden === true);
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
      for (const botId of [...watches.keys()]) unwatch(botId);
      targets.clear();
    },
  };
}

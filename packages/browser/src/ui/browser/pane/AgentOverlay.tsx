import { useT } from "@pibot/renderer-kit";
import { StopConfirmation } from "@pibot/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import styles from "./bot-browser.module.css";

/** Within this distance of the pill the Bot is working there, so the pill fades and lets clicks through. */
const PILL_CLEARANCE_PX = 160;

export type AgentOverlayState = "working" | "waiting" | "paused";

export interface AgentOverlayProps {
  state: AgentOverlayState;
  botName: string;
  avatar: ReactNode;
  /** Plain words for what the Bot is doing now; shown only in the opened bar. */
  doing?: string;
  /** How many steps this run has taken so far. */
  step?: number;
  /** The Bot's last action point in the overlay's own pixels; `at` restarts the ring. */
  pointer?: { x: number; y: number; kind: "click" | "type" | "scroll"; at: number } | null;
  /** The approval or question waiting for the person, opened from the pill in place. */
  card?: ReactNode;
  busy?: boolean;
  onStop(): void;
  onTakeOver?(): void;
  onContinue?(): void;
  /** The overlay's size; a resize re-checks whether the pill is in the Bot's way. */
  size: { width: number; height: number } | null;
}

/** Distance from a point to a rectangle (0 inside it). */
function distanceTo(point: { x: number; y: number }, rect: DOMRect | undefined, origin: DOMRect) {
  if (!rect) return Number.POSITIVE_INFINITY;
  const left = rect.left - origin.left;
  const top = rect.top - origin.top;
  const dx = Math.max(left - point.x, 0, point.x - (left + rect.width));
  const dy = Math.max(top - point.y, 0, point.y - (top + rect.height));
  return Math.hypot(dx, dy);
}

/**
 * The Bot browser's "Bot at work" layer: the glow, the Bot's cursor and the corner pill. It is
 * drawn by the app above the page picture, never into the page, so page screenshots and the
 * frames the model reads never contain it. The pill opens on hover and stays open while the run
 * waits for the person or the person has taken over.
 */
export function AgentOverlay(props: AgentOverlayProps) {
  const t = useT();
  const [hover, setHover] = useState(false);
  const [faded, setFaded] = useState(false);
  const dock = useRef<HTMLDivElement>(null);
  const [ring, setRing] = useState<"a" | "b" | undefined>();
  const lastAt = useRef<number | undefined>(undefined);
  const { pointer, size, state } = props;

  // The pill stays in its corner: when the Bot works near it, it fades and lets
  // clicks through instead of moving, and comes back once the Bot works elsewhere.
  useEffect(() => {
    const node = dock.current;
    const origin = node?.parentElement?.getBoundingClientRect();
    if (!pointer || !node || !origin || !size || state !== "working") {
      setFaded(false);
      return;
    }
    setFaded(distanceTo(pointer, node.getBoundingClientRect(), origin) < PILL_CLEARANCE_PX);
  }, [pointer, state, size]);
  // A fresh click or typing point replays the ring; alternating names restarts the animation.
  useEffect(() => {
    if (!pointer || pointer.at === lastAt.current) return;
    lastAt.current = pointer.at;
    if (pointer.kind === "scroll") return;
    setRing((value) => (value === "a" ? "b" : "a"));
  }, [pointer]);

  const open = hover || state !== "working" || !!props.card;
  const step = props.step && props.step > 0 ? props.step : undefined;
  const name = props.botName;
  const stop = (icon: boolean) => (
    <StopConfirmation
      title={t("botBrowser.overlay.confirmStop")}
      consequence={t("botBrowser.overlay.stopConsequence")}
      stopLabel={t("botBrowser.overlay.stop")}
      keepLabel={t("botBrowser.overlay.keepGoing")}
      expiresAfter={2000}
      onStop={props.onStop}
      trigger={(confirm) => (
        <button
          type="button"
          className={icon ? "agent-stop-icon" : "agent-btn"}
          data-kind="stop"
          aria-label={t("botBrowser.overlay.stop")}
          title={t("botBrowser.overlay.stop")}
          disabled={props.busy}
          onClick={confirm}
        >
          {icon ? undefined : t("botBrowser.overlay.stop")}
        </button>
      )}
    />
  );
  return (
    <>
      {state !== "paused" && (
        <div className={`agent-glow ${styles.agentGlow}`} data-state={state} aria-hidden="true" />
      )}
      {pointer && state !== "paused" && (
        <div
          className="agent-cursor"
          style={{ transform: `translate(${pointer.x - 3}px, ${pointer.y - 2}px)` }}
          aria-hidden="true"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 2l7.5 19 2.6-7.9L21 10.5z" />
          </svg>
          <span className="agent-tag">{props.avatar}</span>
          <span className={`agent-ring ${styles.agentRing}`} data-on={ring} />
        </div>
      )}
      <div ref={dock} className="agent-dock" data-faded={(faded && !open) || undefined}>
        {props.card && <div className="agent-card">{props.card}</div>}
        <div
          className="agent-pill"
          data-state={state}
          data-open={open || undefined}
          role="toolbar"
          aria-label={t("botBrowser.overlay.label", { name })}
          onMouseEnter={() => setHover(true)}
          onMouseLeave={() => setHover(false)}
          onFocus={() => setHover(true)}
          onBlur={() => setHover(false)}
        >
          <span className="agent-face">{props.avatar}</span>
          <span className="agent-dot" aria-hidden="true" />
          {!open ? (
            step && <span className="agent-step">{step}</span>
          ) : state === "paused" ? (
            <>
              <span className="agent-text">
                <b>{t("botBrowser.overlay.youDrive")}</b> <span className="agent-sep">·</span>{" "}
                {step
                  ? t("botBrowser.overlay.pausedAt", { name, step })
                  : t("botBrowser.overlay.paused", { name })}
              </span>

              {props.onContinue && (
                <button
                  type="button"
                  className="agent-btn"
                  data-kind="primary"
                  disabled={props.busy}
                  onClick={props.onContinue}
                >
                  {t("botBrowser.overlay.continue", { name })}
                </button>
              )}
            </>
          ) : (
            <>
              <span className="agent-text">
                <b>{name}</b> <span className="agent-sep">·</span>{" "}
                {state === "waiting"
                  ? t("botBrowser.overlay.waiting")
                  : (props.doing ?? t("botBrowser.overlay.working"))}
                {step && (
                  <span className="agent-step"> · {t("botBrowser.overlay.step", { step })}</span>
                )}
              </span>
              {props.onTakeOver && (
                <button
                  type="button"
                  className="agent-btn"
                  disabled={props.busy}
                  onClick={props.onTakeOver}
                >
                  {t("botBrowser.overlay.takeOver")}
                </button>
              )}
            </>
          )}
          {stop(!open)}
        </div>
      </div>
    </>
  );
}

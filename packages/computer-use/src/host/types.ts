export type GuardAvatar = {
  shape: string;
  color: string;
  eyes: string;
  image: string | null;
};

export type GuardRenderState = {
  labels: {
    pause: string;
    resume: string;
    stop: string;
    allow: string;
    skip: string;
    escHint: string;
    hint: string;
  };
  rows: {
    botId: string;
    avatar: GuardAvatar;
    /** Avatar colour token name (`--avatar-<color>`); the dot falls back to the default. */
    color?: string;
    mode: "background" | "foreground" | "paused" | "waiting";
    text: string;
    canPause: boolean;
    canResume: boolean;
    /** Shown on actively running rows (hidden when paused so mouse and keyboard return to user). */
    showEscHint: boolean;
    confirm: { requestId: string; text: string; allowLabel?: string } | null;
  }[];
};

export interface GuardWindow {
  show(state: GuardRenderState): void;
  hide(): void;
  destroy(): void;
}

/** A rectangle in global logical points (the driver's window bounds). */
export type OverlayRect = { x: number; y: number; width: number; height: number };

/** Where a run is about to act: its window and, when known, the point (global points). */
export type OverlayTarget = {
  window: OverlayRect;
  at?: { x: number; y: number };
  kind: "click" | "type" | "scroll";
};

/**
 * What the "Bot at work" layer over the operated window shows: the glow, the Bot's cursor and
 * the corner pill. The pill carries the same controls as the island row it replaces.
 */
export type OverlayRenderState = {
  theme?: "light" | "dark";
  botId: string;
  botName: string;
  avatar: GuardAvatar;
  color?: string;
  mode: "foreground" | "paused" | "waiting";
  text: string;
  /** The Bot's action point relative to the window's top-left; `seq` restarts the ring. */
  pointer?: { x: number; y: number; kind: OverlayTarget["kind"]; seq: number };
  canResume: boolean;
  showEscHint: boolean;
  confirm: GuardRenderState["rows"][number]["confirm"];
  labels: {
    label: string;
    takeOver: string;
    resume: string;
    stop: string;
    allow: string;
    skip: string;
    escHint: string;
  };
};

/** One click-through window laid over the operated app's window (host-owned, never captured). */
export interface AgentOverlayWindow {
  show(state: OverlayRenderState, bounds: OverlayRect): void;
  /** Out of the way for a screenshot, then back exactly as it was. */
  conceal(): void;
  reveal(): void;
  destroy(): void;
}

import type { UiNavigation } from "@pibot/computer-use-contract/full";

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
    backgroundHint: string;
    hint: string;
    pausedFor: string;
    viewLog: string;
    openChat: string;
    stopShortcut: string;
  };
  rows: {
    botId: string;
    runId: string;
    botName: string;
    avatar: GuardAvatar;
    /** Avatar colour token name (`--avatar-<color>`); the dot falls back to the default. */
    color?: string;
    mode: "background" | "foreground" | "paused" | "waiting" | "done";
    stopped?: true;
    text: string;
    resumeLabel?: string;
    pausedAt?: number;
    target?: UiNavigation;
    canPause: boolean;
    canResume: boolean;
    /** Shown on actively running foreground rows (hidden when paused so mouse and keyboard return to user). */
    showEscHint: boolean;
    /** Shown on background rows ("Not using your mouse"). */
    showBackgroundHint?: boolean;
    confirm: {
      requestId: string;
      text: string;
      detail?: string;
      allowLabel?: string;
      expiresAt?: string;
      skipAppLabel?: string;
    } | null;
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
  /** The operated window's id (macOS CGWindowID, Windows HWND), to stack the overlay above it. */
  windowId?: string;
  /** The operated window is out of sight (minimized, another Space, hidden). */
  hidden?: boolean;
  /** Re-reads whether the operated window is on screen; the presenter polls it while shown. */
  visible?(): Promise<boolean>;
  at?: { x: number; y: number };
  kind: "click" | "type" | "scroll";
  /** Still being checked: the cursor sets out for the point, no ring. */
  aim?: true;
  /** The input waits for the cursor to arrive, so it hurries. */
  brisk?: true;
  /** Where the cursor waits while no step has had a place in this window yet. */
  rest?: { x: number; y: number };
};

/**
 * What the "Bot at work" layer over the operated window shows: the glow, the Bot's cursor and
 * its avatar (every control lives on the Live Island).
 */
export type OverlayRenderState = {
  theme?: "light" | "dark";
  botId: string;
  botName: string;
  avatar: GuardAvatar;
  color?: string;
  mode: "background" | "foreground" | "paused" | "waiting";
  text: string;
  /** The Bot's action point relative to the window's top-left; `seq` restarts the ring. */
  pointer?: {
    x: number;
    y: number;
    kind: OverlayTarget["kind"];
    seq: number;
    /** How long the cursor travels to this point. */
    glideMs: number;
  };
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
  /**
   * `on.windowId` is the operated window: the overlay sits just above it, so whatever covers
   * that window covers the overlay too (without one it floats above other apps). `on.hidden`:
   * that window is out of sight, so the overlay stays out of sight too.
   */
  show(
    state: OverlayRenderState,
    bounds: OverlayRect,
    on?: { windowId?: string; hidden?: boolean },
  ): void;
  /** Out of the way for a screenshot, then back exactly as it was. */
  conceal(): void;
  reveal(): void;
  destroy(): void;
}

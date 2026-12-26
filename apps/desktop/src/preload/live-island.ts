import { ipcRenderer } from "electron";
import {
  ISLAND_MAX_SIZE,
  type IslandState,
  IslandStateSchema,
  LIVE_ISLAND_ACTION,
  LIVE_ISLAND_READY,
  LIVE_ISLAND_STATE,
} from "../shared/live-island.ts";
import { type FaceAvatar, face } from "./avatar-face.ts";
import { dropIslandVoice, eraseCaption, renderIslandVoice } from "./live-island-voice.ts";

// Live island page. The page itself has no script (CSP default-src 'none'); this sandboxed
// preload draws the pill and expanded cards with DOM APIs and textContent only, and sends
// clicks and the measured size back to the owner process. Nothing is exposed to the main world.

const SVG = "http://www.w3.org/2000/svg";
const WHEEL_STEP = 40;
const FLIP_GAP_MS = 320;
const TRACKPAD_STEP = 16;
const WHEEL_IDLE_MS = 180;
const DRAG_THRESHOLD = 4;
const RING_RADIUS = 15;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
/** The countdown is shown from this much time left. */
const RING_SHOWN_SECONDS = 600;
const EXIT_FALLBACK_MS = 260;
const MORPH_FALLBACK_MS = 360;
const mac = process.platform === "darwin";

let state: IslandState | undefined;
let currentKey: string | undefined;
let otherOffset = 0;
let othersExpanded = false;
/** Items already brought forward for an approval, so the user can still flip away from one. */
let announcedWaiting = new Set<string>();
let hovering = false;
let pointerDown = false;
let pendingRender = false;
let dragState: { pointerId: number; startX: number; startY: number; dragging: boolean } | undefined;
let dragRaf: number | undefined;
let suppressClick = false;
let suppressTimer: ReturnType<typeof setTimeout> | undefined;
let wheel = 0;
let lastFlip = -Infinity;
let lastWheel = -Infinity;
let wheelFlipped = false;
let flipped = false;
let ticker: ReturnType<typeof setInterval> | undefined;
let reported = "";
const skipAskChoice = new Map<string, boolean>();

let activeTooltip: HTMLElement | undefined;
let hostExitCleanup: (() => void) | undefined;
let morphCleanup: (() => void) | undefined;
const leavingCleanups = new Map<HTMLElement, () => void>();

const send = (action: Record<string, unknown>) => ipcRenderer.send(LIVE_ISLAND_ACTION, action);
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function avatarKey(avatar: FaceAvatar) {
  return `${avatar.shape}|${avatar.color}|${avatar.eyes}|${avatar.image ?? ""}`;
}

function elapsed(startedAt: number, labels: IslandState["labels"]) {
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const [template, count] =
    seconds < 60
      ? [labels.seconds, seconds]
      : seconds < 3600
        ? [labels.minutes, Math.floor(seconds / 60)]
        : [labels.hours, Math.floor(seconds / 3600)];
  return template.replace("{count}", String(count));
}

function formatClock(ms: number) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatPaused(pausedAt: number, template: string) {
  const elapsedMs = Math.max(0, Date.now() - pausedAt);
  const totalSeconds = Math.floor(elapsedMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return template.replace("{time}", `${minutes}:${String(seconds).padStart(2, "0")}`);
}

function svgIcon(paths: readonly string[]) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "2");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
  }
  return svg;
}

const ICONS = {
  calendar: [
    "M8 2v4M16 2v4M3 10h18",
    "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
  ],
  send: ["M22 2L11 13", "M22 2l-7 20-4-9-9-4 20-7z"],
  check: ["M20 6L9 17l-5-5"],
  alert: [
    "M12 9v4M12 17h.01",
    "M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z",
  ],
  hand: [
    "M18 11V6a2 2 0 0 0-4 0v4",
    "M14 10V4a2 2 0 0 0-4 0v6",
    "M10 10.5V6a2 2 0 0 0-4 0v8",
    "M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-2a8 8 0 0 1-6.9-4L4 13.5a2 2 0 0 1 3.3-2.2L6 13",
  ],
  info: ["M12 16v-4M12 8h.01", "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z"],
  chevronDown: ["M6 9l6 6 6-6"],
} as const;

function updateRing(wrap: HTMLElement, expiresAt: number, durationMs: number) {
  wrap.dataset.expiresAt = String(expiresAt);
  wrap.dataset.durationMs = String(durationMs);
  const remaining = Math.max(0, expiresAt - Date.now());
  // A card can wait a whole day: hours in minutes tell nobody anything and do not fit the ring.
  wrap.hidden = Math.ceil(remaining / 1000) > RING_SHOWN_SECONDS;
  if (wrap.hidden) return;
  const ratio = Math.max(0, Math.min(1, remaining / Math.max(1_000, durationMs)));
  const bar = wrap.querySelector(".ring-bar");
  if (bar) bar.setAttribute("stroke-dashoffset", String(RING_CIRCUMFERENCE * (1 - ratio)));
  const text = wrap.querySelector<HTMLElement>(".ring-text");
  if (text) text.textContent = formatClock(remaining);
}

function countdownRing(expiresAt: number, durationMs: number) {
  const wrap = document.createElement("div");
  wrap.className = "ring";
  wrap.setAttribute("role", "timer");
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 36 36");
  svg.setAttribute("aria-hidden", "true");
  const track = document.createElementNS(SVG, "circle");
  track.setAttribute("class", "ring-track");
  track.setAttribute("cx", "18");
  track.setAttribute("cy", "18");
  track.setAttribute("r", String(RING_RADIUS));
  const bar = document.createElementNS(SVG, "circle");
  bar.setAttribute("class", "ring-bar");
  bar.setAttribute("cx", "18");
  bar.setAttribute("cy", "18");
  bar.setAttribute("r", String(RING_RADIUS));
  bar.setAttribute("stroke-dasharray", String(RING_CIRCUMFERENCE));
  svg.append(track, bar);
  const label = document.createElement("span");
  label.className = "ring-text";
  wrap.append(svg, label);
  updateRing(wrap, expiresAt, durationMs);
  return wrap;
}

function updateLiveTimers() {
  if (!state) return;
  for (const node of document.querySelectorAll<HTMLElement>(".time[data-started]"))
    node.textContent = elapsed(Number(node.dataset.started), state.labels);
  for (const node of document.querySelectorAll<HTMLElement>(".guard-hint[data-paused-at]")) {
    const pausedAt = Number(node.dataset.pausedAt);
    const tpl = node.dataset.pausedTpl ?? "{time}";
    node.textContent = formatPaused(pausedAt, tpl);
  }
  let appeared = false;
  for (const ring of document.querySelectorAll<HTMLElement>(".ring[data-expires-at]")) {
    const { hidden } = ring;
    updateRing(ring, Number(ring.dataset.expiresAt), Number(ring.dataset.durationMs) || 600_000);
    appeared ||= hidden && !ring.hidden;
  }
  // It takes width from the text beside it, which may now need another line.
  const host = document.getElementById("host");
  if (appeared && host) report(host);
}

function currentIndex(items: IslandState["items"]) {
  const index = items.findIndex((item) => item.key === currentKey);
  return index < 0 ? 0 : index;
}

function flip(step: number) {
  if (!state || state.items.length < 2) return;
  if (state.guard) {
    flipOthers(step);
    return;
  }
  const count = state.items.length;
  const next = (currentIndex(state.items) + step + count) % count;
  currentKey = state.items[next]?.key;
  flipped = true;
  render();
}

function flipOthers(step: number) {
  if (!state || state.items.length < 2) return;
  const count = state.items.length;
  otherOffset = (((otherOffset + step) % count) + count) % count;
  render();
}

function clearTooltip(host?: HTMLElement | null) {
  if (!activeTooltip) return;
  activeTooltip.remove();
  activeTooltip = undefined;
  if (host) report(host);
}

function bindStatusTooltip(row: HTMLElement, parts: () => HTMLElement[]) {
  row.addEventListener("pointermove", () => {
    const host = document.getElementById("host");
    const label = row.dataset.tooltipLabel;
    if (
      !host ||
      !label ||
      dragState?.dragging ||
      !parts().some((part) => part.isConnected && part.scrollWidth > part.clientWidth)
    )
      return;
    if (activeTooltip?.isConnected) {
      if (activeTooltip.textContent !== label) {
        activeTooltip.textContent = label;
        report(host);
      }
      return;
    }
    activeTooltip = document.createElement("div");
    activeTooltip.className = "tooltip";
    activeTooltip.setAttribute("aria-hidden", "true");
    activeTooltip.textContent = label;
    host.append(activeTooltip);
    report(host);
  });
  row.addEventListener("pointerleave", () => {
    clearTooltip(document.getElementById("host"));
  });
}

function cancelLeaving(node: HTMLElement) {
  const cleanup = leavingCleanups.get(node);
  if (!cleanup) return;
  leavingCleanups.delete(node);
  cleanup();
}

function animateRemove(node: HTMLElement, host: HTMLElement) {
  if (!node.isConnected) return;
  if (node.dataset.leaving === "true") return;
  node.dataset.leaving = "true";
  node.setAttribute("aria-hidden", "true");
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    leavingCleanups.delete(node);
    node.removeEventListener("animationend", onEnd);
    clearTimeout(timer);
    node.remove();
    if (host.dataset.state === "visible") report(host);
  };
  const onEnd = (event: AnimationEvent) => {
    if (event.target === node) finish();
  };
  const timer = setTimeout(finish, EXIT_FALLBACK_MS);
  node.addEventListener("animationend", onEnd);
  leavingCleanups.set(node, () => {
    finished = true;
    node.removeEventListener("animationend", onEnd);
    clearTimeout(timer);
    delete node.dataset.leaving;
    node.removeAttribute("aria-hidden");
  });
}

// Reconcile children without replaceChildren() so existing elements retain transitions and
// animations, while nodes playing an exit animation stay in place until finished.
function syncChildren(host: HTMLElement, desired: HTMLElement[], animateExit: Set<HTMLElement>) {
  const wanted = new Set(desired);
  for (const child of [...host.children]) {
    const el = child as HTMLElement;
    if (el === activeTooltip) continue;
    if (wanted.has(el)) {
      cancelLeaving(el);
      continue;
    }
    if (el.dataset.leaving === "true") continue;
    if (animateExit.has(el)) animateRemove(el, host);
    else el.remove();
  }
  let cursor = host.firstElementChild;
  for (const node of desired) {
    while (
      cursor &&
      cursor !== node &&
      (cursor === activeTooltip || (cursor as HTMLElement).dataset.leaving === "true")
    ) {
      cursor = cursor.nextElementSibling;
    }
    if (cursor === node) {
      cursor = cursor.nextElementSibling;
    } else {
      host.insertBefore(node, cursor);
    }
  }
  if (activeTooltip?.isConnected && host.lastElementChild !== activeTooltip) {
    host.append(activeTooltip);
  }
}

type ManagedButton = {
  el: HTMLButtonElement;
  labelNode: Text;
  kbdEl?: HTMLElement;
  onClick: () => void;
};

function makeManagedButton(baseClass: string): ManagedButton {
  const el = document.createElement("button");
  el.type = "button";
  el.className = baseClass;
  const labelNode = document.createTextNode("");
  el.append(labelNode);
  const managed: ManagedButton = { el, labelNode, onClick: () => {} };
  el.addEventListener("click", (event) => {
    event.stopPropagation();
    managed.onClick();
  });
  return managed;
}

function syncManagedButton(
  managed: ManagedButton,
  baseClass: string,
  label: string,
  primary: boolean,
  onClick: () => void,
  title?: string,
  shortcut?: string,
) {
  const nextClass = primary ? `${baseClass} primary` : baseClass;
  if (managed.el.className !== nextClass) managed.el.className = nextClass;
  if (managed.labelNode.data !== label) managed.labelNode.data = label;
  if (shortcut) {
    if (!managed.kbdEl) {
      managed.kbdEl = document.createElement("kbd");
      managed.kbdEl.className = "card-kbd";
      managed.kbdEl.setAttribute("aria-hidden", "true");
      managed.el.append(managed.kbdEl);
    }
    if (managed.kbdEl.textContent !== shortcut) managed.kbdEl.textContent = shortcut;
  } else if (managed.kbdEl) {
    managed.kbdEl.remove();
    managed.kbdEl = undefined;
  }
  if (title !== undefined) {
    if (managed.el.title !== title) managed.el.title = title;
  } else if (managed.el.title) {
    managed.el.removeAttribute("title");
  }
  managed.onClick = onClick;
}

type FullSlot = {
  faceKey: string;
  faceEl: HTMLElement;
  dot: HTMLSpanElement;
  details: HTMLSpanElement;
  text: HTMLSpanElement;
  name: HTMLElement;
  sep: HTMLSpanElement;
  bodyText: Text;
  runner: HTMLSpanElement;
  runnerDivider: HTMLSpanElement;
  runnerText: Text;
  time: HTMLSpanElement;
  pager: HTMLButtonElement;
  pagerIdx: HTMLSpanElement;
};

type AvatarsSlot = {
  faces: Map<string, { key: string; el: HTMLElement }>;
  dot: HTMLSpanElement;
  count: HTMLSpanElement;
};

type GuardSlot = {
  faceKey: string;
  faceEl: HTMLElement;
  dot: HTMLSpanElement;
  text: HTMLSpanElement;
  hint: HTMLSpanElement;
  buttons: Map<string, ManagedButton>;
};

type PillHost = {
  el: HTMLDivElement;
  variant: "empty" | "full" | "avatars" | "guard" | "feedback";
  onClick: (() => void) | undefined;
  full?: FullSlot;
  avatars?: AvatarsSlot;
  guard?: GuardSlot;
};

type ItemCardSlot = {
  el: HTMLDivElement;
  title: HTMLDivElement;
  sub: HTMLDivElement;
  /** A "needs you" card's third line (what the Bot does next). */
  after: HTMLDivElement;
  ring: HTMLDivElement;
  openBtn: ManagedButton;
  actions: HTMLDivElement;
  buttons: Map<string, ManagedButton>;
};

type GuardConfirmSlot = {
  el: HTMLDivElement;
  title: HTMLDivElement;
  sub: HTMLDivElement;
  head: HTMLDivElement;
  ring?: HTMLDivElement;
  left: HTMLDivElement;
  checkLabel?: HTMLLabelElement;
  checkBox?: HTMLInputElement;
  checkText?: Text;
  skipBtn: ManagedButton;
  allowBtn: ManagedButton;
};

type TipSlot = {
  el: HTMLDivElement;
  textWrap: HTMLSpanElement;
  icon: SVGSVGElement;
  beforeText: Text;
  kbd: HTMLElement;
  afterText: Text;
  gotIt: ManagedButton;
};

type OthersSlot = {
  el: HTMLDivElement;
  list: HTMLDivElement;
  chips: Map<string, { el: HTMLButtonElement; faceKey: string; faceEl: HTMLElement; label: Text }>;
  toggle: ManagedButton;
};

let primaryPill: PillHost | undefined;
const extraGuardPills = new Map<string, PillHost>();
const itemCardPool = new Map<string, ItemCardSlot>();
const guardConfirmPool = new Map<string, GuardConfirmSlot>();
let peekEl: HTMLDivElement | undefined;
let feedbackEl: HTMLDivElement | undefined;
let tipSlot: TipSlot | undefined;
let othersSlot: OthersSlot | undefined;

function createPillHost(): PillHost {
  const el = document.createElement("div");
  el.className = "pill";
  const slot: PillHost = { el, variant: "empty", onClick: undefined };
  el.addEventListener("click", () => {
    if (!slot.onClick) return;
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    slot.onClick();
  });
  return slot;
}

function updateFace(currentKeyStr: string, currentEl: HTMLElement, nextAvatar: FaceAvatar) {
  const nextKey = avatarKey(nextAvatar);
  if (nextKey === currentKeyStr) return { key: currentKeyStr, el: currentEl };
  const nextEl = face(nextAvatar);
  if (currentEl.isConnected) currentEl.replaceWith(nextEl);
  return { key: nextKey, el: nextEl };
}

function renderFullInto(
  slot: PillHost,
  current: IslandState,
  item: IslandState["items"][number],
  index: number,
) {
  const pill = slot.el;
  if (pill.className !== "pill full") pill.className = "pill full";
  delete pill.dataset.tone;
  pill.setAttribute("role", "button");
  pill.setAttribute("aria-label", item.open);
  slot.onClick = () => send({ kind: "open", key: item.key });

  if (slot.variant !== "full" || !slot.full) {
    const faceEl = face(item.avatar);
    const dot = document.createElement("span");
    dot.setAttribute("aria-hidden", "true");
    const details = document.createElement("span");
    details.className = "details";
    const text = document.createElement("span");
    text.className = "text";
    const name = document.createElement("b");
    const sep = document.createElement("span");
    sep.className = "sep";
    sep.textContent = " · ";
    const bodyText = document.createTextNode("");
    text.append(name, sep, bodyText);
    const runner = document.createElement("span");
    runner.className = "runner";
    const runnerDivider = document.createElement("span");
    runnerDivider.className = "sep";
    runnerDivider.textContent = "· ";
    const runnerText = document.createTextNode("");
    runner.append(runnerDivider, runnerText);
    details.append(text);
    bindStatusTooltip(details, () => (runner.isConnected ? [text, runner] : [text]));
    const time = document.createElement("span");
    time.className = "time";
    const pager = document.createElement("button");
    pager.type = "button";
    pager.className = "pager";
    const pagerIdx = document.createElement("span");
    pager.append(pagerIdx, svgIcon(ICONS.chevronDown));
    pager.addEventListener("click", (event) => {
      event.stopPropagation();
      flip(1);
    });
    slot.full = {
      faceKey: avatarKey(item.avatar),
      faceEl,
      dot,
      details,
      text,
      name,
      sep,
      bodyText,
      runner,
      runnerDivider,
      runnerText,
      time,
      pager,
      pagerIdx,
    };
    slot.variant = "full";
    slot.avatars = undefined;
    slot.guard = undefined;
    pill.replaceChildren(faceEl, dot, details);
  }

  const f = slot.full;
  const nextFace = updateFace(f.faceKey, f.faceEl, item.avatar);
  f.faceKey = nextFace.key;
  f.faceEl = nextFace.el;

  const dotClass = item.waiting ? "dot wait" : "dot";
  if (f.dot.className !== dotClass) f.dot.className = dotClass;
  if (f.name.textContent !== item.name) f.name.textContent = item.name;
  if (f.bodyText.data !== item.text) f.bodyText.data = item.text;

  if (flipped) {
    f.details.classList.remove("flip");
    void f.details.offsetWidth;
    f.details.classList.add("flip");
  }

  const label = `${item.name} · ${item.text}`;
  if (item.runner) {
    if (f.runnerText.data !== item.runner) f.runnerText.data = item.runner;
    if (!f.runner.isConnected) f.details.append(f.runner);
    pill.setAttribute("aria-description", item.runner);
    f.details.dataset.tooltipLabel = `${label} · ${item.runner}`;
  } else {
    if (f.runner.isConnected) f.runner.remove();
    pill.removeAttribute("aria-description");
    f.details.dataset.tooltipLabel = label;
  }

  const children: HTMLElement[] = [f.faceEl, f.dot, f.details];
  if (!item.card) {
    f.time.dataset.started = String(item.startedAt);
    f.time.textContent = elapsed(item.startedAt, current.labels);
    children.push(f.time);
  }
  if (current.items.length > 1) {
    f.pager.setAttribute("aria-label", current.labels.next);
    f.pager.title = current.labels.next;
    const pagerText = `${index + 1}/${current.items.length}`;
    if (f.pagerIdx.textContent !== pagerText) f.pagerIdx.textContent = pagerText;
    children.push(f.pager);
  }
  syncChildren(pill, children, new Set());
}

function renderAvatarsInto(slot: PillHost, current: IslandState) {
  const pill = slot.el;
  if (pill.className !== "pill avatars") pill.className = "pill avatars";
  delete pill.dataset.tone;
  pill.removeAttribute("aria-description");
  const item = current.items[currentIndex(current.items)];
  if (item) {
    pill.setAttribute("role", "button");
    pill.setAttribute("aria-label", item.open);
    slot.onClick = () => send({ kind: "open", key: item.key });
  } else {
    pill.removeAttribute("role");
    pill.removeAttribute("aria-label");
    slot.onClick = undefined;
  }

  if (slot.variant !== "avatars" || !slot.avatars) {
    const dot = document.createElement("span");
    dot.className = "dot";
    const count = document.createElement("span");
    count.className = "count";
    slot.avatars = { faces: new Map(), dot, count };
    slot.variant = "avatars";
    slot.full = undefined;
    slot.guard = undefined;
    pill.replaceChildren(dot, count);
  }

  const a = slot.avatars;
  const activeKeys = new Set<string>();
  const children: HTMLElement[] = [];
  for (const entry of current.items) {
    activeKeys.add(entry.key);
    const existing = a.faces.get(entry.key);
    const nextKey = avatarKey(entry.avatar);
    if (existing && existing.key === nextKey) {
      children.push(existing.el);
    } else {
      const el = face(entry.avatar);
      a.faces.set(entry.key, { key: nextKey, el });
      children.push(el);
    }
  }
  for (const key of [...a.faces.keys()]) {
    if (!activeKeys.has(key)) a.faces.delete(key);
  }
  const workingText = current.labels.working.replace("{count}", String(current.items.length));
  if (a.count.textContent !== workingText) a.count.textContent = workingText;
  children.push(a.dot, a.count);
  syncChildren(pill, children, new Set());
}

function renderStandaloneFeedbackInto(
  slot: PillHost,
  feedback: NonNullable<IslandState["feedback"]>,
) {
  const pill = slot.el;
  if (pill.className !== "pill feedback") pill.className = "pill feedback";
  pill.dataset.tone = feedback.tone;
  pill.removeAttribute("role");
  pill.removeAttribute("aria-label");
  pill.removeAttribute("aria-description");
  slot.onClick = undefined;
  slot.variant = "feedback";
  slot.full = undefined;
  slot.avatars = undefined;
  slot.guard = undefined;
  if (pill.textContent !== feedback.text) pill.textContent = feedback.text;
}

function renderGuardRowInto(
  slot: PillHost,
  guard: NonNullable<IslandState["guard"]>,
  row: NonNullable<IslandState["guard"]>["rows"][number],
) {
  const pill = slot.el;
  const nextClass = `pill guard ${row.stopped ? "stopped" : row.mode}${row.hasTarget ? " clickable" : ""}`;
  if (pill.className !== nextClass) pill.className = nextClass;
  delete pill.dataset.tone;
  pill.removeAttribute("aria-description");
  if (row.hasTarget) {
    pill.setAttribute("role", "button");
    pill.setAttribute("aria-label", `${row.botName} · ${guard.labels.openChat}`);
    slot.onClick = () =>
      send({ kind: "guardOpen", botId: row.botId, runId: row.runId, destination: "chat" });
  } else {
    pill.removeAttribute("role");
    pill.removeAttribute("aria-label");
    slot.onClick = undefined;
  }

  if (slot.variant !== "guard" || !slot.guard) {
    const faceEl = face(row.avatar);
    const dot = document.createElement("span");
    dot.className = "guard-dot";
    const text = document.createElement("span");
    text.className = "guard-text";
    bindStatusTooltip(text, () => [text]);
    const hint = document.createElement("span");
    hint.className = "guard-hint";
    slot.guard = { faceKey: avatarKey(row.avatar), faceEl, dot, text, hint, buttons: new Map() };
    slot.variant = "guard";
    slot.full = undefined;
    slot.avatars = undefined;
    pill.replaceChildren(faceEl, dot, text);
  }

  const g = slot.guard;
  const nextFace = updateFace(g.faceKey, g.faceEl, row.avatar);
  g.faceKey = nextFace.key;
  g.faceEl = nextFace.el;

  if (row.color && (row.mode === "background" || row.mode === "foreground")) {
    g.dot.style.background = `var(--avatar-${row.color})`;
  } else {
    g.dot.style.removeProperty("background");
  }
  if (g.text.textContent !== row.text) g.text.textContent = row.text;
  g.text.dataset.tooltipLabel = row.text;

  const getBtn = (key: string) => {
    let btn = g.buttons.get(key);
    if (!btn) {
      btn = makeManagedButton("guard-btn");
      g.buttons.set(key, btn);
    }
    return btn;
  };

  const children: HTMLElement[] = [g.faceEl, g.dot, g.text];
  if (row.mode === "done") {
    const logBtn = getBtn("log");
    syncManagedButton(logBtn, "guard-btn", guard.labels.viewLog, true, () =>
      send({ kind: "guardOpen", botId: row.botId, runId: row.runId, destination: "log" }),
    );
    children.push(logBtn.el);
    syncChildren(pill, children, new Set());
    return;
  }

  if (row.mode === "paused" && row.pausedAt) {
    g.hint.dataset.pausedAt = String(row.pausedAt);
    g.hint.dataset.pausedTpl = guard.labels.pausedFor;
    g.hint.textContent = formatPaused(row.pausedAt, guard.labels.pausedFor);
    children.push(g.hint);
  } else if (row.showEscHint) {
    delete g.hint.dataset.pausedAt;
    delete g.hint.dataset.pausedTpl;
    if (g.hint.textContent !== guard.labels.escHint) g.hint.textContent = guard.labels.escHint;
    children.push(g.hint);
  } else if (row.showBackgroundHint) {
    delete g.hint.dataset.pausedAt;
    delete g.hint.dataset.pausedTpl;
    if (g.hint.textContent !== guard.labels.backgroundHint)
      g.hint.textContent = guard.labels.backgroundHint;
    children.push(g.hint);
  }

  // Also for a task that runs on and only holds a step until the person says so.
  if (row.canResume) {
    const resumeBtn = getBtn("resume");
    syncManagedButton(resumeBtn, "guard-btn", row.resumeLabel ?? guard.labels.resume, true, () =>
      send({ kind: "guard", action: { kind: "resume", botId: row.botId, runId: row.runId } }),
    );
    children.push(resumeBtn.el);
  }
  if (row.mode === "paused") {
    const stopBtn = getBtn("stop");
    syncManagedButton(
      stopBtn,
      "guard-btn",
      guard.labels.stop,
      false,
      () => send({ kind: "guard", action: { kind: "stop", botId: row.botId, runId: row.runId } }),
      guard.labels.hint,
    );
    children.push(stopBtn.el);
  } else {
    if (row.canPause) {
      const pauseBtn = getBtn("pause");
      syncManagedButton(pauseBtn, "guard-btn", guard.labels.pause, false, () =>
        send({ kind: "guard", action: { kind: "pause", botId: row.botId, runId: row.runId } }),
      );
      children.push(pauseBtn.el);
    }
    const stopBtn = getBtn("stop");
    syncManagedButton(
      stopBtn,
      "guard-btn",
      guard.labels.stop,
      !row.canResume,
      () => send({ kind: "guard", action: { kind: "stop", botId: row.botId, runId: row.runId } }),
      guard.labels.hint,
    );
    children.push(stopBtn.el);
  }

  syncChildren(pill, children, new Set());
}

function itemCardKey(cardData: NonNullable<IslandState["items"][number]["card"]>) {
  return cardData.cardType === "approval"
    ? `approval:${cardData.approvalId}`
    : `handoff:${cardData.id}`;
}

/** The item conversation mode last asked about. */
let spokenKey: string | undefined;
/** A high-risk card whose first click has been made. */
let armed: { approvalId: string; at: number } | undefined;
const ARM_MS = 600;
/** After this the first click is forgotten: a stray one much later must not finish it. */
const ARMED_MS = 8_000;
let disarm: ReturnType<typeof setTimeout> | undefined;
function arm(approvalId?: string) {
  clearTimeout(disarm);
  armed = approvalId ? { approvalId, at: performance.now() } : undefined;
  if (approvalId)
    disarm = setTimeout(() => {
      armed = undefined;
      render();
    }, ARMED_MS);
}

function ensureItemCard(item: IslandState["items"][number]) {
  const cardData = item.card;
  if (!cardData) return undefined;
  const key = itemCardKey(cardData);
  let slot = itemCardPool.get(key);
  if (!slot) {
    const el = document.createElement("div");
    el.className = "island-card";
    el.setAttribute("role", "group");

    const head = document.createElement("div");
    head.className = "card-head";
    const iconWrap = document.createElement("span");
    iconWrap.className = "card-icon";
    if (cardData.cardType === "handoff") {
      iconWrap.dataset.tone = "amber";
      iconWrap.append(svgIcon(ICONS.hand));
    } else if (cardData.kind === "review") {
      iconWrap.dataset.tone = cardData.highRisk ? "danger" : "amber";
      iconWrap.append(svgIcon(ICONS.alert));
    } else if (cardData.kind === "calendar") {
      iconWrap.dataset.tone = "danger";
      iconWrap.append(svgIcon(ICONS.calendar));
    } else if (cardData.kind === "draft") {
      iconWrap.append(svgIcon(ICONS.send));
    } else {
      iconWrap.append(svgIcon(ICONS.check));
    }
    const copy = document.createElement("div");
    copy.className = "card-copy";
    const title = document.createElement("div");
    title.className = "card-title";
    const sub = document.createElement("div");
    sub.className = "card-sub";
    const after = document.createElement("div");
    after.className = "card-sub";
    copy.append(title);
    const ring = countdownRing(cardData.expiresAt, cardData.durationMs);
    head.append(iconWrap, copy, ring);

    const foot = document.createElement("div");
    foot.className = "card-foot";
    const left = document.createElement("div");
    left.className = "card-left";
    const openBtn = makeManagedButton("card-link");
    left.append(openBtn.el);
    const actions = document.createElement("div");
    actions.className = "card-actions";
    foot.append(left, actions);
    el.append(head, foot);

    slot = { el, title, sub, after, ring, openBtn, actions, buttons: new Map() };
    itemCardPool.set(key, slot);
  }

  slot.el.setAttribute("aria-label", cardData.title);
  if (slot.title.textContent !== cardData.title) slot.title.textContent = cardData.title;
  if (slot.title.title !== cardData.title) slot.title.title = cardData.title;
  slot.el.toggleAttribute("data-full", cardData.cardType === "approval" && cardData.full === true);
  const subText =
    cardData.cardType === "handoff"
      ? cardData.body
      : [cardData.summary, cardData.reviewNote].filter(Boolean).join(" · ");
  if (subText) {
    if (slot.sub.textContent !== subText) slot.sub.textContent = subText;
    if (!slot.sub.isConnected) slot.title.parentElement?.append(slot.sub);
  } else if (slot.sub.isConnected) {
    slot.sub.remove();
  }
  const afterText = cardData.cardType === "handoff" ? cardData.after : undefined;
  if (afterText) {
    if (slot.after.textContent !== afterText) slot.after.textContent = afterText;
    if (!slot.after.isConnected) slot.title.parentElement?.append(slot.after);
  } else if (slot.after.isConnected) {
    slot.after.remove();
  }
  updateRing(slot.ring, cardData.expiresAt, cardData.durationMs);
  // Its answer did not arrive, and the card says so: the buttons work again.
  const note = (cardData.cardType === "approval" && cardData.reviewNote) || "";
  if (slot.el.dataset.note !== note) {
    slot.el.dataset.note = note;
    for (const { el } of slot.buttons.values()) el.disabled = false;
  }

  const isReview = cardData.cardType === "approval" && cardData.kind === "review";
  slot.openBtn.el.hidden = isReview;
  syncManagedButton(slot.openBtn, "card-link", cardData.openLabel, false, () =>
    send({ kind: "open", key: item.key }),
  );

  const getBtn = (btnKey: string) => {
    let btn = slot.buttons.get(btnKey);
    if (!btn) {
      btn = makeManagedButton("card-btn");
      slot.buttons.set(btnKey, btn);
    }
    return btn;
  };
  const actionEls: HTMLElement[] = [];
  if (cardData.cardType === "approval") {
    const disableAll = () => {
      const buttons = [...slot.actions.querySelectorAll("button")];
      for (const btn of buttons) btn.disabled = true;
      // Not taken, for a card that had just changed: it can be clicked again.
      if (cardData.voice)
        setTimeout(() => {
          for (const btn of buttons) btn.disabled = false;
        }, 5_000);
    };
    const denyBtn = getBtn("deny");
    syncManagedButton(
      denyBtn,
      "card-btn",
      cardData.denyLabel,
      false,
      () => {
        arm();
        disableAll();
        if (cardData.voice)
          send({ kind: "voice", action: { approvalId: cardData.approvalId, decision: "deny" } });
        else
          send({
            kind: "approval",
            approvalId: cardData.approvalId,
            approvalKind: cardData.kind,
            decision: "deny",
          });
      },
      undefined,
      "Esc",
    );
    if (cardData.kind === "review") {
      const reviewBtn = getBtn("review");
      syncManagedButton(
        reviewBtn,
        "card-btn",
        cardData.reviewLabel ?? cardData.openLabel,
        true,
        () => send({ kind: "open", key: item.key }),
        undefined,
        "↵",
      );
      actionEls.push(denyBtn.el, reviewBtn.el);
    } else {
      const allowBtn = getBtn("allow");
      syncManagedButton(
        allowBtn,
        "card-btn",
        (armed?.approvalId === cardData.approvalId && cardData.confirmLabel) ||
          (cardData.allowLabel ?? cardData.openLabel),
        true,
        () => {
          if (cardData.confirmLabel && armed?.approvalId !== cardData.approvalId) {
            arm(cardData.approvalId);
            render();
            return;
          }
          // A double click is one decision, not two.
          if (cardData.confirmLabel && performance.now() - (armed?.at ?? 0) < ARM_MS) return;
          arm();
          disableAll();
          if (cardData.voice) {
            send({ kind: "voice", action: { approvalId: cardData.approvalId, decision: "allow" } });
            return;
          }
          send({
            kind: "approval",
            approvalId: cardData.approvalId,
            approvalKind: cardData.kind,
            decision: "allow",
            ...(cardData.reviewedDigest ? { reviewedDigest: cardData.reviewedDigest } : {}),
          });
        },
        undefined,
        "↵",
      );
      actionEls.push(denyBtn.el, allowBtn.el);
    }
  } else {
    const declineBtn = getBtn("decline");
    syncManagedButton(
      declineBtn,
      "card-btn",
      cardData.declineLabel,
      false,
      () => send({ kind: "handoff", id: cardData.id, action: "decline" }),
      undefined,
      "Esc",
    );
    actionEls.push(declineBtn.el);
    if (cardData.settingsPane && cardData.settingsLabel) {
      const pane = cardData.settingsPane;
      const settingsBtn = getBtn("settings");
      syncManagedButton(settingsBtn, "card-btn", cardData.settingsLabel, false, () =>
        send({ kind: "handoff", id: cardData.id, action: "settings", pane }),
      );
      actionEls.push(settingsBtn.el);
    }
    const primaryBtn = getBtn("continue");
    syncManagedButton(
      primaryBtn,
      "card-btn",
      cardData.primaryLabel,
      true,
      () => send({ kind: "handoff", id: cardData.id, action: "continue" }),
      undefined,
      "↵",
    );
    actionEls.push(primaryBtn.el);
  }
  syncChildren(slot.actions, actionEls, new Set());
  return { key, el: slot.el };
}

function ensureGuardConfirm(
  guard: NonNullable<IslandState["guard"]>,
  row: NonNullable<IslandState["guard"]>["rows"][number],
) {
  const confirm = row.confirm;
  if (!confirm) return undefined;
  const key = `confirm:${row.botId}:${confirm.requestId}`;
  let slot = guardConfirmPool.get(key);
  if (!slot) {
    const el = document.createElement("div");
    el.className = "island-card";
    el.setAttribute("role", "group");

    const head = document.createElement("div");
    head.className = "card-head";
    const iconWrap = document.createElement("span");
    iconWrap.className = "card-icon";
    iconWrap.dataset.tone = "pink";
    iconWrap.append(svgIcon(ICONS.hand));
    const copy = document.createElement("div");
    copy.className = "card-copy";
    const title = document.createElement("div");
    title.className = "card-title";
    const sub = document.createElement("div");
    sub.className = "card-sub";
    copy.append(title);
    head.append(iconWrap, copy);

    const foot = document.createElement("div");
    foot.className = "card-foot";
    const left = document.createElement("div");
    left.className = "card-left";
    const actions = document.createElement("div");
    actions.className = "card-actions";
    const skipBtn = makeManagedButton("card-btn");
    const allowBtn = makeManagedButton("card-btn");
    actions.append(skipBtn.el, allowBtn.el);
    foot.append(left, actions);
    el.append(head, foot);

    slot = { el, title, sub, head, left, skipBtn, allowBtn };
    guardConfirmPool.set(key, slot);
  }

  slot.el.setAttribute("aria-label", confirm.text);
  if (slot.title.textContent !== confirm.text) slot.title.textContent = confirm.text;
  if (slot.title.title !== confirm.text) slot.title.title = confirm.text;
  if (confirm.detail) {
    if (slot.sub.textContent !== confirm.detail) slot.sub.textContent = confirm.detail;
    if (!slot.sub.isConnected) slot.title.parentElement?.append(slot.sub);
  } else if (slot.sub.isConnected) {
    slot.sub.remove();
  }
  if (confirm.expiresAt) {
    const duration = confirm.durationMs ?? 600_000;
    if (!slot.ring) {
      slot.ring = countdownRing(confirm.expiresAt, duration);
      slot.head.append(slot.ring);
    } else {
      updateRing(slot.ring, confirm.expiresAt, duration);
    }
  } else if (slot.ring) {
    slot.ring.remove();
    slot.ring = undefined;
  }

  if (confirm.skipAppLabel) {
    if (!slot.checkLabel || !slot.checkBox || !slot.checkText) {
      const label = document.createElement("label");
      label.className = "card-check";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = skipAskChoice.get(confirm.requestId) === true;
      box.addEventListener("change", () => {
        skipAskChoice.set(confirm.requestId, box.checked);
      });
      const textNode = document.createTextNode(confirm.skipAppLabel);
      label.append(box, textNode);
      slot.checkLabel = label;
      slot.checkBox = box;
      slot.checkText = textNode;
      slot.left.replaceChildren(label);
    } else {
      if (slot.checkText.data !== confirm.skipAppLabel) slot.checkText.data = confirm.skipAppLabel;
      slot.checkBox.checked = skipAskChoice.get(confirm.requestId) === true;
    }
  } else if (slot.checkLabel) {
    slot.checkLabel.remove();
    slot.checkLabel = undefined;
    slot.checkBox = undefined;
    slot.checkText = undefined;
  }

  syncManagedButton(
    slot.skipBtn,
    "card-btn",
    guard.labels.skip,
    false,
    () => {
      skipAskChoice.delete(confirm.requestId);
      send({
        kind: "guard",
        action: { kind: "foreground", requestId: confirm.requestId, allow: false },
      });
    },
    undefined,
    "Esc",
  );
  syncManagedButton(
    slot.allowBtn,
    "card-btn",
    confirm.allowLabel ?? guard.labels.allow,
    true,
    () => {
      const skipFutureAsk = skipAskChoice.get(confirm.requestId) === true;
      skipAskChoice.delete(confirm.requestId);
      send({
        kind: "guard",
        action: {
          kind: "foreground",
          requestId: confirm.requestId,
          allow: true,
          ...(skipFutureAsk ? { skipFutureAsk: true } : {}),
        },
      });
    },
    undefined,
    "↵",
  );
  return { key, el: slot.el };
}

function ensureTipBar(tipData: NonNullable<IslandState["computerTip"]>) {
  if (!tipSlot) {
    const el = document.createElement("div");
    el.className = "tip-bar";
    el.setAttribute("role", "note");
    const textWrap = document.createElement("span");
    textWrap.className = "tip-text";
    const icon = svgIcon(ICONS.info);
    const beforeText = document.createTextNode("");
    const kbd = document.createElement("kbd");
    const afterText = document.createTextNode("");
    textWrap.append(icon, beforeText, kbd, afterText);
    const gotIt = makeManagedButton("guard-btn");
    el.append(textWrap, gotIt.el);
    tipSlot = { el, textWrap, icon, beforeText, kbd, afterText, gotIt };
  }
  if (tipSlot.beforeText.data !== tipData.before) tipSlot.beforeText.data = tipData.before;
  if (tipSlot.kbd.textContent !== tipData.shortcut) tipSlot.kbd.textContent = tipData.shortcut;
  if (tipSlot.afterText.data !== tipData.after) tipSlot.afterText.data = tipData.after;
  syncManagedButton(tipSlot.gotIt, "guard-btn", tipData.gotIt, true, () =>
    send({ kind: "dismissTip", tip: "computer" }),
  );
  return tipSlot.el;
}

function ensureOthersBar(current: IslandState) {
  const count = current.items.length;
  otherOffset = ((otherOffset % count) + count) % count;
  const rotated = [...current.items.slice(otherOffset), ...current.items.slice(0, otherOffset)];
  const visible = othersExpanded ? rotated : rotated.slice(0, 2);

  if (!othersSlot) {
    const el = document.createElement("div");
    el.className = "guard-others";
    const list = document.createElement("div");
    list.className = "guard-others-list";
    const toggle = makeManagedButton("guard-cycle");
    el.append(list);
    othersSlot = { el, list, chips: new Map(), toggle };
  }

  const chipEls: HTMLElement[] = [];
  const activeKeys = new Set<string>();
  for (const item of visible) {
    activeKeys.add(item.key);
    let chip = othersSlot.chips.get(item.key);
    const labelStr = `${item.name} ${item.text}`;
    if (!chip) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "guard-other-chip";
      const avatarEl = face(item.avatar);
      avatarEl.className = "face sm";
      const labelNode = document.createTextNode(labelStr);
      btn.append(avatarEl, labelNode);
      const itemKey = item.key;
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        send({ kind: "open", key: itemKey });
      });
      chip = { el: btn, faceKey: avatarKey(item.avatar), faceEl: avatarEl, label: labelNode };
      othersSlot.chips.set(item.key, chip);
    } else {
      const nextFaceKey = avatarKey(item.avatar);
      if (chip.faceKey !== nextFaceKey) {
        const nextEl = face(item.avatar);
        nextEl.className = "face sm";
        chip.faceEl.replaceWith(nextEl);
        chip.faceEl = nextEl;
        chip.faceKey = nextFaceKey;
      }
      if (chip.label.data !== labelStr) chip.label.data = labelStr;
    }
    chip.el.setAttribute("aria-label", item.open);
    chipEls.push(chip.el);
  }
  for (const key of [...othersSlot.chips.keys()]) {
    if (!activeKeys.has(key)) othersSlot.chips.delete(key);
  }
  syncChildren(othersSlot.list, chipEls, new Set());

  const children: HTMLElement[] = [othersSlot.list];
  if (count > 1) {
    othersSlot.toggle.el.setAttribute("aria-label", current.labels.expand);
    syncManagedButton(
      othersSlot.toggle,
      "guard-cycle",
      othersExpanded ? current.labels.cycle : `⌄ ${current.labels.expand}`,
      false,
      () => {
        if (othersExpanded) flipOthers(1);
        else {
          othersExpanded = true;
          render();
        }
      },
    );
    children.push(othersSlot.toggle.el);
  }
  syncChildren(othersSlot.el, children, new Set());
  return othersSlot.el;
}

function report(host: HTMLElement) {
  // Layout size: the bounding box is scaled down while the island animates in, and the window
  // would shrink a little more with every appearance.
  // An oversized page is clipped: a refused size would leave the window at its previous one.
  const width = Math.min(host.offsetWidth, ISLAND_MAX_SIZE.width);
  const height = Math.min(host.offsetHeight, ISLAND_MAX_SIZE.height);
  const key = `${width}x${height}`;
  if (!width || !height || key === reported) return;
  reported = key;
  send({ kind: "size", width, height });
}

function resetDrag(host?: HTMLElement | null) {
  if (dragRaf !== undefined) {
    cancelAnimationFrame(dragRaf);
    dragRaf = undefined;
  }
  if (suppressTimer !== undefined) {
    clearTimeout(suppressTimer);
    suppressTimer = undefined;
  }
  if (dragState?.dragging && host) {
    try {
      host.releasePointerCapture(dragState.pointerId);
    } catch {
      // Capture may already have been released when the pointer left or the window hid.
    }
  }
  dragState = undefined;
  suppressClick = false;
  delete document.body.dataset.dragging;
}

function cancelHostExit() {
  if (!hostExitCleanup) return;
  hostExitCleanup();
  hostExitCleanup = undefined;
}

function cancelMorph() {
  if (!morphCleanup) return;
  morphCleanup();
  morphCleanup = undefined;
}

function clearDomPools() {
  cancelMorph();
  for (const cleanup of [...leavingCleanups.values()]) cleanup();
  leavingCleanups.clear();
  primaryPill = undefined;
  extraGuardPills.clear();
  itemCardPool.clear();
  guardConfirmPool.clear();
  peekEl = undefined;
  feedbackEl = undefined;
  tipSlot = undefined;
  othersSlot = undefined;
  activeTooltip = undefined;
  dropIslandVoice();
}

function render() {
  const host = document.getElementById("host");
  if (!host || !state) return;
  cancelHostExit();
  document.documentElement.dataset.theme = state.theme;
  document.documentElement.style.setProperty("--island-opacity", String(state.opacity / 100));
  // The pill's own width decides the window's; main still clamps the window to the work area.
  document.documentElement.style.setProperty("--island-room", `${window.screen.availWidth}px`);
  if (pointerDown) {
    // Updating `.pill` structure between pointerdown and pointerup can drop the click event.
    pendingRender = true;
    return;
  }
  pendingRender = false;
  const wasVisible = host.dataset.state === "visible";
  if (!wasVisible) host.dataset.state = "visible";

  // Capture current primary pill layout width before mutating so width transitions morph smoothly
  // without picking up the entry animation's scale(.98) transform.
  cancelMorph();
  let prevWidth = 0;
  if (primaryPill?.el.isConnected && wasVisible) {
    primaryPill.el.style.width = "";
    prevWidth = primaryPill.el.offsetWidth;
  }

  primaryPill ??= createPillHost();
  const desired: HTMLElement[] = [];
  const animateExit = new Set<HTMLElement>();
  const activeItemCards = new Set<string>();
  const activeConfirms = new Set<string>();
  const activeExtraGuards = new Set<string>();

  if (state.guard) {
    const guard = state.guard;
    for (let i = 0; i < guard.rows.length; i++) {
      const row = guard.rows[i];
      if (!row) continue;
      let pillSlot: PillHost;
      if (i === 0) {
        pillSlot = primaryPill;
      } else {
        activeExtraGuards.add(row.runId);
        let extra = extraGuardPills.get(row.runId);
        if (!extra) {
          extra = createPillHost();
          extraGuardPills.set(row.runId, extra);
        }
        pillSlot = extra;
      }
      renderGuardRowInto(pillSlot, guard, row);
      desired.push(pillSlot.el);
      const confirm = ensureGuardConfirm(guard, row);
      if (confirm) {
        activeConfirms.add(confirm.key);
        desired.push(confirm.el);
      }
    }
    if (state.computerTip) desired.push(ensureTipBar(state.computerTip));
    // A card about this very use of the computer can be answered under the bar.
    const asks = state.items.find(
      ({ card }) => card?.cardType === "approval" && (card.voice || card.full),
    );
    const card = asks && ensureItemCard(asks);
    if (card) {
      activeItemCards.add(card.key);
      desired.push(card.el);
    }
    const others = { ...state, items: state.items.filter((item) => item !== asks) };
    if (others.items.length > 0) desired.push(ensureOthersBar(others));
  } else {
    const waiting = state.items.some((item) => item.waiting);
    if (!state.items.length && state.feedback) {
      renderStandaloneFeedbackInto(primaryPill, state.feedback);
      desired.push(primaryPill.el);
    } else if (
      state.items.length > 0 &&
      state.mode === "avatars" &&
      !hovering &&
      !waiting &&
      !state.feedback
    ) {
      renderAvatarsInto(primaryPill, state);
      desired.push(primaryPill.el);
    } else {
      const index = currentIndex(state.items);
      const item = state.items[index];
      if (item) {
        currentKey = item.key;
        renderFullInto(primaryPill, state, item, index);
        desired.push(primaryPill.el);
        const card = ensureItemCard(item);
        if (card) {
          activeItemCards.add(card.key);
          desired.push(card.el);
        } else if (state.items.length > 1) {
          if (!peekEl) {
            peekEl = document.createElement("div");
            peekEl.className = "peek";
            peekEl.setAttribute("aria-hidden", "true");
          }
          desired.push(peekEl);
        }
        if (state.feedback) {
          if (!feedbackEl) {
            feedbackEl = document.createElement("div");
            feedbackEl.className = "pill feedback";
          }
          feedbackEl.dataset.tone = state.feedback.tone;
          if (feedbackEl.textContent !== state.feedback.text)
            feedbackEl.textContent = state.feedback.text;
          desired.push(feedbackEl);
        }
      }
    }
  }

  if (state.voice) desired.push(renderIslandVoice(state.voice, send));
  else {
    const gone = dropIslandVoice();
    if (gone) animateExit.add(gone);
  }

  for (const [key, slot] of [...itemCardPool.entries()]) {
    if (!activeItemCards.has(key)) {
      animateExit.add(slot.el);
      itemCardPool.delete(key);
    }
  }
  for (const [key, slot] of [...guardConfirmPool.entries()]) {
    if (!activeConfirms.has(key)) {
      animateExit.add(slot.el);
      guardConfirmPool.delete(key);
    }
  }
  for (const [runId] of [...extraGuardPills.entries()]) {
    if (!activeExtraGuards.has(runId)) extraGuardPills.delete(runId);
  }
  if (tipSlot && !state.computerTip) {
    animateExit.add(tipSlot.el);
    tipSlot = undefined;
  }
  if (feedbackEl && (!state.feedback || !state.items.length || !!state.guard)) {
    animateExit.add(feedbackEl);
    feedbackEl = undefined;
  }

  syncChildren(host, desired, animateExit);
  flipped = false;

  const pillEl = primaryPill.el;
  const nextWidth = pillEl.isConnected ? pillEl.offsetWidth : 0;
  if (prevWidth > 0 && nextWidth > 0 && Math.abs(nextWidth - prevWidth) > 1 && !reducedMotion()) {
    const growing = nextWidth > prevWidth;
    if (growing) report(host);
    pillEl.style.width = `${prevWidth}px`;
    void pillEl.offsetWidth;
    pillEl.style.width = `${nextWidth}px`;
    let done = false;
    const finishMorph = () => {
      if (done) return;
      done = true;
      morphCleanup = undefined;
      pillEl.removeEventListener("transitionend", onEnd);
      clearTimeout(timer);
      pillEl.style.width = "";
      if (host.dataset.state === "visible") report(host);
    };
    const onEnd = (event: TransitionEvent) => {
      if (event.target === pillEl && event.propertyName === "width") finishMorph();
    };
    const timer = setTimeout(finishMorph, MORPH_FALLBACK_MS);
    pillEl.addEventListener("transitionend", onEnd);
    morphCleanup = () => {
      done = true;
      pillEl.removeEventListener("transitionend", onEnd);
      clearTimeout(timer);
      pillEl.style.width = "";
    };
  } else {
    report(host);
  }

  ticker ??= setInterval(updateLiveTimers, 1000);
}

ipcRenderer.on(LIVE_ISLAND_STATE, (_event, raw: unknown) => {
  if (raw === null || pointerDown) eraseCaption();
  if (raw === null) {
    state = undefined;
    arm();
    otherOffset = 0;
    othersExpanded = false;
    hovering = false;
    pointerDown = false;
    pendingRender = false;
    skipAskChoice.clear();
    const host = document.getElementById("host");
    resetDrag(host);
    clearTooltip();
    wheel = 0;
    clearInterval(ticker);
    ticker = undefined;
    if (!host) return;
    cancelHostExit();
    if (!host.childElementCount) {
      delete host.dataset.state;
      clearDomPools();
      reported = "";
      return;
    }
    host.dataset.state = "leaving";
    let finished = false;
    const finishExit = () => {
      if (finished) return;
      finished = true;
      hostExitCleanup = undefined;
      host.removeEventListener("animationend", onEnd);
      clearTimeout(timer);
      if (state) return;
      host.replaceChildren();
      delete host.dataset.state;
      clearDomPools();
      reported = "";
    };
    const onEnd = (event: AnimationEvent) => {
      if (event.target === host) finishExit();
    };
    const timer = setTimeout(finishExit, EXIT_FALLBACK_MS);
    host.addEventListener("animationend", onEnd);
    hostExitCleanup = () => {
      finished = true;
      host.removeEventListener("animationend", onEnd);
      clearTimeout(timer);
    };
    return;
  }
  const parsed = IslandStateSchema.safeParse(raw);
  if (!parsed.success) return;
  if (state?.mode !== parsed.data.mode) hovering = false;
  state = parsed.data;
  // A new approval or handoff comes to the front once; flipping away afterwards is kept.
  const waiting = state.items.filter((item) => item.waiting).map((item) => item.key);
  const fresh = waiting.find((key) => !announcedWaiting.has(key));
  if (fresh) currentKey = fresh;
  // And the one being talked about, once, when the talk turns to it.
  const spoken = state.items.find(
    ({ card }) => card?.cardType === "approval" && card.voice === true,
  )?.key;
  if (spoken && spoken !== spokenKey) currentKey = spoken;
  spokenKey = spoken;
  announcedWaiting = new Set(waiting);
  render();
});

function activeCardButtons():
  | { primary: ManagedButton; dismiss: ManagedButton; reviewOnly?: boolean }
  | undefined {
  if (!state) return undefined;
  if (state.guard) {
    for (const row of state.guard.rows) {
      if (!row.confirm) continue;
      const slot = guardConfirmPool.get(`confirm:${row.botId}:${row.confirm.requestId}`);
      if (slot?.el.isConnected) return { primary: slot.allowBtn, dismiss: slot.skipBtn };
    }
  }
  // Under the bar of a running computer task stands the card about it.
  const item = state.guard
    ? state.items.find(({ card }) => card?.cardType === "approval" && (card.voice || card.full))
    : state.items[currentIndex(state.items)];
  if (!item?.card) return undefined;
  const slot = itemCardPool.get(itemCardKey(item.card));
  if (!slot?.el.isConnected) return undefined;
  if (item.card.cardType === "approval") {
    const primary = slot.buttons.get(item.card.kind === "review" ? "review" : "allow");
    const dismiss = slot.buttons.get("deny");
    return primary && dismiss
      ? { primary, dismiss, reviewOnly: item.card.kind === "review" }
      : undefined;
  }
  const primary = slot.buttons.get("continue");
  const dismiss = slot.buttons.get("decline");
  return primary && dismiss ? { primary, dismiss, reviewOnly: false } : undefined;
}

window.addEventListener("DOMContentLoaded", () => {
  const host = document.getElementById("host");
  const releasePointer = () => {
    const active = dragState;
    dragState = undefined;
    if (dragRaf !== undefined) {
      cancelAnimationFrame(dragRaf);
      dragRaf = undefined;
    }
    if (active?.dragging) {
      send({ kind: "drag", phase: "end" });
      if (host) {
        try {
          host.releasePointerCapture(active.pointerId);
        } catch {
          // Capture may already have been released by the browser.
        }
      }
      delete document.body.dataset.dragging;
      if (host) report(host);
      if (suppressTimer !== undefined) clearTimeout(suppressTimer);
      suppressTimer = setTimeout(() => {
        suppressClick = false;
        suppressTimer = undefined;
      }, 0);
    }
    if (!pointerDown) return;
    pointerDown = false;
    if (pendingRender) queueMicrotask(render);
  };
  host?.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    pointerDown = true;
    if (
      event.target instanceof Element &&
      event.target.closest(".island-card") &&
      !event.target.closest("button")
    ) {
      send({ kind: "focus" });
    }
    if (
      event.target instanceof Element &&
      event.target.closest(".pill") &&
      !event.target.closest(
        ".pager, .guard-btn, .guard-cycle, .island-card, .tip-bar, button, input, label",
      )
    ) {
      dragState = {
        pointerId: event.pointerId,
        startX: event.screenX,
        startY: event.screenY,
        dragging: false,
      };
    }
  });
  window.addEventListener("pointermove", (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    if (!dragState.dragging) {
      if (
        Math.hypot(event.screenX - dragState.startX, event.screenY - dragState.startY) <
        DRAG_THRESHOLD
      )
        return;
      dragState.dragging = true;
      suppressClick = true;
      if (host) {
        try {
          host.setPointerCapture(dragState.pointerId);
        } catch {
          // Pointer may have ended before capture could attach.
        }
      }
      document.body.dataset.dragging = "true";
      clearTooltip();
      send({ kind: "drag", phase: "start" });
    }
    if (dragRaf === undefined) {
      dragRaf = requestAnimationFrame(() => {
        dragRaf = undefined;
        if (dragState?.dragging) send({ kind: "drag", phase: "move" });
      });
    }
  });
  window.addEventListener("pointerup", releasePointer);
  window.addEventListener("pointercancel", releasePointer);
  window.addEventListener("blur", releasePointer);
  window.addEventListener("keydown", (event) => {
    if (event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLInputElement &&
        !["checkbox", "radio", "button", "submit", "reset"].includes(target.type)) ||
      (target instanceof HTMLElement && target.isContentEditable)
    ) {
      return;
    }
    // A key held down is one press: it must not also be the second, confirming one.
    if (event.repeat && armed) {
      event.preventDefault();
      return;
    }
    const activeCard = activeCardButtons();
    if (activeCard) {
      const key = event.key;
      if (
        key === "Enter" ||
        (activeCard.reviewOnly && key === " ") ||
        (!activeCard.reviewOnly && (key === "y" || key === "Y"))
      ) {
        if (
          key === "Enter" &&
          (target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement)
        ) {
          return;
        }
        if (!activeCard.primary.el.disabled) {
          event.preventDefault();
          activeCard.primary.onClick();
        }
        return;
      }
      if (key === "Escape" || key === "n" || key === "N") {
        if (!activeCard.dismiss.el.disabled) {
          event.preventDefault();
          activeCard.dismiss.onClick();
        }
        return;
      }
    }
    if (event.key === "Escape" && state?.computerTip) {
      send({ kind: "dismissTip", tip: "computer" });
    }
  });
  // Resizing or showing a window under a stationary cursor can synthesize mouseenter.
  host?.addEventListener("pointermove", () => {
    if (hovering || dragState?.dragging || state?.guard || state?.mode !== "avatars") return;
    hovering = true;
    render();
  });
  host?.addEventListener("mouseleave", () => {
    if (dragState?.dragging) return;
    hovering = false;
    wheel = 0;
    lastWheel = -Infinity;
    if (!state?.guard && state?.mode === "avatars") render();
  });
  window.addEventListener("wheel", onWheel, { passive: true });
  ipcRenderer.send(LIVE_ISLAND_READY);
});
window.addEventListener("pagehide", () => {
  cancelHostExit();
  clearDomPools();
  resetDrag(document.getElementById("host"));
  if (ticker) clearInterval(ticker);
  ticker = undefined;
});

function onWheel(event: WheelEvent) {
  if (event.ctrlKey || dragState?.dragging || !state || state.items.length < 2) return;
  const mode = event.deltaMode;
  const delta =
    mac && Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  if (!delta) return;
  if (event.timeStamp - lastWheel >= WHEEL_IDLE_MS) {
    wheel = 0;
    wheelFlipped = false;
  }
  lastWheel = event.timeStamp;
  // On macOS the wheel stream continues through momentum after the fingers leave the trackpad.
  if (mac && wheelFlipped) return;
  if (wheel && Math.sign(wheel) !== Math.sign(delta)) wheel = 0;
  const unit =
    mode === WheelEvent.DOM_DELTA_LINE ? 16 : mode === WheelEvent.DOM_DELTA_PAGE ? WHEEL_STEP : 1;
  wheel += delta * unit;
  const now = performance.now();
  if (
    Math.abs(wheel) < (mac ? TRACKPAD_STEP : WHEEL_STEP) ||
    (!mac && now - lastFlip < FLIP_GAP_MS)
  )
    return;
  flip(wheel > 0 ? 1 : -1);
  wheel = 0;
  wheelFlipped = true;
  lastFlip = now;
}

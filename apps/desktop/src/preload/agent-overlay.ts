import { ipcRenderer } from "electron";
import {
  AGENT_OVERLAY_PERSON,
  AGENT_OVERLAY_STATE,
  AgentOverlayPersonSchema,
  type AgentOverlayState,
  AgentOverlayStateSchema,
} from "../shared/agent-overlay.ts";
import { face } from "./avatar-face.ts";

// Agent overlay page: the glow, the Bot's cursor and its avatar in the corner of a window a Bot
// operates. It lies over the app's own buttons, so nothing here takes a click; every control
// (stop, take over, resume, confirmations) lives on Live Island. The page has no script (CSP default-src 'none'); this sandboxed
// preload draws with DOM APIs and textContent only.

/** With the Bot's cursor or the person's mouse this close, the avatar is out of sight. */
const CLEARANCE_PX = 160;
/** It comes back this long after both have left. */
const RETURN_MS = 700;
/** After this long at one point the cursor shows that the Bot is reading or thinking. */
const RESTING_MS = 600;
const SVG = "http://www.w3.org/2000/svg";

let state: AgentOverlayState | undefined;
let layer: HTMLDivElement | undefined;
let arrow: HTMLDivElement | undefined;
let spot: HTMLSpanElement | undefined;
let tag: HTMLSpanElement | undefined;
/** The avatar the tag shows, so it is drawn again only when it changes. */
let tagged = "";
let lastPoint: { x: number; y: number } | undefined;
/** The step the last ring was for; 0 is a cursor that only set out so far. */
let lastSeq = 0;
let ring: "a" | "b" = "a";
/** The person's own mouse over this window. */
let person: { x: number; y: number } | undefined;
let away = false;
let returning: ReturnType<typeof setTimeout> | undefined;
let resting: ReturnType<typeof setTimeout> | undefined;
let lastMode: AgentOverlayState["mode"] | undefined;

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Keep one persistent `.agent-cursor` node attached to `#root` for the life of the page:
// recreating or detaching it on each render drops its previous transform, so the CSS
// `transition: transform` never runs and the Bot's cursor jumps instead of gliding.
function ensureCursor() {
  if (arrow && spot) return { arrow, spot };
  const node = document.createElement("div");
  node.className = "agent-cursor";
  node.setAttribute("aria-hidden", "true");
  node.hidden = true;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", "M3 2l7.5 19 2.6-7.9L21 10.5z");
  svg.append(path);
  const ringEl = document.createElement("span");
  ringEl.className = "agent-ring";
  tag = document.createElement("span");
  tag.className = "agent-tag";
  node.append(svg, tag, ringEl);
  arrow = node;
  spot = ringEl;
  return { arrow: node, spot: ringEl };
}

function ensureLayout(root: HTMLElement) {
  if (layer && arrow) return layer;
  const container = document.createElement("div");
  // Pass `#root`'s border radius through so `.agent-glow`'s `border-radius: inherit` keeps it.
  container.style.borderRadius = "inherit";
  const { arrow: node } = ensureCursor();
  root.append(container, node);
  layer = container;
  return container;
}

/** Whose cursor it is, for when several Bots are at work. */
function updateTag(avatar: AgentOverlayState["avatar"]) {
  const key = JSON.stringify(avatar);
  if (!tag || key === tagged) return;
  tagged = key;
  tag.replaceChildren(face(avatar));
}

/** Any new state ends the rest; it begins again when nothing follows while the Bot works. */
function rest(node: HTMLElement, current: AgentOverlayState) {
  clearTimeout(resting);
  delete node.dataset.resting;
  if (current.mode !== "foreground" && current.mode !== "background") return;
  resting = setTimeout(() => {
    node.dataset.resting = "";
  }, RESTING_MS);
}

function updateCursor(current: AgentOverlayState) {
  const { arrow: node, spot: ringEl } = ensureCursor();
  updateTag(current.avatar);
  const pointer = current.pointer;
  const moved = pointer?.x !== lastPoint?.x || pointer?.y !== lastPoint?.y;
  if (moved || pointer?.seq !== lastSeq || current.mode !== lastMode) rest(node, current);
  lastMode = current.mode;
  if (!pointer || current.mode === "paused") {
    node.hidden = true;
    delete ringEl.dataset.on;
    lastPoint = undefined;
    return;
  }
  const transform = `translate(${pointer.x - 3}px, ${pointer.y - 2}px)`;
  const ms = reducedMotion() ? 0 : pointer.glideMs;
  if (node.hidden) {
    // Showing for the first time or after being hidden: place immediately with no glide.
    node.style.transition = "none";
    node.hidden = false;
    node.style.transform = transform;
    void node.offsetWidth;
    node.style.transition = "";
    lastPoint = { x: pointer.x, y: pointer.y };
  } else if (!lastPoint || pointer.x !== lastPoint.x || pointer.y !== lastPoint.y) {
    node.style.transitionDuration = `${ms}ms`;
    node.style.transform = transform;
    lastPoint = { x: pointer.x, y: pointer.y };
  }
  // A fresh click or typing point replays the ring on arrival; alternating names restarts it.
  if (pointer.seq !== lastSeq) {
    lastSeq = pointer.seq;
    if (pointer.kind !== "scroll") {
      ring = ring === "a" ? "b" : "a";
      ringEl.style.animationDelay = `${ms}ms`;
      ringEl.dataset.on = ring;
    }
  }
}

/** Who is at work here: the Bot's avatar, a sign and no control. */
function sign(current: AgentOverlayState) {
  const node = document.createElement("div");
  node.className = "agent-pill";
  // Over another app's window there is nothing in this page to blur: use the opaque glass fill.
  node.dataset.solid = "";
  node.dataset.state = current.mode;
  node.setAttribute("aria-hidden", "true");
  const avatar = face(current.avatar);
  avatar.className = "agent-face";
  node.append(avatar);
  return node;
}

/** Hides the avatar while either pointer is near it; it returns a moment after they left. */
function makeRoom() {
  const dock = document.querySelector<HTMLElement>(".agent-dock");
  if (!dock) return;
  const rect = dock.getBoundingClientRect();
  const near = (point: { x: number; y: number } | undefined) =>
    !!point &&
    Math.hypot(
      Math.max(rect.left - point.x, 0, point.x - rect.right),
      Math.max(rect.top - point.y, 0, point.y - rect.bottom),
    ) < CLEARANCE_PX;
  if (near(person) || near(state?.pointer)) {
    clearTimeout(returning);
    returning = undefined;
    away = true;
    dock.dataset.away = "";
  } else if (away) {
    returning ??= setTimeout(() => {
      returning = undefined;
      away = false;
      const now = document.querySelector<HTMLElement>(".agent-dock");
      if (now) delete now.dataset.away;
    }, RETURN_MS);
  }
}

function render() {
  const root = document.getElementById("root");
  if (!root || !state) return;
  const current = state;
  document.documentElement.dataset.theme = current.theme;
  const host = ensureLayout(root);
  const glow = document.createElement("div");
  glow.className = "agent-glow";
  glow.dataset.state =
    current.mode === "foreground" || current.mode === "background" ? "working" : current.mode;
  glow.setAttribute("aria-hidden", "true");
  const parts: Node[] = [glow];
  // While the user has taken over, leave the window unobstructed.
  if (current.mode !== "paused") {
    const dock = document.createElement("div");
    dock.className = "agent-dock";
    if (away) dock.dataset.away = "";
    dock.append(sign(current));
    parts.push(dock);
  }
  host.replaceChildren(...parts);
  updateCursor(current);
  makeRoom();
}

ipcRenderer.on(AGENT_OVERLAY_STATE, (_event, raw: unknown) => {
  const parsed = AgentOverlayStateSchema.safeParse(raw);
  if (!parsed.success) return;
  state = parsed.data;
  render();
});

ipcRenderer.on(AGENT_OVERLAY_PERSON, (_event, raw: unknown) => {
  const parsed = AgentOverlayPersonSchema.safeParse(raw);
  if (!parsed.success) return;
  person = parsed.data ?? undefined;
  makeRoom();
});

window.addEventListener("DOMContentLoaded", render);

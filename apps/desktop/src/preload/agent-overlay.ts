import { ipcRenderer } from "electron";
import {
  AGENT_OVERLAY_ACTION,
  AGENT_OVERLAY_HOVER,
  AGENT_OVERLAY_STATE,
  type AgentOverlayState,
  AgentOverlayStateSchema,
} from "../shared/agent-overlay.ts";
import { face } from "./avatar-face.ts";

// Agent overlay page: the glow, the Bot's cursor and the compact corner stop pill over a window
// a Bot operates. Full controls (take over, resume, confirmations) live exclusively on Live Island;
// this corner pill never expands. The page has no script (CSP default-src 'none'); this sandboxed
// preload draws with DOM APIs and textContent only.

/** Within this distance of the pill the Bot is working there: the pill fades and lets clicks by. */
const PILL_CLEARANCE_PX = 160;
const SVG = "http://www.w3.org/2000/svg";

let state: AgentOverlayState | undefined;
let lastSeq: number | undefined;
let ring: "a" | "b" = "a";
let overPill = false;

const send = (action: Record<string, unknown>) => ipcRenderer.send(AGENT_OVERLAY_ACTION, action);

function cursor(current: AgentOverlayState) {
  const pointer = current.pointer;
  if (!pointer || current.mode === "paused") return undefined;
  const node = document.createElement("div");
  node.className = "agent-cursor";
  node.setAttribute("aria-hidden", "true");
  node.style.transform = `translate(${pointer.x - 3}px, ${pointer.y - 2}px)`;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", "M3 2l7.5 19 2.6-7.9L21 10.5z");
  svg.append(path);
  const spot = document.createElement("span");
  spot.className = "agent-ring";
  // A fresh click or typing point replays the ring; alternating names restarts the animation.
  if (pointer.seq !== lastSeq && pointer.kind !== "scroll") {
    ring = ring === "a" ? "b" : "a";
    spot.dataset.on = ring;
  }
  lastSeq = pointer.seq;
  node.append(svg, spot);
  return node;
}

/** Compact corner pill: avatar + small stop button only (never expands). */
function pill(current: AgentOverlayState) {
  const node = document.createElement("div");
  node.className = "agent-pill";
  // Over another app's window there is nothing in this page to blur: use the opaque glass fill.
  node.dataset.solid = "";
  node.dataset.state = current.mode;
  node.setAttribute("role", "toolbar");
  node.setAttribute("aria-label", current.labels.label);
  const avatar = face(current.avatar);
  avatar.className = "agent-face";
  const stop = document.createElement("button");
  stop.type = "button";
  stop.className = "agent-stop-icon";
  stop.title = current.labels.stop;
  stop.setAttribute("aria-label", current.labels.stop);
  stop.addEventListener("click", () => send({ kind: "stop", botId: current.botId }));
  node.append(avatar, stop);
  return node;
}

/** The pill fades and stops taking clicks while the Bot works next to it. */
function crowded(current: AgentOverlayState, dock: HTMLElement) {
  const pointer = current.pointer;
  if (!pointer || (current.mode !== "foreground" && current.mode !== "background")) return false;
  const rect = dock.getBoundingClientRect();
  const dx = Math.max(rect.left - pointer.x, 0, pointer.x - rect.right);
  const dy = Math.max(rect.top - pointer.y, 0, pointer.y - rect.bottom);
  return Math.hypot(dx, dy) < PILL_CLEARANCE_PX;
}

function render() {
  const root = document.getElementById("root");
  if (!root || !state) return;
  const current = state;
  document.documentElement.dataset.theme = current.theme;
  const glow = document.createElement("div");
  glow.className = "agent-glow";
  glow.dataset.state =
    current.mode === "foreground" || current.mode === "background" ? "working" : current.mode;
  glow.setAttribute("aria-hidden", "true");
  const parts: Node[] = [glow];
  const arrow = cursor(current);
  if (arrow) parts.push(arrow);
  let dock: HTMLDivElement | undefined;
  // While the user has taken over, leave the window unobstructed; Live Island carries Resume/Stop.
  if (current.mode !== "paused") {
    dock = document.createElement("div");
    dock.className = "agent-dock";
    dock.append(pill(current));
    parts.push(dock);
  }
  root.replaceChildren(...parts);
  if (dock && crowded(current, dock)) dock.dataset.faded = "";
}

/** Clicks reach the pill only while the pointer is over it (and it is not faded). */
function trackPointer(event: MouseEvent) {
  const dock = document.querySelector<HTMLElement>(".agent-dock");
  const target = document.elementFromPoint(event.clientX, event.clientY);
  const inside = !!dock && !dock.hasAttribute("data-faded") && !!target && dock.contains(target);
  if (inside !== overPill) {
    overPill = inside;
    ipcRenderer.send(AGENT_OVERLAY_HOVER, inside);
  }
}

ipcRenderer.on(AGENT_OVERLAY_STATE, (_event, raw: unknown) => {
  const parsed = AgentOverlayStateSchema.safeParse(raw);
  if (!parsed.success) return;
  state = parsed.data;
  render();
});

window.addEventListener("DOMContentLoaded", () => {
  document.addEventListener("mousemove", trackPointer);
  document.addEventListener("mouseleave", () => {
    if (overPill) {
      overPill = false;
      ipcRenderer.send(AGENT_OVERLAY_HOVER, false);
    }
  });
  render();
});

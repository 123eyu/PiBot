// The Bot at work in the user's own tab: an edge glow, the Bot's cursor where it acts, a corner
// pill with Take over and Stop, and a shield that keeps the person's clicks, scrolling and typing
// off the page while the Bot works there (two hands on one page undo each other). It lives in a
// closed shadow root on <html> (outside <body>), so the page's scripts cannot reach into it, the
// snapshot and body text the Bot reads never include it, and the background hides it for the
// instant a screenshot is taken. A shield that outlived its Bot would lock the person out of
// their own page, so it goes as soon as the run ends, stops or fails, the person takes over, or
// the background stops confirming it (see `holdLease`).

import { keepInputOff } from "./agent-shield.ts";
import { guardFileChooserWhile, releaseFileChooser } from "./file-chooser-guard.ts";

/** Within this distance of the pill the Bot is working there: the pill fades and lets clicks by. */
const CLEARANCE_PX = 160;
const HOST_TAG = "pibot-agent-overlay";
/** How often the page asks the background whether its Bot still works here. */
const LEASE_MS = 3_000;
/** How long a click on the shielded page shows the pill's text and buttons. */
const NUDGE_MS = 3_000;

type Lang = "zh" | "en";
const TEXT = {
  zh: {
    working: (bot: string, step: number) =>
      step ? `${bot} 正在操作这个页面 · 第 ${step} 步` : `${bot} 正在操作这个页面`,
    stop: "停止",
    stopping: "正在停止…",
    takeOver: "接管",
    takeOverTitle: (bot: string) => `接管这个页面：${bot} 暂停用它，你交还后继续`,
    youControl: (bot: string) => `你在操作 · 交还给 ${bot}`,
    youControlTitle: "你正在接管。Bot 暂停用浏览器，交还后继续。",
    handBack: "交还",
    label: (bot: string) => `${bot}的控制条`,
    bot: "Bot",
  },
  en: {
    working: (bot: string, step: number) =>
      step ? `${bot} is working on this page · step ${step}` : `${bot} is working on this page`,
    stop: "Stop",
    stopping: "Stopping…",
    takeOver: "Take over",
    takeOverTitle: (bot: string) =>
      `Take over this page: ${bot} pauses here and continues when you hand it back`,
    youControl: (bot: string) => `You're in control · Hand back to ${bot}`,
    youControlTitle:
      "You're in control. The Bot pauses the browser and continues when you hand back.",
    handBack: "Hand back",
    label: (bot: string) => `${bot}'s controls`,
    bot: "Bot",
  },
} as const;
// Pi Bot sends its own language; an older Pi Bot does not, and then the browser's UI language
// (what a content script's navigator.language is) decides.
const browserLang: Lang = /^zh\b/i.test(navigator.language) ? "zh" : "en";

// The extension has no theme tokens of its own; these mirror Pi Bot's overlay colours (dark
// glass pill in both themes, a blue glow lighter on dark pages).
const STYLE = `
:host{all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:block}
:host([hidden]){display:none}
*{box-sizing:border-box}
.shield{position:fixed;inset:0;pointer-events:auto;cursor:default;touch-action:none}
.glow{position:fixed;inset:0;pointer-events:none;--glow:#1084fe;
  box-shadow:inset 0 0 0 3px color-mix(in srgb,var(--glow) 92%,transparent),
    inset 0 0 22px 4px color-mix(in srgb,var(--glow) 58%,transparent),
    inset 0 0 64px 10px color-mix(in srgb,var(--glow) 24%,transparent);
  animation:breathe 2.6s ease-in-out infinite}
@media (prefers-color-scheme:dark){.glow{--glow:#5aa9ff}}
@keyframes breathe{50%{opacity:.82}}
.cursor{position:fixed;left:0;top:0;width:22px;height:22px;pointer-events:none;
  transition:transform 380ms cubic-bezier(.2,.8,.2,1);filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))}
.cursor svg{width:22px;height:22px;display:block}
.cursor path{fill:#0a0a0a;stroke:#fff;stroke-width:1.6;stroke-linejoin:round}
.ring{position:absolute;left:-13px;top:-14px;width:30px;height:30px;border-radius:50%;
  border:2px solid #1084fe;opacity:0}
.ring[data-on="a"]{animation:ring-a 700ms ease-out}
.ring[data-on="b"]{animation:ring-b 700ms ease-out}
@keyframes ring-a{from{opacity:.9;transform:scale(.5)}to{opacity:0;transform:scale(1.5)}}
@keyframes ring-b{from{opacity:.9;transform:scale(.5)}to{opacity:0;transform:scale(1.5)}}
.layers{display:contents}
.dock{position:fixed;right:16px;bottom:16px;transition:opacity 180ms ease}
.dock[data-faded]{opacity:.18}
.pill{pointer-events:auto;display:flex;align-items:center;gap:8px;height:40px;padding:0 6px 0 6px;
  border-radius:999px;background:rgba(10,10,10,.86);color:#fff;
  border:1px solid rgba(255,255,255,.14);box-shadow:0 8px 28px rgba(0,0,0,.28);
  backdrop-filter:blur(18px) saturate(1.4);-webkit-backdrop-filter:blur(18px) saturate(1.4);
  font:500 13px/1 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  white-space:nowrap;cursor:default;user-select:none}
.dock[data-faded] .pill{pointer-events:none}
.face{width:28px;height:28px;border-radius:50%;background:#9159fe;color:#fff;display:grid;
  place-items:center;font-weight:600;font-size:13px;flex:none}
.dot{width:7px;height:7px;border-radius:50%;background:#3ddc84;flex:none;animation:pulse 1.6s ease-in-out infinite}
.dot[data-paused]{background:#a1a1aa;animation:none}
@keyframes pulse{50%{opacity:.35}}
.step{font-variant-numeric:tabular-nums;opacity:.8}
.text{max-width:min(420px,60vw);overflow:hidden;text-overflow:ellipsis}
button{all:unset;cursor:pointer;flex:none}
.stop-icon{width:28px;height:28px;border-radius:50%;background:#e5484d;display:grid;place-items:center}
.stop-icon::before{content:"";width:9px;height:9px;border-radius:2px;background:#fff}
.stop{height:28px;padding:0 12px;border-radius:999px;background:#e5484d;color:#fff;font-weight:600}
.take-icon{width:28px;height:28px;border-radius:50%;background:rgba(255,255,255,.16);display:grid;place-items:center}
.take-icon svg{width:14px;height:14px;display:block}
.take-icon path{fill:#fff}
.take{height:28px;padding:0 12px;border-radius:999px;background:rgba(255,255,255,.16);color:#fff;font-weight:600}
.back{height:28px;padding:0 12px;border-radius:999px;background:#1084fe;color:#fff;font-weight:600}
button:focus-visible{outline:2px solid #5aa9ff;outline-offset:2px}
button[disabled]{opacity:.6;cursor:default}
@media (prefers-reduced-motion:reduce){.glow,.dot,.ring[data-on="a"],.ring[data-on="b"]{animation:none}.cursor{transition:none}}
`;

type Point = { x: number; y: number; kind: "click" | "type" | "scroll" };
type State = {
  botId: string;
  botName: string;
  step: number;
  lang: Lang;
  /** The person has the page; the Bot waits for the hand-back. */
  takenOver: boolean;
};

let host: HTMLElement | undefined;
let root: ShadowRoot | undefined;
/** The glow, cursor and shield, redrawn freely. */
let layers: HTMLElement | undefined;
/**
 * The pill's corner, kept across redraws: the Bot's cursor moves often, and a pill rebuilt
 * between the person's press and release would swallow their click on Take over or Stop.
 */
let dock: HTMLElement | undefined;
let dockKey = "";
let state: State | undefined;
let point: Point | undefined;
let fresh = false;
let ring: "a" | "b" = "a";
let hovering = false;
let stopping = false;
let nudgeUntil = 0;
let nudgeTimer: ReturnType<typeof setTimeout> | undefined;
let lease: ReturnType<typeof setInterval> | undefined;

/** The page is the Bot's right now: the person's input stays off it. */
const shielded = () => !!state && !state.takenOver && !stopping;
guardFileChooserWhile(shielded);
keepInputOff({ active: shielded, own: (node) => node === host });

function ensureHost() {
  if (host?.isConnected && root && layers && dock) return { layers, dock };
  host = document.createElement(HOST_TAG);
  root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = STYLE;
  layers = document.createElement("div");
  layers.className = "layers";
  dock = document.createElement("div");
  dock.className = "dock";
  dockKey = "";
  root.append(style, layers, dock);
  document.documentElement.append(host);
  return { layers, dock };
}

function teardown() {
  state = undefined;
  point = undefined;
  stopping = false;
  hovering = false;
  nudgeUntil = 0;
  clearTimeout(nudgeTimer);
  clearInterval(lease);
  lease = undefined;
  host?.remove();
  host = undefined;
  root = undefined;
  layers = undefined;
  dock = undefined;
  dockKey = "";
}

/**
 * The background confirms every few seconds that this page's Bot still works here. No answer
 * (the worker restarted and forgot it, Pi Bot went away, the extension was updated or removed)
 * takes the overlay and its shield down.
 */
function holdLease() {
  if (lease) return;
  lease = setInterval(() => {
    const botId = state?.botId;
    if (!botId) return;
    let reply: Promise<unknown>;
    try {
      reply = chrome.runtime.sendMessage({ type: "overlay_alive", botId });
    } catch {
      // The extension was reloaded: this copy of the script can never hear from it again.
      teardown();
      return;
    }
    void reply.then(
      (value) => {
        if (state?.botId === botId && (value as { alive?: unknown } | undefined)?.alive !== true)
          teardown();
      },
      () => {
        // No worker answered at all; the same as "not here any more".
        if (state?.botId === botId) teardown();
      },
    );
  }, LEASE_MS);
}

function button(label: string, className: string, onClick: () => void, title?: string) {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  if (label) node.textContent = label;
  if (title) {
    node.title = title;
    if (!label) node.setAttribute("aria-label", title);
  }
  node.disabled = stopping;
  node.addEventListener("click", (event) => {
    // A page cannot reach into the closed root, but only a real click acts for the person.
    if (!event.isTrusted) return;
    onClick();
  });
  return node;
}

function arrow() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M3 2l7.5 19 2.6-7.9L21 10.5z");
  svg.append(path);
  return svg;
}

function stop() {
  if (!state || stopping) return;
  // The shield goes with the click: the Bot does nothing more here.
  stopping = true;
  render();
  void chrome.runtime.sendMessage({ type: "agent_stop", botId: state.botId }).catch(() => {
    // The worker restarted; the toolbar's Stop still works.
    stopping = false;
    render();
  });
}

/** The person takes the page (`on`) or hands it back to the Bot. */
function takeOver(on: boolean) {
  if (!state || stopping || state.takenOver === on) return;
  // At once, before the background answers: the person's next click must already land.
  state.takenOver = on;
  if (on) {
    releaseFileChooser();
    point = undefined;
  }
  render();
  void chrome.runtime.sendMessage({ type: "agent_takeover", botId: state.botId, on }).then(
    (value) => {
      // Refused: the Bot no longer works here (the run ended meanwhile).
      if ((value as { ok?: unknown } | undefined)?.ok !== true) teardown();
    },
    () => {
      // The worker is gone and the Bot's run with it; nothing is left to pause or resume.
      teardown();
    },
  );
}

function nudge() {
  nudgeUntil = Date.now() + NUDGE_MS;
  clearTimeout(nudgeTimer);
  nudgeTimer = setTimeout(() => render(), NUDGE_MS + 20);
  render();
}

function shieldElement() {
  const shield = document.createElement("div");
  shield.className = "shield";
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  // Pointer, wheel, touch and drops stop here: nothing reaches the page, focus stays where the
  // Bot left it, and a dropped file does not open in the tab.
  for (const type of [
    "pointerdown",
    "pointerup",
    "mousedown",
    "mouseup",
    "click",
    "dblclick",
    "auxclick",
    "contextmenu",
    "wheel",
    "touchstart",
    "touchmove",
    "dragenter",
    "dragover",
    "drop",
  ])
    shield.addEventListener(type, swallow, { passive: false });
  // A click on the busy page shows how to take it over.
  shield.addEventListener("mousedown", (event) => {
    if (event.isTrusted) nudge();
  });
  return shield;
}

function render() {
  if (!state) return;
  const shown = ensureHost();
  const taken = state.takenOver;
  const parts: Node[] = [];
  if (shielded()) parts.push(shieldElement());
  if (!taken) {
    const glow = document.createElement("div");
    glow.className = "glow";
    parts.push(glow);
  }
  if (point && !taken) {
    const cursor = document.createElement("div");
    cursor.className = "cursor";
    cursor.style.transform = `translate(${point.x - 3}px, ${point.y - 2}px)`;
    const spot = document.createElement("span");
    spot.className = "ring";
    if (fresh && point.kind !== "scroll") {
      ring = ring === "a" ? "b" : "a";
      spot.dataset.on = ring;
    }
    fresh = false;
    cursor.append(arrow(), spot);
    parts.push(cursor);
  }
  shown.layers.replaceChildren(...parts);
  const expanded = hovering || Date.now() < nudgeUntil;
  const mode = taken ? "taken" : stopping ? "stopping" : expanded ? "expanded" : "compact";
  const key = JSON.stringify([mode, state.botName, state.step, state.lang]);
  if (key !== dockKey) {
    dockKey = key;
    shown.dock.replaceChildren(pillOf(state, mode));
  }
  delete shown.dock.dataset.faded;
  if (point && mode === "compact") {
    const box = shown.dock.getBoundingClientRect();
    const dx = Math.max(box.left - point.x, 0, point.x - box.right);
    const dy = Math.max(box.top - point.y, 0, point.y - box.bottom);
    if (Math.hypot(dx, dy) < CLEARANCE_PX) shown.dock.dataset.faded = "";
  }
}

function pillOf(current: State, mode: "taken" | "stopping" | "expanded" | "compact") {
  const text = TEXT[current.lang];
  const name = current.botName || text.bot;
  const pill = document.createElement("div");
  pill.className = "pill";
  pill.setAttribute("role", "toolbar");
  pill.setAttribute("aria-label", text.label(name));
  pill.addEventListener("mouseenter", () => {
    if (hovering) return;
    hovering = true;
    render();
  });
  pill.addEventListener("mouseleave", () => {
    if (!hovering) return;
    hovering = false;
    render();
  });
  const face = document.createElement("span");
  face.className = "face";
  face.textContent = Array.from(name)[0] ?? "B";
  const dot = document.createElement("span");
  dot.className = "dot";
  if (mode === "taken") dot.dataset.paused = "";
  pill.append(face, dot);
  const label = (value: string, title?: string) => {
    const node = document.createElement("span");
    node.className = "text";
    node.textContent = value;
    if (title) node.title = title;
    return node;
  };
  if (mode === "taken") {
    // Always spelled out: the person must see how to give the page back.
    pill.append(
      label(text.youControl(name), text.youControlTitle),
      button(text.handBack, "back", () => takeOver(false)),
      button("", "stop-icon", stop, text.stop),
    );
  } else if (mode === "stopping") {
    pill.append(label(text.working(name, current.step)), button(text.stopping, "stop", stop));
  } else if (mode === "expanded") {
    pill.append(
      label(text.working(name, current.step)),
      button(text.takeOver, "take", () => takeOver(true), text.takeOverTitle(name)),
      button(text.stop, "stop", stop),
    );
  } else {
    if (current.step) {
      const step = document.createElement("span");
      step.className = "step";
      step.textContent = String(current.step);
      pill.append(step);
    }
    const take = button("", "take-icon", () => takeOver(true), text.takeOverTitle(name));
    take.append(arrow());
    pill.append(take, button("", "stop-icon", stop, text.stop));
  }
  return pill;
}

/** The background's word: draw for a Bot, take it down, or step out for a screenshot. */
export async function overlayMessage(message: Record<string, unknown>) {
  if (typeof message.hidden === "boolean") {
    if (host) host.hidden = message.hidden;
    // Answer once the change has been painted, so the capture after it is clean. A covered or
    // background window paints no frames, so the wait is bounded instead of hanging the capture.
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 200);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          clearTimeout(timer);
          resolve(undefined);
        }),
      );
    });
    return {};
  }
  if (message.on !== true) {
    teardown();
    return {};
  }
  const botId = String(message.botId ?? "");
  if (state?.botId !== botId) {
    point = undefined;
    stopping = false;
  }
  // The toolbar's Stop is the same as the pill's.
  if (message.stopping === true) stopping = true;
  state = {
    botId,
    botName: String(message.botName ?? "").slice(0, 200),
    step: Number(message.step) || 0,
    lang: message.lang === "zh" || message.lang === "en" ? message.lang : browserLang,
    takenOver: message.takenOver === true,
  };
  if (state.takenOver) point = undefined;
  holdLease();
  render();
  return {};
}

/** Where the Bot is about to act, in viewport pixels; nothing is drawn without a Bot at work. */
export function overlayPoint(element: Element | undefined, kind: Point["kind"]) {
  if (!state || state.takenOver) return;
  if (kind === "scroll" || !element) {
    point = { x: innerWidth / 2, y: innerHeight / 2, kind };
  } else {
    const box = element.getBoundingClientRect();
    if (!box.width && !box.height) return;
    point =
      kind === "type"
        ? { x: box.left + Math.min(24, box.width / 2), y: box.top + box.height / 2, kind }
        : { x: box.left + box.width / 2, y: box.top + box.height / 2, kind };
  }
  fresh = true;
  render();
}

/** The overlay's host element, which the page reading skips. */
export function isOverlayHost(element: Element) {
  return element.localName === HOST_TAG;
}

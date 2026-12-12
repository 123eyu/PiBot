// The Bot at work in the user's own tab: an edge glow, the Bot's cursor where it acts and a
// corner pill with Stop. It lives in a closed shadow root on <html> (outside <body>), so the
// page's scripts cannot reach into it, the snapshot and body text the Bot reads never include
// it, and the background hides it for the instant a screenshot is taken.

/** Within this distance of the pill the Bot is working there: the pill fades and lets clicks by. */
const CLEARANCE_PX = 160;
const HOST_TAG = "pibot-agent-overlay";

// In a content script navigator.language is the browser's UI language, the same one the toolbar uses.
const zh = /^zh\b/i.test(navigator.language);
const text = zh
  ? {
      working: (bot: string, step: number) =>
        step ? `${bot} 正在操作这个页面 · 第 ${step} 步` : `${bot} 正在操作这个页面`,
      stop: "停止",
      stopping: "正在停止…",
      label: (bot: string) => `${bot}的控制条`,
      bot: "Bot",
    }
  : {
      working: (bot: string, step: number) =>
        step ? `${bot} is working on this page · step ${step}` : `${bot} is working on this page`,
      stop: "Stop",
      stopping: "Stopping…",
      label: (bot: string) => `${bot}'s controls`,
      bot: "Bot",
    };

// The extension has no theme tokens of its own; these mirror Pi Bot's overlay colours (dark
// glass pill in both themes, a blue glow lighter on dark pages).
const STYLE = `
:host{all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:block}
:host([hidden]){display:none}
*{box-sizing:border-box}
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
@keyframes pulse{50%{opacity:.35}}
.step{font-variant-numeric:tabular-nums;opacity:.8}
.text{max-width:min(420px,60vw);overflow:hidden;text-overflow:ellipsis}
button{all:unset;cursor:pointer;flex:none}
.stop-icon{width:28px;height:28px;border-radius:50%;background:#e5484d;display:grid;place-items:center}
.stop-icon::before{content:"";width:9px;height:9px;border-radius:2px;background:#fff}
.stop{height:28px;padding:0 12px;border-radius:999px;background:#e5484d;color:#fff;font-weight:600}
button:focus-visible{outline:2px solid #5aa9ff;outline-offset:2px}
button[disabled]{opacity:.6;cursor:default}
@media (prefers-reduced-motion:reduce){.glow,.dot,.ring[data-on="a"],.ring[data-on="b"]{animation:none}.cursor{transition:none}}
`;

type Point = { x: number; y: number; kind: "click" | "type" | "scroll" };
type State = { botId: string; botName: string; step: number };

let host: HTMLElement | undefined;
let root: ShadowRoot | undefined;
let state: State | undefined;
let point: Point | undefined;
let fresh = false;
let ring: "a" | "b" = "a";
let hovering = false;
let stopping = false;

function ensureHost() {
  if (host?.isConnected && root) return root;
  host = document.createElement(HOST_TAG);
  root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = STYLE;
  root.append(style);
  document.documentElement.append(host);
  return root;
}

function button(label: string, className: string, onClick: () => void, title?: string) {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  if (title) {
    node.title = title;
    node.setAttribute("aria-label", title);
  } else node.textContent = label;
  node.disabled = stopping;
  node.addEventListener("click", (event) => {
    // A page cannot reach into the closed root, but only a real click stops the Bot.
    if (!event.isTrusted) return;
    onClick();
  });
  return node;
}

function stop() {
  if (!state || stopping) return;
  stopping = true;
  render();
  void chrome.runtime.sendMessage({ type: "agent_stop", botId: state.botId }).catch(() => {
    // The worker restarted; the toolbar's Stop still works.
    stopping = false;
    render();
  });
}

function render() {
  if (!state) return;
  const shadow = ensureHost();
  const name = state.botName || text.bot;
  const glow = document.createElement("div");
  glow.className = "glow";
  const parts: Node[] = [glow];
  if (point) {
    const cursor = document.createElement("div");
    cursor.className = "cursor";
    cursor.style.transform = `translate(${point.x - 3}px, ${point.y - 2}px)`;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M3 2l7.5 19 2.6-7.9L21 10.5z");
    svg.append(path);
    const spot = document.createElement("span");
    spot.className = "ring";
    if (fresh && point.kind !== "scroll") {
      ring = ring === "a" ? "b" : "a";
      spot.dataset.on = ring;
    }
    fresh = false;
    cursor.append(svg, spot);
    parts.push(cursor);
  }
  const dock = document.createElement("div");
  dock.className = "dock";
  const pill = document.createElement("div");
  pill.className = "pill";
  pill.setAttribute("role", "toolbar");
  pill.setAttribute("aria-label", text.label(name));
  pill.addEventListener("mouseenter", () => {
    hovering = true;
    render();
  });
  pill.addEventListener("mouseleave", () => {
    hovering = false;
    render();
  });
  const face = document.createElement("span");
  face.className = "face";
  face.textContent = Array.from(name)[0] ?? "B";
  const dot = document.createElement("span");
  dot.className = "dot";
  pill.append(face, dot);
  if (hovering || stopping) {
    const label = document.createElement("span");
    label.className = "text";
    label.textContent = text.working(name, state.step);
    pill.append(label, button(stopping ? text.stopping : text.stop, "stop", stop));
  } else {
    if (state.step) {
      const step = document.createElement("span");
      step.className = "step";
      step.textContent = String(state.step);
      pill.append(step);
    }
    pill.append(button("", "stop-icon", stop, text.stop));
  }
  dock.append(pill);
  parts.push(dock);
  shadow.replaceChildren(shadow.firstChild as Node, ...parts);
  if (point && !hovering && !stopping) {
    const box = dock.getBoundingClientRect();
    const dx = Math.max(box.left - point.x, 0, point.x - box.right);
    const dy = Math.max(box.top - point.y, 0, point.y - box.bottom);
    if (Math.hypot(dx, dy) < CLEARANCE_PX) dock.dataset.faded = "";
  }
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
    state = undefined;
    point = undefined;
    stopping = false;
    hovering = false;
    host?.remove();
    host = undefined;
    root = undefined;
    return {};
  }
  const botId = String(message.botId ?? "");
  if (state?.botId !== botId) {
    point = undefined;
    stopping = false;
  }
  state = {
    botId,
    botName: String(message.botName ?? "").slice(0, 200),
    step: Number(message.step) || 0,
  };
  render();
  return {};
}

/** Where the Bot is about to act, in viewport pixels; nothing is drawn without a Bot at work. */
export function overlayPoint(element: Element | undefined, kind: Point["kind"]) {
  if (!state) return;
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

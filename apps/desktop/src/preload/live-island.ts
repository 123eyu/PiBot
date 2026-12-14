import { ipcRenderer } from "electron";
import {
  type IslandState,
  IslandStateSchema,
  LIVE_ISLAND_ACTION,
  LIVE_ISLAND_READY,
  LIVE_ISLAND_STATE,
} from "../shared/live-island.ts";
import { face } from "./avatar-face.ts";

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

const send = (action: Record<string, unknown>) => ipcRenderer.send(LIVE_ISLAND_ACTION, action);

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
  hand: [
    "M18 11V6a2 2 0 0 0-4 0v4",
    "M14 10V4a2 2 0 0 0-4 0v6",
    "M10 10.5V6a2 2 0 0 0-4 0v8",
    "M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-2a8 8 0 0 1-6.9-4L4 13.5a2 2 0 0 1 3.3-2.2L6 13",
  ],
  info: ["M12 16v-4M12 8h.01", "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z"],
  chevronDown: ["M6 9l6 6 6-6"],
} as const;

function countdownRing(expiresAt: number, durationMs: number) {
  const wrap = document.createElement("div");
  wrap.className = "ring";
  wrap.dataset.expiresAt = String(expiresAt);
  wrap.dataset.durationMs = String(durationMs);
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
  const remaining = Math.max(0, expiresAt - Date.now());
  const ratio = Math.max(0, Math.min(1, remaining / Math.max(1_000, durationMs)));
  bar.setAttribute("stroke-dashoffset", String(RING_CIRCUMFERENCE * (1 - ratio)));
  svg.append(track, bar);
  const label = document.createElement("span");
  label.className = "ring-text";
  label.textContent = formatClock(remaining);
  wrap.append(svg, label);
  return wrap;
}

function updateLiveTimers() {
  if (!state) return;
  const now = Date.now();
  for (const node of document.querySelectorAll<HTMLElement>(".time[data-started]"))
    node.textContent = elapsed(Number(node.dataset.started), state.labels);
  for (const node of document.querySelectorAll<HTMLElement>(".guard-hint[data-paused-at]")) {
    const pausedAt = Number(node.dataset.pausedAt);
    const tpl = node.dataset.pausedTpl ?? "{time}";
    node.textContent = formatPaused(pausedAt, tpl);
  }
  for (const ring of document.querySelectorAll<HTMLElement>(".ring[data-expires-at]")) {
    const expiresAt = Number(ring.dataset.expiresAt);
    const durationMs = Math.max(1_000, Number(ring.dataset.durationMs) || 600_000);
    const remaining = Math.max(0, expiresAt - now);
    const ratio = Math.max(0, Math.min(1, remaining / durationMs));
    const bar = ring.querySelector(".ring-bar");
    if (bar) bar.setAttribute("stroke-dashoffset", String(RING_CIRCUMFERENCE * (1 - ratio)));
    const text = ring.querySelector<HTMLElement>(".ring-text");
    if (text) text.textContent = formatClock(remaining);
  }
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

function statusTooltip(row: HTMLElement, label: string, ...parts: HTMLElement[]) {
  let tooltip: HTMLElement | undefined;
  row.addEventListener("pointermove", () => {
    const host = document.getElementById("host");
    if (
      !host ||
      tooltip?.isConnected ||
      dragState?.dragging ||
      !parts.some((part) => part.scrollWidth > part.clientWidth)
    )
      return;
    tooltip = document.createElement("div");
    tooltip.className = "tooltip";
    tooltip.setAttribute("aria-hidden", "true");
    tooltip.textContent = label;
    host.append(tooltip);
    report(host);
  });
  row.addEventListener("pointerleave", () => {
    tooltip?.remove();
    tooltip = undefined;
    const host = document.getElementById("host");
    if (host) report(host);
  });
}

function cardButton(label: string, primary: boolean, onClick: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = primary ? "card-btn primary" : "card-btn";
  button.textContent = label;
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    onClick();
  });
  return button;
}

function itemExpandedCard(item: IslandState["items"][number]) {
  const cardData = item.card;
  if (!cardData) return undefined;
  const card = document.createElement("div");
  card.className = "island-card";
  card.setAttribute("role", "group");
  card.setAttribute("aria-label", cardData.title);

  const head = document.createElement("div");
  head.className = "card-head";
  const iconWrap = document.createElement("span");
  iconWrap.className = "card-icon";
  if (cardData.cardType === "handoff") {
    iconWrap.dataset.tone = "amber";
    iconWrap.append(svgIcon(ICONS.hand));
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
  title.textContent = cardData.title;
  title.title = cardData.title;
  copy.append(title);
  const subText = cardData.cardType === "handoff" ? cardData.body : cardData.summary;
  if (subText) {
    const sub = document.createElement("div");
    sub.className = "card-sub";
    sub.textContent = subText;
    copy.append(sub);
  }
  head.append(iconWrap, copy, countdownRing(cardData.expiresAt, cardData.durationMs));
  card.append(head);

  const foot = document.createElement("div");
  foot.className = "card-foot";
  const left = document.createElement("div");
  left.className = "card-left";
  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "card-link";
  openBtn.textContent = cardData.openLabel;
  openBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    send({ kind: "open", key: item.key });
  });
  left.append(openBtn);

  const actions = document.createElement("div");
  actions.className = "card-actions";
  if (cardData.cardType === "approval") {
    const disableAll = () => {
      for (const btn of actions.querySelectorAll("button")) btn.disabled = true;
    };
    actions.append(
      cardButton(cardData.denyLabel, false, () => {
        disableAll();
        send({
          kind: "approval",
          approvalId: cardData.approvalId,
          approvalKind: cardData.kind,
          decision: "deny",
        });
      }),
      cardButton(cardData.allowLabel, true, () => {
        disableAll();
        send({
          kind: "approval",
          approvalId: cardData.approvalId,
          approvalKind: cardData.kind,
          decision: "allow",
          ...(cardData.reviewedDigest ? { reviewedDigest: cardData.reviewedDigest } : {}),
        });
      }),
    );
  } else {
    actions.append(
      cardButton(cardData.declineLabel, false, () => {
        send({ kind: "handoff", id: cardData.id, action: "decline" });
      }),
    );
    if (cardData.settingsPane && cardData.settingsLabel) {
      const pane = cardData.settingsPane;
      actions.append(
        cardButton(cardData.settingsLabel, false, () => {
          send({ kind: "handoff", id: cardData.id, action: "settings", pane });
        }),
      );
    }
    actions.append(
      cardButton(cardData.primaryLabel, true, () => {
        send({ kind: "handoff", id: cardData.id, action: "continue" });
      }),
    );
  }
  foot.append(left, actions);
  card.append(foot);
  return card;
}

function fullRow(current: IslandState) {
  const items = current.items;
  if (!items.length && current.feedback) {
    const pill = document.createElement("div");
    pill.className = "pill feedback";
    pill.dataset.tone = current.feedback.tone;
    pill.textContent = current.feedback.text;
    return [pill];
  }
  const index = currentIndex(items);
  const item = items[index];
  if (!item) return [];
  currentKey = item.key;
  const pill = document.createElement("div");
  pill.className = "pill full";
  pill.setAttribute("role", "button");
  pill.setAttribute("aria-label", item.open);
  pill.addEventListener("click", () => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    send({ kind: "open", key: item.key });
  });
  const dot = document.createElement("span");
  dot.className = item.waiting ? "dot wait" : "dot";
  dot.setAttribute("aria-hidden", "true");
  const details = document.createElement("span");
  details.className = flipped ? "details flip" : "details";
  const text = document.createElement("span");
  text.className = "text";
  const name = document.createElement("b");
  name.textContent = item.name;
  const sep = document.createElement("span");
  sep.className = "sep";
  sep.textContent = " · ";
  text.append(name, sep, document.createTextNode(item.text));
  details.append(text);
  const label = `${item.name} · ${item.text}`;
  if (item.runner) {
    const runner = document.createElement("span");
    runner.className = "runner";
    const divider = document.createElement("span");
    divider.className = "sep";
    divider.textContent = "· ";
    runner.append(divider, document.createTextNode(item.runner));
    details.append(runner);
    pill.setAttribute("aria-description", item.runner);
    statusTooltip(details, `${label} · ${item.runner}`, text, runner);
  } else {
    statusTooltip(details, label, text);
  }
  pill.append(face(item.avatar), dot, details);
  if (!item.card) {
    const time = document.createElement("span");
    time.className = "time";
    time.dataset.started = String(item.startedAt);
    time.textContent = elapsed(item.startedAt, current.labels);
    pill.append(time);
  }
  if (items.length > 1) {
    const pager = document.createElement("button");
    pager.type = "button";
    pager.className = "pager";
    pager.setAttribute("aria-label", current.labels.next);
    pager.title = current.labels.next;
    const idx = document.createElement("span");
    idx.textContent = `${index + 1}/${items.length}`;
    pager.append(idx, svgIcon(ICONS.chevronDown));
    pager.addEventListener("click", (event) => {
      event.stopPropagation();
      flip(1);
    });
    pill.append(pager);
  }
  const nodes: HTMLElement[] = [pill];
  const expanded = itemExpandedCard(item);
  if (expanded) nodes.push(expanded);
  else if (items.length > 1) {
    // The next busy Bot peeks out under the pill, so it reads as a stack you can flip.
    const peek = document.createElement("div");
    peek.className = "peek";
    peek.setAttribute("aria-hidden", "true");
    nodes.push(peek);
  }
  if (current.feedback) {
    const bar = document.createElement("div");
    bar.className = "pill feedback";
    bar.dataset.tone = current.feedback.tone;
    bar.textContent = current.feedback.text;
    nodes.push(bar);
  }
  return nodes;
}

function guardButton(label: string, primary: boolean, action: Record<string, unknown>) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = primary ? "guard-btn primary" : "guard-btn";
  button.textContent = label;
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    send({ kind: "guard", action });
  });
  return button;
}

function guardRows(current: IslandState) {
  const guard = current.guard;
  if (!guard) return [];
  const nodes: HTMLElement[] = [];
  for (const row of guard.rows) {
    const pill = document.createElement("div");
    pill.className = `pill guard ${row.mode}${row.hasTarget ? " clickable" : ""}`;
    if (row.hasTarget) {
      pill.setAttribute("role", "button");
      pill.setAttribute("aria-label", `${row.botName} · ${guard.labels.openChat}`);
      pill.addEventListener("click", () => {
        if (suppressClick) {
          suppressClick = false;
          return;
        }
        send({ kind: "guardOpen", botId: row.botId, destination: "chat" });
      });
    }
    const dot = document.createElement("span");
    dot.className = "guard-dot";
    if (row.color && (row.mode === "background" || row.mode === "foreground"))
      dot.style.background = `var(--avatar-${row.color})`;
    const text = document.createElement("span");
    text.className = "guard-text";
    text.textContent = row.text;
    statusTooltip(text, row.text, text);
    pill.append(face(row.avatar), dot, text);
    if (row.mode === "done") {
      const logBtn = document.createElement("button");
      logBtn.type = "button";
      logBtn.className = "guard-btn primary";
      logBtn.textContent = guard.labels.viewLog;
      logBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        send({ kind: "guardOpen", botId: row.botId, destination: "log" });
      });
      pill.append(logBtn);
      nodes.push(pill);
      continue;
    }
    if (row.mode === "paused" && row.pausedAt) {
      const pausedHint = document.createElement("span");
      pausedHint.className = "guard-hint";
      pausedHint.dataset.pausedAt = String(row.pausedAt);
      pausedHint.dataset.pausedTpl = guard.labels.pausedFor;
      pausedHint.textContent = formatPaused(row.pausedAt, guard.labels.pausedFor);
      pill.append(pausedHint);
    } else if (row.showEscHint) {
      const hint = document.createElement("span");
      hint.className = "guard-hint";
      hint.textContent = guard.labels.escHint;
      pill.append(hint);
    } else if (row.showBackgroundHint) {
      const hint = document.createElement("span");
      hint.className = "guard-hint";
      hint.textContent = guard.labels.backgroundHint;
      pill.append(hint);
    }
    if (row.mode === "paused") {
      if (row.canResume) {
        pill.append(
          guardButton(row.resumeLabel ?? guard.labels.resume, true, {
            kind: "resume",
            botId: row.botId,
          }),
        );
      }
      const stop = guardButton(guard.labels.stop, false, { kind: "stop", botId: row.botId });
      stop.title = guard.labels.hint;
      pill.append(stop);
    } else {
      if (row.canPause)
        pill.append(guardButton(guard.labels.pause, false, { kind: "pause", botId: row.botId }));
      const stop = guardButton(guard.labels.stop, true, { kind: "stop", botId: row.botId });
      stop.title = guard.labels.hint;
      pill.append(stop);
    }
    nodes.push(pill);
    if (row.confirm) {
      const confirm = row.confirm;
      const ask = document.createElement("div");
      ask.className = "island-card";
      ask.setAttribute("role", "group");
      ask.setAttribute("aria-label", confirm.text);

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
      title.textContent = confirm.text;
      title.title = confirm.text;
      copy.append(title);
      if (confirm.detail) {
        const sub = document.createElement("div");
        sub.className = "card-sub";
        sub.textContent = confirm.detail;
        copy.append(sub);
      }
      head.append(iconWrap, copy);
      if (confirm.expiresAt) {
        head.append(countdownRing(confirm.expiresAt, confirm.durationMs ?? 600_000));
      }
      ask.append(head);

      const foot = document.createElement("div");
      foot.className = "card-foot";
      const left = document.createElement("div");
      left.className = "card-left";
      if (confirm.skipAppLabel) {
        const label = document.createElement("label");
        label.className = "card-check";
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = skipAskChoice.get(confirm.requestId) === true;
        box.addEventListener("change", () => {
          skipAskChoice.set(confirm.requestId, box.checked);
        });
        label.append(box, document.createTextNode(confirm.skipAppLabel));
        left.append(label);
      }
      const actions = document.createElement("div");
      actions.className = "card-actions";
      actions.append(
        cardButton(guard.labels.skip, false, () => {
          skipAskChoice.delete(confirm.requestId);
          send({
            kind: "guard",
            action: { kind: "foreground", requestId: confirm.requestId, allow: false },
          });
        }),
        cardButton(confirm.allowLabel ?? guard.labels.allow, true, () => {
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
        }),
      );
      foot.append(left, actions);
      ask.append(foot);
      nodes.push(ask);
    }
  }
  if (current.computerTip) {
    const tip = document.createElement("div");
    tip.className = "tip-bar";
    tip.setAttribute("role", "note");
    const textWrap = document.createElement("span");
    textWrap.className = "tip-text";
    textWrap.append(svgIcon(ICONS.info));
    if (current.computerTip.before)
      textWrap.append(document.createTextNode(current.computerTip.before));
    const kbd = document.createElement("kbd");
    kbd.textContent = current.computerTip.shortcut;
    textWrap.append(kbd);
    if (current.computerTip.after)
      textWrap.append(document.createTextNode(current.computerTip.after));
    const gotIt = document.createElement("button");
    gotIt.type = "button";
    gotIt.className = "guard-btn primary";
    gotIt.textContent = current.computerTip.gotIt;
    gotIt.addEventListener("click", (event) => {
      event.stopPropagation();
      send({ kind: "dismissTip", tip: "computer" });
    });
    tip.append(textWrap, gotIt);
    nodes.push(tip);
  }
  if (current.items.length > 0) {
    const count = current.items.length;
    otherOffset = ((otherOffset % count) + count) % count;
    const rotated = [...current.items.slice(otherOffset), ...current.items.slice(0, otherOffset)];
    const others = document.createElement("div");
    others.className = "guard-others";
    const list = document.createElement("div");
    list.className = "guard-others-list";
    const visible = othersExpanded ? rotated : rotated.slice(0, 2);
    for (const item of visible) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "guard-other-chip";
      chip.setAttribute("aria-label", item.open);
      const avatar = face(item.avatar);
      avatar.className = "face sm";
      chip.append(avatar, document.createTextNode(`${item.name} ${item.text}`));
      chip.addEventListener("click", (event) => {
        event.stopPropagation();
        send({ kind: "open", key: item.key });
      });
      list.append(chip);
    }
    others.append(list);
    if (count > 1) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "guard-cycle";
      toggle.textContent = othersExpanded ? current.labels.cycle : `⌄ ${current.labels.expand}`;
      toggle.setAttribute("aria-label", current.labels.expand);
      toggle.addEventListener("click", (event) => {
        event.stopPropagation();
        if (othersExpanded) flipOthers(1);
        else {
          othersExpanded = true;
          render();
        }
      });
      others.append(toggle);
    }
    nodes.push(others);
  }
  return nodes;
}

function avatarsRow(current: IslandState) {
  const pill = document.createElement("div");
  pill.className = "pill avatars";
  const item = current.items[currentIndex(current.items)];
  if (item) {
    pill.setAttribute("role", "button");
    pill.setAttribute("aria-label", item.open);
    pill.addEventListener("click", () => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      send({ kind: "open", key: item.key });
    });
  }
  for (const entry of current.items) pill.append(face(entry.avatar));
  const dot = document.createElement("span");
  dot.className = "dot";
  const count = document.createElement("span");
  count.className = "count";
  count.textContent = current.labels.working.replace("{count}", String(current.items.length));
  pill.append(dot, count);
  return [pill];
}

function report(host: HTMLElement) {
  const box = host.getBoundingClientRect();
  const width = Math.ceil(box.width);
  const height = Math.ceil(box.height);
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

function render() {
  const host = document.getElementById("host");
  if (!host || !state) return;
  document.documentElement.dataset.theme = state.theme;
  document.documentElement.style.setProperty("--island-opacity", String(state.opacity / 100));
  // The pill's own width decides the window's; main still clamps the window to the work area.
  document.documentElement.style.setProperty("--island-room", `${window.screen.availWidth}px`);
  if (pointerDown) {
    // Replacing `.pill` between pointerdown and pointerup causes Chromium to drop the click event.
    pendingRender = true;
    return;
  }
  pendingRender = false;
  const waiting = state.items.some((item) => item.waiting);
  const rows = state.guard
    ? guardRows(state)
    : state.mode === "avatars" && !hovering && !waiting && !state.feedback
      ? avatarsRow(state)
      : fullRow(state);
  host.replaceChildren(...rows);
  flipped = false;
  report(host);
  ticker ??= setInterval(updateLiveTimers, 1000);
}

ipcRenderer.on(LIVE_ISLAND_STATE, (_event, raw: unknown) => {
  if (raw === null) {
    state = undefined;
    otherOffset = 0;
    othersExpanded = false;
    hovering = false;
    pointerDown = false;
    pendingRender = false;
    skipAskChoice.clear();
    resetDrag(document.getElementById("host"));
    wheel = 0;
    clearInterval(ticker);
    ticker = undefined;
    document.getElementById("host")?.replaceChildren();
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
  announcedWaiting = new Set(waiting);
  render();
});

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
      for (const tip of document.querySelectorAll(".tooltip")) tip.remove();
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

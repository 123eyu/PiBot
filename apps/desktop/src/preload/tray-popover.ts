import { ipcRenderer } from "electron";
import {
  TRAY_POPOVER_ACTION,
  TRAY_POPOVER_READY,
  TRAY_POPOVER_STATE,
  type TrayPopoverAction,
  type TrayPopoverState,
  TrayPopoverStateSchema,
} from "../shared/tray-popover.ts";
import { face } from "./avatar-face.ts";

// Tray / menu-bar popover page. The page itself has no script (CSP default-src 'none'); this
// sandboxed preload renders the Design 12 layout with DOM APIs and textContent only, and reports
// actions and its laid-out size back to the owner process. Nothing is exposed to the main world.

const SVG = "http://www.w3.org/2000/svg";

let state: TrayPopoverState | undefined;
let lastOpenId = -1;
let routinesExpanded = false;
const stoppingRuns = new Set<string>();
let ticker: ReturnType<typeof setInterval> | undefined;
let reported = "";
let sizeRaf: number | undefined;

const send = (action: TrayPopoverAction) => ipcRenderer.send(TRAY_POPOVER_ACTION, action);

function elapsed(startedAt: number, labels: TrayPopoverState["labels"]) {
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const [template, count] =
    seconds < 60
      ? [labels.seconds, seconds]
      : seconds < 3600
        ? [labels.minutes, Math.floor(seconds / 60)]
        : [labels.hours, Math.floor(seconds / 3600)];
  return template.replace("{count}", String(count));
}

function runningSubtitle(
  step: string | undefined,
  startedAt: number,
  labels: TrayPopoverState["labels"],
) {
  const time = elapsed(startedAt, labels);
  return step ? `${step} · ${time}` : time;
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
  chevronRight: ["M9 6l6 6-6 6"],
  bell: ["M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9", "M13.73 21a2 2 0 0 1-3.46 0"],
  stopOctagon: ["M7.86 2h8.28L22 7.86v8.28L16.14 22H7.86L2 16.14V7.86L7.86 2z", "M9 9h6v6H9z"],
  alert: [
    "M12 9v4M12 17h.01",
    "M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z",
  ],
} as const;

function scheduleMeasure() {
  if (sizeRaf !== undefined) return;
  sizeRaf = requestAnimationFrame(() => {
    sizeRaf = undefined;
    const host = document.getElementById("host");
    if (!host) return;
    const rect = host.getBoundingClientRect();
    const width = Math.max(1, Math.min(600, Math.ceil(rect.width)));
    const height = Math.max(1, Math.min(900, Math.ceil(rect.height)));
    const next = `${width}x${height}`;
    if (next === reported) return;
    reported = next;
    send({ kind: "size", width, height });
  });
}

function updateTickers() {
  if (!state) return;
  const labels = state.labels;
  const nodes = document.querySelectorAll<HTMLElement>("[data-running-started]");
  for (const node of nodes) {
    const startedAt = Number(node.dataset.runningStarted ?? "0");
    const step = node.dataset.runningStep || undefined;
    const text = runningSubtitle(step, startedAt, labels);
    node.textContent = text;
    node.title = text;
  }
}

function syncTicker() {
  const needsTicker = Boolean(state?.visible && state.running?.items.length);
  if (needsTicker && !ticker) {
    ticker = setInterval(updateTickers, 1000);
  } else if (!needsTicker && ticker) {
    clearInterval(ticker);
    ticker = undefined;
  }
}

function makeDivider() {
  const hr = document.createElement("div");
  hr.className = "divider";
  hr.setAttribute("role", "separator");
  return hr;
}

function makeSectionHeader(text: string) {
  const el = document.createElement("div");
  el.className = "section-header";
  el.textContent = text;
  el.title = text;
  return el;
}

function render() {
  const host = document.getElementById("host");
  if (!host || !state) return;
  const current = state;
  document.documentElement.dataset.theme = current.theme;
  host.dataset.platform = current.platform;
  host.dataset.visible = current.visible ? "true" : "false";

  const activeRunIds = new Set(
    (current.running?.items ?? []).map((item) => item.runId).filter(Boolean),
  );
  for (const id of [...stoppingRuns]) {
    if (!activeRunIds.has(id)) stoppingRuns.delete(id);
  }

  const card = document.createElement("div");
  card.className = "popover";
  card.setAttribute("role", "menu");

  let hasTopContent = false;

  // Conditional top alerts: emergency stop, keyring recovery, or abnormal background state.
  if (current.computerStopLabel) {
    hasTopContent = true;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "row notice danger";
    btn.setAttribute("role", "menuitem");
    btn.title = current.computerStopLabel;
    const icon = document.createElement("span");
    icon.className = "notice-icon";
    icon.append(svgIcon(ICONS.stopOctagon));
    const text = document.createElement("span");
    text.className = "row-title";
    text.textContent = current.computerStopLabel;
    btn.append(icon, text);
    btn.addEventListener("click", () => send({ kind: "stopComputerAll" }));
    card.append(btn);
  }

  if (current.keyringLabel) {
    hasTopContent = true;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "row notice warn";
    btn.setAttribute("role", "menuitem");
    btn.title = current.keyringLabel;
    const icon = document.createElement("span");
    icon.className = "notice-icon";
    icon.append(svgIcon(ICONS.alert));
    const text = document.createElement("span");
    text.className = "row-title";
    text.textContent = current.keyringLabel;
    btn.append(icon, text);
    btn.addEventListener("click", () => send({ kind: "keyringRecovery" }));
    card.append(btn);
  }

  if (current.statusBanner) {
    hasTopContent = true;
    const banner = document.createElement("div");
    banner.className = `status-banner tone-${current.statusBanner.tone}`;
    banner.textContent = current.statusBanner.text;
    banner.title = current.statusBanner.text;
    card.append(banner);
  }

  // Section 1: Needs action · N
  if (current.inbox && current.inbox.items.length > 0) {
    if (hasTopContent) card.append(makeDivider());
    hasTopContent = true;
    card.append(makeSectionHeader(current.inbox.header));
    for (const item of current.inbox.items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "row inbox-row";
      btn.setAttribute("role", "menuitem");
      const fullTooltip = item.subtitle ? `${item.title} — ${item.subtitle}` : item.title;
      btn.title = fullTooltip;
      btn.setAttribute("aria-label", fullTooltip);

      const avatarWrap = document.createElement("span");
      avatarWrap.className = "leading";
      if (item.avatar) {
        avatarWrap.append(face(item.avatar));
      } else {
        const badge = document.createElement("span");
        badge.className = "fallback-badge";
        badge.append(svgIcon(ICONS.bell));
        avatarWrap.append(badge);
      }

      const copy = document.createElement("span");
      copy.className = "row-copy";
      const title = document.createElement("span");
      title.className = "row-title";
      title.textContent = item.title;
      copy.append(title);
      if (item.subtitle) {
        const sub = document.createElement("span");
        sub.className = "row-sub";
        sub.textContent = item.subtitle;
        copy.append(sub);
      }

      const openHint = document.createElement("span");
      openHint.className = "open-hint";
      openHint.textContent = current.inbox.openHint;

      btn.append(avatarWrap, copy, openHint);
      btn.addEventListener("click", () => send({ kind: "openInbox", cursor: item.cursor }));
      card.append(btn);
    }
    if (current.inbox.viewAllLabel) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "row more-row";
      more.setAttribute("role", "menuitem");
      more.textContent = current.inbox.viewAllLabel;
      more.title = current.inbox.viewAllLabel;
      more.addEventListener("click", () => send({ kind: "openInbox" }));
      card.append(more);
    }
  } else if (current.inbox?.viewAllLabel) {
    if (hasTopContent) card.append(makeDivider());
    hasTopContent = true;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "row inbox-row";
    btn.setAttribute("role", "menuitem");
    btn.title = current.inbox.header;
    const copy = document.createElement("span");
    copy.className = "row-copy";
    const title = document.createElement("span");
    title.className = "row-title";
    title.textContent = current.inbox.header;
    copy.append(title);
    const openHint = document.createElement("span");
    openHint.className = "open-hint";
    openHint.textContent = current.inbox.openHint;
    btn.append(copy, openHint);
    btn.addEventListener("click", () => send({ kind: "openInbox" }));
    card.append(btn);
  }

  // Section 2: Now · N
  if (current.running && current.running.items.length > 0) {
    if (hasTopContent) card.append(makeDivider());
    hasTopContent = true;
    card.append(makeSectionHeader(current.running.header));
    for (const item of current.running.items) {
      const container = document.createElement("div");
      container.className = "running-row";

      const mainBtn = document.createElement("button");
      mainBtn.type = "button";
      mainBtn.className = "running-main";
      mainBtn.setAttribute("role", "menuitem");
      const subText = runningSubtitle(item.step, item.startedAt, current.labels);
      mainBtn.title = `${item.title} — ${subText}`;

      const indicator = document.createElement("span");
      indicator.className = "leading";
      const ring = document.createElement("span");
      ring.className = "pulse-ring";
      const dot = document.createElement("span");
      dot.className = "pulse-dot";
      ring.append(dot);
      indicator.append(ring);

      const copy = document.createElement("span");
      copy.className = "row-copy";
      const title = document.createElement("span");
      title.className = "row-title";
      title.textContent = item.title;
      const sub = document.createElement("span");
      sub.className = "row-sub tabular";
      sub.dataset.runningStarted = String(item.startedAt);
      if (item.step) sub.dataset.runningStep = item.step;
      sub.textContent = subText;
      copy.append(title, sub);

      mainBtn.append(indicator, copy);
      mainBtn.addEventListener("click", () => send({ kind: "openRunning", key: item.key }));
      container.append(mainBtn);

      if (item.canStop && item.runId) {
        const runId = item.runId;
        const stopBtn = document.createElement("button");
        stopBtn.type = "button";
        stopBtn.className = "stop-btn";
        stopBtn.textContent = current.running.stopLabel;
        stopBtn.title = current.running.stopLabel;
        stopBtn.disabled = stoppingRuns.has(runId);
        stopBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          stoppingRuns.add(runId);
          stopBtn.disabled = true;
          send({ kind: "stopRun", runId });
        });
        container.append(stopBtn);
      }

      card.append(container);
    }
  }

  // Section 3: Core actions (New chat, Open Pi Bot, Routines)
  if (hasTopContent) card.append(makeDivider());

  const newChatBtn = document.createElement("button");
  newChatBtn.type = "button";
  newChatBtn.className = "row action-row";
  newChatBtn.setAttribute("role", "menuitem");
  newChatBtn.title = current.labels.newChat;
  const newChatLabel = document.createElement("span");
  newChatLabel.className = "row-title";
  newChatLabel.textContent = current.labels.newChat;
  newChatBtn.append(newChatLabel);
  newChatBtn.addEventListener("click", () => send({ kind: "newChat" }));
  card.append(newChatBtn);

  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "row action-row";
  openBtn.setAttribute("role", "menuitem");
  openBtn.title = current.labels.openApp;
  const openLabel = document.createElement("span");
  openLabel.className = "row-title";
  openLabel.textContent = current.labels.openApp;
  openBtn.append(openLabel);
  openBtn.addEventListener("click", () => send({ kind: "open" }));
  card.append(openBtn);

  if (current.routines) {
    const r = current.routines;
    const routinesBtn = document.createElement("button");
    routinesBtn.type = "button";
    routinesBtn.className = "row action-row routines-toggle";
    routinesBtn.setAttribute("role", "menuitem");
    routinesBtn.setAttribute("aria-expanded", routinesExpanded ? "true" : "false");
    routinesBtn.title = r.subtitle ? `${r.title} — ${r.subtitle}` : r.title;

    const copy = document.createElement("span");
    copy.className = "row-copy";
    const title = document.createElement("span");
    title.className = "row-title";
    title.textContent = r.title;
    copy.append(title);
    if (r.subtitle) {
      const sub = document.createElement("span");
      sub.className = "row-sub";
      sub.textContent = r.subtitle;
      copy.append(sub);
    }

    const chevron = document.createElement("span");
    chevron.className = routinesExpanded ? "chevron expanded" : "chevron";
    chevron.append(svgIcon(ICONS.chevronRight));

    routinesBtn.append(copy, chevron);
    routinesBtn.addEventListener("click", () => {
      routinesExpanded = !routinesExpanded;
      render();
    });
    card.append(routinesBtn);

    if (routinesExpanded) {
      const panel = document.createElement("div");
      panel.className = "subpanel";
      panel.setAttribute("role", "group");

      if (r.next) {
        const nextItem = r.next;
        const nextBtn = document.createElement("button");
        nextBtn.type = "button";
        nextBtn.className = "sub-row";
        nextBtn.setAttribute("role", "menuitem");
        nextBtn.textContent = nextItem.label;
        nextBtn.title = nextItem.label;
        nextBtn.addEventListener("click", () =>
          send({ kind: "openRoutines", routineId: nextItem.routineId }),
        );
        panel.append(nextBtn);
      }

      const viewAllBtn = document.createElement("button");
      viewAllBtn.type = "button";
      viewAllBtn.className = "sub-row";
      viewAllBtn.setAttribute("role", "menuitem");
      viewAllBtn.textContent = r.openAllLabel;
      viewAllBtn.title = r.openAllLabel;
      viewAllBtn.addEventListener("click", () => send({ kind: "openRoutines" }));
      panel.append(viewAllBtn);

      if (r.canPause) {
        panel.append(makeDivider());
        const disabled = r.busy || !r.ready;
        if (r.paused) {
          const resumeBtn = document.createElement("button");
          resumeBtn.type = "button";
          resumeBtn.className = "sub-row accent";
          resumeBtn.setAttribute("role", "menuitem");
          resumeBtn.disabled = disabled;
          const label = r.pausedLabel ?? r.resumeLabel ?? r.openAllLabel;
          resumeBtn.textContent = label;
          resumeBtn.title = label;
          resumeBtn.addEventListener("click", () => send({ kind: "resumeRoutines" }));
          panel.append(resumeBtn);
        } else {
          const header = document.createElement("div");
          header.className = "sub-header";
          header.textContent = r.pauseHeader;
          panel.append(header);

          const pauseChoices: Array<{
            mode: "hour" | "morning" | "indefinite";
            label: string;
          }> = [
            { mode: "hour", label: r.pauseHourLabel },
            { mode: "morning", label: r.pauseMorningLabel },
            { mode: "indefinite", label: r.pauseIndefiniteLabel },
          ];
          for (const choice of pauseChoices) {
            const pBtn = document.createElement("button");
            pBtn.type = "button";
            pBtn.className = "sub-row";
            pBtn.setAttribute("role", "menuitem");
            pBtn.disabled = disabled;
            pBtn.textContent = choice.label;
            pBtn.title = choice.label;
            pBtn.addEventListener("click", () =>
              send({ kind: "pauseRoutines", mode: choice.mode }),
            );
            panel.append(pBtn);
          }
        }
      }
      card.append(panel);
    }
  }

  // Section 4: Close window & Quit completely
  card.append(makeDivider());

  if (current.labels.closeWindowTitle) {
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "row action-row";
    closeBtn.setAttribute("role", "menuitem");
    const tip = current.labels.closeWindowHint
      ? `${current.labels.closeWindowTitle} — ${current.labels.closeWindowHint}`
      : current.labels.closeWindowTitle;
    closeBtn.title = tip;
    const copy = document.createElement("span");
    copy.className = "row-copy";
    const title = document.createElement("span");
    title.className = "row-title";
    title.textContent = current.labels.closeWindowTitle;
    copy.append(title);
    if (current.labels.closeWindowHint) {
      const sub = document.createElement("span");
      sub.className = "row-sub";
      sub.textContent = current.labels.closeWindowHint;
      copy.append(sub);
    }
    closeBtn.append(copy);
    closeBtn.addEventListener("click", () => send({ kind: "closeWindow" }));
    card.append(closeBtn);
  }

  const quitBtn = document.createElement("button");
  quitBtn.type = "button";
  quitBtn.className = "row action-row quit-row";
  quitBtn.setAttribute("role", "menuitem");
  quitBtn.title = `${current.labels.quitAllTitle} — ${current.labels.quitAllHint}`;
  const quitCopy = document.createElement("span");
  quitCopy.className = "row-copy";
  const quitTitle = document.createElement("span");
  quitTitle.className = "row-title";
  quitTitle.textContent = current.labels.quitAllTitle;
  const quitSub = document.createElement("span");
  quitSub.className = "row-sub";
  quitSub.textContent = current.labels.quitAllHint;
  quitCopy.append(quitTitle, quitSub);
  quitBtn.append(quitCopy);
  if (current.labels.quitShortcut) {
    const kbd = document.createElement("span");
    kbd.className = "shortcut";
    kbd.textContent = current.labels.quitShortcut;
    quitBtn.append(kbd);
  }
  quitBtn.addEventListener("click", () => send({ kind: "quitAll" }));
  card.append(quitBtn);

  host.replaceChildren(card);
  syncTicker();
  scheduleMeasure();
}

function handleKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    event.preventDefault();
    send({ kind: "close" });
    return;
  }
  if (state?.platform === "darwin" && event.metaKey && event.key.toLowerCase() === "q") {
    event.preventDefault();
    send({ kind: "quitAll" });
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const items = [
    ...document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'),
  ];
  if (!items.length) return;
  event.preventDefault();
  const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
  const delta = event.key === "ArrowDown" ? 1 : -1;
  const nextIndex =
    currentIndex < 0
      ? delta > 0
        ? 0
        : items.length - 1
      : (currentIndex + delta + items.length) % items.length;
  items[nextIndex]?.focus();
}

ipcRenderer.on(TRAY_POPOVER_STATE, (_event, raw: unknown) => {
  const parsed = TrayPopoverStateSchema.safeParse(raw);
  if (!parsed.success) return;
  if (parsed.data.openId !== lastOpenId) {
    lastOpenId = parsed.data.openId;
    routinesExpanded = false;
    stoppingRuns.clear();
  }
  state = parsed.data;
  render();
});

window.addEventListener("DOMContentLoaded", () => {
  window.addEventListener("keydown", handleKeyDown);
  const host = document.getElementById("host");
  if (host) {
    const observer = new ResizeObserver(() => scheduleMeasure());
    observer.observe(host);
  }
  ipcRenderer.send(TRAY_POPOVER_READY);
});

import { join } from "node:path";
import { activeToolLabel, toolTarget } from "@pibot/client-core";
import { createTranslator, credentialStoreKey, type Language, toIntlLocale } from "@pibot/i18n";
import type { Logger } from "@pibot/observability";
import type { LiveActivity, LiveActivityItem, UiNavigation } from "@pibot/protocol";
import type { TrayState } from "@pibot/routines/host";
import { INDEFINITE_PAUSE_UNTIL, isIndefinitePause } from "@pibot/routines-contract";
import { Menu, Notification, nativeImage, nativeTheme, Tray } from "electron";
import {
  type BackgroundPresentation,
  backgroundPreferencesEditable,
  trayStatusKeys,
} from "../../shared/background-presentation.ts";
import type {
  TrayPopoverAction,
  TrayPopoverInboxItem,
  TrayPopoverView,
} from "../../shared/tray-popover.ts";
import { createTrayPopoverWindow } from "./tray-popover-window.ts";

const MAX_POPOVER_INBOX = 5;
const MAX_POPOVER_RUNNING = 5;

/** "Until tomorrow morning" means the next local 08:00, which is today's when it is still night. */
function nextMorning(now: Date) {
  const at = new Date(now);
  at.setHours(8, 0, 0, 0);
  if (at <= now) at.setDate(at.getDate() + 1);
  return at;
}

function formatRoutineWhen(
  iso: string,
  locale: string,
  t: ReturnType<typeof createTranslator>,
): string {
  const at = new Date(iso);
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(at);
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const targetStart = new Date(at.getFullYear(), at.getMonth(), at.getDate());
  const diffDays = Math.round((targetStart.getTime() - todayStart.getTime()) / 86_400_000);
  if (diffDays === 0) return t("tray.routinesNextToday", { time: clock });
  if (diffDays === 1) return t("tray.routinesNextTomorrow", { time: clock });
  return new Intl.DateTimeFormat(locale, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(at);
}

function runningStepLabel(item: LiveActivityItem, t: ReturnType<typeof createTranslator>) {
  if (item.step) {
    const [tool = "unknown_tool"] = item.step.split(": ", 1);
    return activeToolLabel(tool, toolTarget(tool, item.step), t);
  }
  if (item.replying) return t("liveIsland.status.replying");
  if (item.kind === "routine") return t("liveIsland.status.routine");
  if (item.kind === "group") return t("liveIsland.status.group");
  return undefined;
}

export type TrayInboxItem = {
  cursor: string;
  label: string;
  subtitle?: string;
  avatar?: TrayPopoverInboxItem["avatar"];
};

/**
 * Tray / menu-bar controller (Design 12 popover on macOS and Windows; native menu fallback on
 * Linux where AppIndicator requires `setContextMenu`). The same module serves the macOS menu-bar
 * item of the background owner and the Windows / Linux tray of the embedded desktop; callers
 * decide what "close window" and "quit completely" mean for their process model.
 */
export function createTray(options: {
  resourcesDir: string;
  outputDir: string;
  logger?: Logger;
  language: Language;
  open(): void;
  /** Opens the window on a page that belongs to no single Bot. */
  show(target: UiNavigation): void;
  /** Offered only while closing really leaves routines running; see each caller. */
  closeWindow?: { available(): boolean; run(): void };
  quitAll(): void;
  /** Emergency stop when any Bot is actively operating the computer. */
  computerUse?: { active(): boolean; stopAll(): void };
  /** Stop an actively running Bot task directly from the tray menu. */
  runs?: {
    stop(runId: string): Promise<void>;
    failed?(): void;
  };
  /** Guided recovery action when the OS credential store / keychain is unavailable. */
  keyringRecovery?(): void;
  inbox?: {
    read(signal: AbortSignal): Promise<{ count: number; items: TrayInboxItem[] }>;
  };
  routines?: {
    pause(until: string): Promise<void>;
    resume(): Promise<void>;
    failed(): void;
  };
}) {
  const t = createTranslator(options.language);
  const locale = toIntlLocale(options.language);
  const usePopover = process.platform === "darwin" || process.platform === "win32";
  const image = () => {
    if (process.platform === "darwin") {
      const template = nativeImage.createFromPath(join(options.resourcesDir, "trayTemplate.png"));
      template.setTemplateImage(true);
      return template;
    }
    // Windows and Linux both use the coloured logo: GNOME's top bar stays dark even in light
    // theme (where a black monochrome icon disappears), and the brand violet reads on both light
    // and dark panels.
    const variant = "color";
    const icon = nativeImage.createEmpty();
    for (const size of [16, 24, 32]) {
      const file = join(options.resourcesDir, `tray-${variant}-${size}.png`);
      const png = nativeImage.createFromPath(file);
      icon.addRepresentation({ scaleFactor: size / 16, buffer: png.toPNG() });
    }
    return icon;
  };
  const tray = new Tray(image());
  tray.setToolTip(t("app.name"));
  let state: TrayState | null = null;
  let activeRuns = 0;
  let background: BackgroundPresentation | null = null;
  let keyringNotice = false;
  let inboxCount = 0;
  let inboxItems: TrayInboxItem[] = [];
  let activities: LiveActivity["items"] = [];
  const shortLabel = (value: string) =>
    [...value.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim()].slice(0, 76).join("");
  let inboxRequest: AbortController | undefined;
  let inboxAgain = false;
  let busy = false,
    destroyed = false;
  let menuTimer: ReturnType<typeof setTimeout> | undefined;
  let inboxTimer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (destroyed) return;
    clearTimeout(menuTimer);
    menuTimer = setTimeout(menu, 250);
  };
  const refreshInbox = () => {
    if (destroyed || !options.inbox) return;
    if (inboxRequest) {
      inboxAgain = true;
      return;
    }
    const request = new AbortController();
    inboxRequest = request;
    const timer = setTimeout(() => request.abort(), 5000);
    void options.inbox
      .read(request.signal)
      .then(
        ({ count, items }) => {
          if (destroyed) return;
          inboxCount = count;
          inboxItems = items;
          schedule();
        },
        () => {
          // A brain on standby, restarting or stopping cannot answer; the last count stays
          // until it does, and the next inbox change or menu opening asks again.
        },
      )
      .finally(() => {
        clearTimeout(timer);
        inboxRequest = undefined;
        if (inboxAgain && !destroyed) {
          inboxAgain = false;
          refreshInbox();
        }
      });
  };
  const action = (run: () => Promise<void>, paused?: string | null) => {
    if (busy || destroyed || (background && !backgroundPreferencesEditable(background))) return;
    busy = true;
    menu();
    void Promise.resolve()
      .then(run)
      .then(() => {
        // The brain's next tray push confirms this; until then the menu must not offer the
        // action that was just taken.
        if (state && paused !== undefined) state = { ...state, pausedUntil: paused };
      })
      .catch(() => options.routines?.failed())
      .finally(() => {
        busy = false;
        if (!destroyed) menu();
      });
  };
  const pause = (until: string) =>
    action(() => options.routines?.pause(until) ?? Promise.reject(), until);
  const pausedLabel = (until: string) => {
    if (isIndefinitePause(until)) return t("tray.routinesPaused");
    const at = new Date(until);
    const today = new Date().toDateString() === at.toDateString();
    const time = new Intl.DateTimeFormat(locale, {
      ...(today ? {} : { month: "numeric", day: "numeric" }),
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(at);
    return t("tray.routinesPausedUntil", { time });
  };
  const statusLine = () => {
    const keys = trayStatusKeys(background);
    const words = keys.reason ? t(keys.state, { reason: t(keys.reason) }) : t(keys.state);
    const active = activeRuns;
    if (active === 0) return t("tray.status", { state: words });
    if (active === 1) return t("tray.statusOneTask", { state: words });
    return t("tray.statusTasks", { state: words, count: active });
  };

  const buildPopoverView = (): TrayPopoverView => {
    const keys = trayStatusKeys(background);
    const statusBanner =
      keys.state !== "tray.state.running"
        ? {
            text: shortLabel(statusLine()),
            tone: (keys.state === "tray.state.error" ? "danger" : "neutral") as
              | "neutral"
              | "warn"
              | "danger",
          }
        : undefined;

    const visibleInbox = inboxItems.slice(0, MAX_POPOVER_INBOX).map((item) => ({
      cursor: item.cursor,
      title: shortLabel(item.label) || t("globalNotice.pendingItem", { index: 1 }),
      ...(item.subtitle ? { subtitle: shortLabel(item.subtitle) } : {}),
      ...(item.avatar ? { avatar: item.avatar } : {}),
    }));
    const inbox =
      inboxCount > 0
        ? {
            header: t("tray.needsAction", { count: inboxCount }),
            openHint: t("tray.openInspect"),
            ...(inboxCount > visibleInbox.length
              ? { viewAllLabel: t("tray.viewAllInbox", { count: inboxCount }) }
              : {}),
            items: visibleInbox,
          }
        : undefined;

    const runningActivities = activities.filter((item) => item.kind !== "waiting");
    const running =
      runningActivities.length > 0
        ? {
            header: t("tray.runningHeader", { count: runningActivities.length }),
            stopLabel: t("tray.stopRun"),
            items: runningActivities.slice(0, MAX_POPOVER_RUNNING).map((item) => {
              const titleText =
                item.localizedTitle?.[options.language === "zh" ? "zh" : "en"] ?? item.title;
              const fullTitle = shortLabel(
                titleText ? `${item.botName} · ${titleText}` : item.botName,
              );
              const step = runningStepLabel(item, t);
              const startedAt = Math.max(0, Date.parse(item.startedAt) || Date.now());
              return {
                key: item.key,
                ...(item.runId ? { runId: item.runId } : {}),
                title: fullTitle || item.botName,
                ...(step ? { step: shortLabel(step) } : {}),
                startedAt,
                canStop: Boolean(item.runId && options.runs),
              };
            }),
          }
        : undefined;

    const ready = !background || backgroundPreferencesEditable(background);
    let routines: TrayPopoverView["routines"];
    if (state && (options.routines || state.next)) {
      const until = state.pausedUntil;
      const paused = until !== null && (isIndefinitePause(until) || Date.parse(until) > Date.now());
      const nextText = state.next
        ? shortLabel(
            t("tray.routinesNext", {
              name: state.next.name,
              time: formatRoutineWhen(state.next.at, locale, t),
            }),
          )
        : undefined;
      routines = {
        title: t("tray.routines"),
        ...(paused
          ? { subtitle: t("tray.routinesPausedSublabel") }
          : nextText
            ? { subtitle: nextText }
            : {}),
        ...(state.next && nextText
          ? { next: { routineId: state.next.routineId, label: nextText } }
          : {}),
        openAllLabel: t("tray.openRoutines"),
        paused,
        ...(paused && until ? { pausedLabel: pausedLabel(until) } : {}),
        resumeLabel: t("tray.routinesResume"),
        pauseHeader: t("tray.routinesPause"),
        pauseHourLabel: t("tray.routinesPauseHour"),
        pauseMorningLabel: t("tray.routinesPauseMorning"),
        pauseIndefiniteLabel: t("tray.routinesPauseIndefinite"),
        canPause: Boolean(options.routines),
        busy,
        ready,
      };
    }

    const canCloseWindow = Boolean(options.closeWindow?.available());
    return {
      platform:
        process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux",
      ...(statusBanner ? { statusBanner } : {}),
      ...(options.computerUse?.active() ? { computerStopLabel: t("tray.stopComputerAll") } : {}),
      ...(keyringNotice
        ? {
            keyringLabel: t("tray.keyringRestart", {
              store: t(credentialStoreKey(process.platform)),
            }),
          }
        : {}),
      ...(inbox ? { inbox } : {}),
      ...(running ? { running } : {}),
      ...(routines ? { routines } : {}),
      labels: {
        newChat: t("tray.newChat"),
        openApp: t("tray.open"),
        ...(canCloseWindow
          ? {
              closeWindowTitle: t("tray.closeWindowTitle"),
              closeWindowHint: t("tray.closeWindowHint"),
            }
          : {}),
        quitAllTitle: t("tray.quitAllTitle"),
        quitAllHint: t("tray.quitAllHint"),
        ...(process.platform === "darwin" ? { quitShortcut: "⌘Q" } : {}),
        seconds: t("liveIsland.seconds"),
        minutes: t("liveIsland.minutes"),
        hours: t("liveIsland.hours"),
      },
    };
  };

  const handlePopoverAction = (act: Exclude<TrayPopoverAction, { kind: "size" | "close" }>) => {
    if (destroyed) return;
    switch (act.kind) {
      case "open":
        options.open();
        return;
      case "newChat":
        options.show({ view: "new-chat" });
        return;
      case "openInbox":
        options.show(act.cursor ? { view: "inbox", cursor: act.cursor } : { view: "inbox" });
        return;
      case "openRunning": {
        const match = activities.find((item) => item.key === act.key);
        if (match) options.show(match.target);
        else options.open();
        return;
      }
      case "stopRun":
        void options.runs?.stop(act.runId).catch(() => options.runs?.failed?.());
        return;
      case "stopComputerAll":
        options.computerUse?.stopAll();
        return;
      case "keyringRecovery":
        if (options.keyringRecovery) options.keyringRecovery();
        else options.show({ view: "settings" });
        return;
      case "openRoutines":
        options.show(
          act.routineId ? { view: "routines", routineId: act.routineId } : { view: "routines" },
        );
        return;
      case "pauseRoutines":
        if (act.mode === "hour") pause(new Date(Date.now() + 3_600_000).toISOString());
        else if (act.mode === "morning") pause(nextMorning(new Date()).toISOString());
        else pause(INDEFINITE_PAUSE_UNTIL);
        return;
      case "resumeRoutines":
        action(() => options.routines?.resume() ?? Promise.reject(), null);
        return;
      case "closeWindow":
        options.closeWindow?.run();
        return;
      case "quitAll":
        options.quitAll();
        return;
    }
  };

  const popover = usePopover
    ? createTrayPopoverWindow({
        outputDir: options.outputDir,
        logger: options.logger,
        onAction: handlePopoverAction,
        onWillShow: () => {
          refreshInbox();
          popover?.update(buildPopoverView());
        },
      })
    : undefined;

  function menu() {
    if (destroyed) return;
    const status = statusLine();
    // This is hover text on macOS too, not the menu-bar title. Windows reserves one
    // UTF-16 unit for NUL in szTip; avoid cutting a surrogate pair at the boundary.
    tray.setToolTip(
      process.platform === "win32" && status.length > 127
        ? `${status.slice(0, 126).replace(/[\uD800-\uDBFF]$/, "")}…`
        : status,
    );
    if (popover) {
      popover.update(buildPopoverView());
      return;
    }
    // Linux native fallback (AppIndicator requires `setContextMenu` and omits icon bounds).
    const rows: Electron.MenuItemConstructorOptions[] = [];
    const keys = trayStatusKeys(background);
    if (keys.state !== "tray.state.running") rows.push({ label: status, enabled: false });
    if (options.computerUse?.active())
      rows.push({
        label: t("tray.stopComputerAll"),
        click: () => options.computerUse?.stopAll(),
      });
    if (keyringNotice)
      rows.push({
        label: t("tray.keyringRestart", { store: t(credentialStoreKey(process.platform)) }),
        click: () => {
          if (options.keyringRecovery) options.keyringRecovery();
          else options.show({ view: "settings" });
        },
      });
    if (inboxCount > 0) {
      if (rows.length) rows.push({ type: "separator" });
      rows.push({
        label: t("tray.needsAction", { count: inboxCount }),
        click: () => options.show({ view: "inbox" }),
      });
      for (const { cursor, label } of inboxItems.slice(0, MAX_POPOVER_INBOX))
        rows.push({
          label: shortLabel(label),
          click: () => options.show({ view: "inbox", cursor }),
        });
    }
    const runningActivities = activities.filter((item) => item.kind !== "waiting");
    if (runningActivities.length) {
      if (rows.length) rows.push({ type: "separator" });
      rows.push({
        label: t("tray.runningHeader", { count: runningActivities.length }),
        enabled: false,
      });
      for (const item of runningActivities.slice(0, MAX_POPOVER_RUNNING)) {
        const label = item.localizedTitle?.[options.language === "zh" ? "zh" : "en"] ?? item.title;
        const itemLabel = shortLabel(label ? `${item.botName} · ${label}` : item.botName);
        if (item.runId && options.runs) {
          const runId = item.runId;
          rows.push({
            label: itemLabel,
            submenu: [
              { label: t("tray.openChat"), click: () => options.show(item.target) },
              {
                label: t("tray.stopRun"),
                click: () => {
                  void options.runs?.stop(runId).catch(() => options.runs?.failed?.());
                },
              },
            ],
          });
        } else {
          rows.push({
            label: itemLabel,
            click: () => options.show(item.target),
          });
        }
      }
    }
    if (rows.length) rows.push({ type: "separator" });
    rows.push(
      { label: t("tray.newChat"), click: () => options.show({ view: "new-chat" }) },
      { label: t("tray.open"), click: options.open },
    );
    const ready = !background || backgroundPreferencesEditable(background);
    if (state && (options.routines || state.next)) {
      const until = state.pausedUntil;
      const paused = until !== null && (isIndefinitePause(until) || Date.parse(until) > Date.now());
      const nextLabel = state.next
        ? shortLabel(
            t("tray.routinesNext", {
              name: state.next.name,
              time: formatRoutineWhen(state.next.at, locale, t),
            }),
          )
        : undefined;
      const routineSubmenu: Electron.MenuItemConstructorOptions[] = [];
      if (state.next && nextLabel) {
        const routineId = state.next.routineId;
        routineSubmenu.push({
          label: nextLabel,
          click: () => options.show({ view: "routines", routineId }),
        });
      }
      routineSubmenu.push({
        label: t("tray.openRoutines"),
        click: () => options.show({ view: "routines" }),
      });
      if (options.routines) {
        routineSubmenu.push({ type: "separator" });
        if (paused) {
          routineSubmenu.push({
            label: pausedLabel(until),
            enabled: !busy && ready,
            click: () => action(() => options.routines?.resume() ?? Promise.reject(), null),
          });
        } else {
          routineSubmenu.push(
            { label: t("tray.routinesPause"), enabled: false },
            {
              label: t("tray.routinesPauseHour"),
              enabled: !busy && ready,
              click: () => pause(new Date(Date.now() + 3_600_000).toISOString()),
            },
            {
              label: t("tray.routinesPauseMorning"),
              enabled: !busy && ready,
              click: () => pause(nextMorning(new Date()).toISOString()),
            },
            {
              label: t("tray.routinesPauseIndefinite"),
              enabled: !busy && ready,
              click: () => pause(INDEFINITE_PAUSE_UNTIL),
            },
          );
        }
      }
      const sublabel = paused ? t("tray.routinesPausedSublabel") : nextLabel;
      rows.push({
        label: t("tray.routines"),
        ...(sublabel ? { sublabel } : {}),
        submenu: routineSubmenu,
      });
    }
    rows.push({ type: "separator" });
    if (options.closeWindow?.available())
      rows.push({ label: t("tray.closeWindow"), click: options.closeWindow.run });
    rows.push({ label: t("tray.quitAll"), click: options.quitAll });
    const built = Menu.buildFromTemplate(rows);
    // Counts follow inbox changes already; this catches anything missed while the brain slept.
    // Not every Linux tray reports the opening, which is why it is not the only source.
    built.on("menu-will-show", refreshInbox);
    tray.setContextMenu(built);
  }
  menu();
  refreshInbox();
  if (popover) {
    const toggle = (_event: Electron.KeyboardEvent, bounds: Electron.Rectangle) => {
      if (destroyed) return;
      const anchor = bounds.width > 0 || bounds.height > 0 ? bounds : tray.getBounds();
      popover.toggle(anchor);
    };
    tray.on("click", toggle);
    tray.on("right-click", toggle);
  }
  const update = () => tray.setImage(image());
  nativeTheme.on("updated", update);
  return {
    updateBackground(next: BackgroundPresentation | null) {
      if (destroyed) return;
      background = next ? { lifecycle: next.lifecycle, brainPhase: next.brainPhase } : null;
      schedule();
    },
    updateKeyringNotice(next: boolean) {
      if (destroyed || keyringNotice === next) return;
      keyringNotice = next;
      schedule();
    },
    updateRoutines(next: TrayState | null) {
      if (destroyed) return;
      state = next;
      schedule();
    },
    updateActiveRuns(count: number) {
      if (destroyed || activeRuns === count) return;
      activeRuns = count;
      schedule();
    },
    updateLiveActivity(value: LiveActivity) {
      activities = value.items;
      schedule();
    },
    /** Called on inbox changes and brain readiness; bursts collapse into one count request. */
    refreshInbox() {
      if (destroyed) return;
      clearTimeout(inboxTimer);
      inboxTimer = setTimeout(refreshInbox, 500);
    },
    /** For inputs the tray does not observe itself, such as window visibility. */
    refresh: schedule,
    destroy() {
      destroyed = true;
      clearTimeout(menuTimer);
      clearTimeout(inboxTimer);
      inboxRequest?.abort();
      nativeTheme.off("updated", update);
      popover?.destroy();
      tray.destroy();
    },
  };
}

export function notifyBackground(language: Language): boolean {
  if (process.platform === "darwin" || !Notification.isSupported()) return false;
  const t = createTranslator(language);
  // GNOME shows no tray icon without the AppIndicator extension, so Linux also says how to get
  // the window back without one.
  new Notification({
    title: t("tray.backgroundTitle"),
    body: t(process.platform === "linux" ? "tray.backgroundBodyLinux" : "tray.backgroundBody"),
  }).show();
  return true;
}

/** Once per data directory, when a new install's start-at-sign-in default is applied. */
export function notifyLoginDefault(language: Language): boolean {
  if (!Notification.isSupported()) return false;
  const t = createTranslator(language);
  new Notification({
    title: t("background.loginDefaultTitle"),
    body: t("background.loginDefaultBody"),
  }).show();
  return true;
}

/** Shown once per owner: the tray row stays while the request is current. */
export function notifyKeyringRestart(language: Language): boolean {
  if (!Notification.isSupported()) return false;
  const t = createTranslator(language);
  new Notification({
    title: t("tray.keyringRestartTitle"),
    body: t("tray.keyringRestartBody", { store: t(credentialStoreKey(process.platform)) }),
  }).show();
  return true;
}

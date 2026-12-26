import { activeToolLabel, SLOW_TEXT, toolTarget } from "@pibot/client-core";
import type { GuardRenderState, GuardWindow } from "@pibot/computer-use/host";
import { userStepLines } from "@pibot/computer-use-contract/i18n";
import { createTranslator, type Language, pickLocalized } from "@pibot/i18n";
import type { Logger } from "@pibot/observability";
import {
  DEFAULT_LIVE_ISLAND_OPACITY,
  LIVE_ISLAND_KINDS,
  type LiveActivity,
  type LiveActivityItem,
  MIN_COMPUTER_USE_ISLAND_OPACITY,
  type Settings,
  type UiNavigation,
  type VoiceAction,
  type VoicePresence,
} from "@pibot/protocol";
import { formatShortcut } from "@pibot/ui";
import {
  type IslandAction,
  type IslandPresentation,
  liveIslandSupport,
} from "../../shared/live-island.ts";
import { islandState, writeIslandPosition } from "./island-state.ts";
import { islandVoice } from "./island-voice.ts";
import { createIslandWindow } from "./island-window.ts";

type Translate = ReturnType<typeof createTranslator>;
const FEEDBACK_MS = 1_800;
const HANDOFF_PERMISSION_PANES: Partial<Record<string, "accessibility" | "screen">> = {
  accessibility: "accessibility",
  screen_recording: "screen",
  screen_recording_not_effective: "screen",
};
const WINDOW_BRING_MESSAGES = new Set(["window_minimized", "window_other_space", "window_covered"]);

function compactApprovalTitle(title: string, botName: string) {
  // The card can prefix the request with a routine name. The island already labels its Bot.
  const divider = " · ";
  const dividerAt = title.indexOf(divider);
  const nestedStart = dividerAt + divider.length;
  const start = dividerAt >= 0 && title.startsWith(botName, nestedStart) ? nestedStart : 0;
  if (!title.startsWith(botName, start)) return title;
  const suffix = title.slice(start + botName.length);
  return /^(?:\s|想|请求)/u.test(suffix) ? title.slice(0, start) + suffix.trimStart() : title;
}

function slowLabel(slow: NonNullable<LiveActivityItem["slow"]>, t: Translate) {
  return t(SLOW_TEXT[slow]);
}

function statusText(item: LiveActivityItem, language: Language, t: Translate) {
  if (item.islandHandoff) return t("liveIsland.status.handoff");
  const title = item.localizedTitle ? pickLocalized(item.localizedTitle, language) : item.title;
  if (item.kind === "waiting")
    return item.islandApproval
      ? t("liveIsland.status.waiting")
      : title
        ? t("liveIsland.status.waitingNamed", { title: compactApprovalTitle(title, item.botName) })
        : t("liveIsland.status.waiting");
  if (item.slow) return slowLabel(item.slow, t);
  if (item.step) {
    const [tool = "unknown_tool"] = item.step.split(": ", 1);
    return activeToolLabel(tool, toolTarget(tool, item.step), t);
  }
  if (item.replying) return t("liveIsland.status.replying");
  if (item.kind === "routine")
    return title ? t("liveIsland.status.routineNamed", { title }) : t("liveIsland.status.routine");
  return title ?? t(item.kind === "group" ? "liveIsland.status.group" : "liveIsland.status.chat");
}

function cardForItem(
  item: LiveActivityItem,
  language: Language,
  t: Translate,
  spoken?: VoicePresence["card"],
): IslandPresentation["view"]["items"][number]["card"] {
  if (item.islandApproval) {
    const info = item.islandApproval;
    const rawTitle = item.localizedTitle
      ? pickLocalized(item.localizedTitle, language)
      : (item.title ?? t("liveIsland.status.waiting"));
    const title = compactApprovalTitle(rawTitle, item.botName);
    const summary = info.full
      ? pickLocalized(info.full, language)
      : info.localizedSummary
        ? pickLocalized(info.localizedSummary, language)
        : info.summary;
    const startedAt = Math.max(0, Date.parse(item.startedAt) || Date.now());
    const expiresAt = Math.max(Date.now(), Date.parse(info.expiresAt) || Date.now() + 600_000);
    const reviewOnly = info.kind === "review";
    if (spoken?.approvalId === info.approvalId)
      return {
        cardType: "approval",
        approvalId: info.approvalId,
        kind: spoken.text ? (reviewOnly ? "approval" : info.kind) : "review",
        ...(info.highRisk ? { highRisk: true } : {}),
        title,
        full: true,
        voice: true,
        ...((spoken.text ?? summary) ? { summary: spoken.text ?? summary } : {}),
        reviewNote: spoken.note,
        ...(spoken.text
          ? { allowLabel: t("liveIsland.allow") }
          : { reviewLabel: t("liveIsland.reviewInWindow") }),
        ...(spoken.confirmLabel ? { confirmLabel: spoken.confirmLabel } : {}),
        expiresAt,
        durationMs: Math.max(1_000, expiresAt - startedAt),
        openLabel: t("liveIsland.viewInChat"),
        denyLabel: t("liveIsland.deny"),
      };
    return {
      cardType: "approval",
      approvalId: info.approvalId,
      kind: info.kind,
      ...(info.highRisk ? { highRisk: true } : {}),
      title,
      ...(info.full ? { full: true } : {}),
      ...(summary ? { summary } : {}),
      ...(reviewOnly
        ? {
            reviewNote: t(
              info.highRisk ? "liveIsland.reviewHighRiskNote" : "liveIsland.reviewNote",
            ),
            reviewLabel: t("liveIsland.reviewInWindow"),
          }
        : {
            allowLabel: t("liveIsland.allow"),
          }),
      ...(info.reviewedDigest ? { reviewedDigest: info.reviewedDigest } : {}),
      expiresAt,
      durationMs: Math.max(1_000, expiresAt - startedAt),
      openLabel: t("liveIsland.viewInChat"),
      denyLabel: t("liveIsland.deny"),
    };
  }
  if (item.islandHandoff) {
    const handoff = item.islandHandoff;
    const pane = HANDOFF_PERMISSION_PANES[handoff.message];
    const startedAt = Math.max(0, Date.parse(item.startedAt) || Date.now());
    const expiresAt = Math.max(Date.now(), Date.parse(handoff.expiresAt) || Date.now() + 600_000);
    const vars = { app: handoff.appName, name: item.botName };
    if (handoff.message === "user_step") {
      const lines = userStepLines(handoff.ask, vars, t);
      return {
        cardType: "handoff",
        id: handoff.id,
        title: lines.title,
        body: lines.todo,
        after: lines.after,
        ...(handoff.ask?.avoid ? { avoid: handoff.ask.avoid } : {}),
        expiresAt,
        durationMs: Math.max(1_000, expiresAt - startedAt),
        openLabel: t("liveIsland.openChat"),
        declineLabel: t("liveIsland.decline"),
        primaryLabel: t("liveIsland.continue"),
      };
    }
    const title = pane
      ? t("computerHandoff.titleBot", vars)
      : t(`computerHandoff.islandTitle.${handoff.message}` as Parameters<Translate>[0], vars);
    const body = pane
      ? t(
          `computerHandoff.subtitle.${handoff.message}.${handoff.platform}` as Parameters<Translate>[0],
          vars,
        )
      : t(`computerHandoff.islandBody.${handoff.message}` as Parameters<Translate>[0], vars);
    const canBring = WINDOW_BRING_MESSAGES.has(handoff.message) && handoff.platform !== "linux";
    return {
      cardType: "handoff",
      id: handoff.id,
      title,
      body,
      expiresAt,
      durationMs: Math.max(1_000, expiresAt - startedAt),
      openLabel: t("liveIsland.openChat"),
      declineLabel: t("liveIsland.decline"),
      primaryLabel: t(canBring ? "liveIsland.bringContinue" : "liveIsland.continue"),
      ...(pane ? { settingsPane: pane, settingsLabel: t("liveIsland.openSettings") } : {}),
    };
  }
  return undefined;
}

/**
 * Decides when the live island shows and what it says. Inputs arrive from the brain (busy Bots,
 * settings), the GUI (whether the Pi Bot window is in front) and the computer-use guard (which
 * takes top priority in the island with a 60% opacity floor and remains visible even if the user
 * turned the live island off). Simple confirmations and handoffs answer directly through the
 * brain's audited RPCs.
 */
export function createLiveIsland(options: {
  dataDir?: string;
  outputDir: string;
  logger: Logger;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  /** Bring the main window forward and open this place. */
  open(target: UiNavigation): void | Promise<void>;
  /** Audited one-time simple approval answer (`approvals.resolve`, remember: false). */
  resolveApproval?(
    approvalId: string,
    decision: "allow" | "deny",
    computerApps?: string[],
  ): Promise<void>;
  /** Audited simple send/calendar draft answer (`drafts.resolve`). */
  resolveDraft?(
    approvalId: string,
    action: "send" | "discard",
    reviewedDigest?: string,
  ): Promise<void>;
  /** Audited computer handoff answer (`computer.handoff.resolve`). */
  resolveHandoff?(id: string, action: "continue" | "decline"): Promise<void>;
  /** Opens the system settings pane for a permission handoff (`computer.openSystemSettings`). */
  openComputerSettings?(pane: "accessibility" | "screen"): Promise<void>;
}) {
  const support = liveIslandSupport(options.platform, options.env);
  if (support !== "supported")
    options.logger.info(JSON.stringify({ module: "live-island", event: "unsupported", support }));
  const persisted = options.dataDir ? islandState(options.dataDir, options.logger) : undefined;
  let window: ReturnType<typeof createIslandWindow> | undefined;
  let items: LiveActivityItem[] = [];
  let settings: Settings | undefined;
  let language: Language = "zh";
  let foreground = false;
  let voicePresence: VoicePresence | null = null;
  let voiceAction: ((action: VoiceAction) => void) | undefined;
  let guardState: GuardRenderState | undefined;
  let guardTitle: string | undefined;
  let guardAction: ((raw: unknown) => void) | undefined;
  let waylandGuardLogged = false;
  let disposed = false;
  let shown: LiveActivityItem[] = [];
  let reported: string | undefined;
  let computerTipDismissed = persisted?.computerTipShown === true;
  let feedback: { text: string; tone: "ok" | "neutral" | "error" } | undefined;
  let feedbackTimer: ReturnType<typeof setTimeout> | undefined;
  const target = (key: string) => shown.find((entry) => entry.key === key)?.target;

  const showFeedback = (text: string, tone: "ok" | "neutral" | "error") => {
    if (disposed) return;
    if (feedbackTimer) clearTimeout(feedbackTimer);
    feedback = { text, tone };
    render();
    feedbackTimer = setTimeout(() => {
      feedback = undefined;
      feedbackTimer = undefined;
      render();
    }, FEEDBACK_MS);
  };

  const handleIslandAction = (
    action: Exclude<IslandAction, { kind: "size" | "drag" | "guard" | "open" | "focus" }>,
  ) => {
    const t = createTranslator(language);
    if (action.kind === "voice") {
      voiceAction?.(action.action);
      return;
    }
    if (action.kind === "dismissTip") {
      computerTipDismissed = true;
      persisted?.markComputerTipShown();
      render();
      return;
    }
    if (action.kind === "guardOpen") {
      if (action.destination === "log") {
        void Promise.resolve(options.open({ view: "audit", botId: action.botId })).catch(() => {});
        return;
      }
      const row = guardState?.rows.find((entry) => entry.runId === action.runId);
      const nav: UiNavigation = row?.target ?? { view: "new-chat", botId: action.botId };
      void Promise.resolve(options.open(nav)).catch(() => {});
      return;
    }
    if (action.kind === "approval") {
      const work =
        action.approvalKind === "calendar" || action.approvalKind === "draft"
          ? options.resolveDraft?.(
              action.approvalId,
              action.decision === "allow" ? "send" : "discard",
              action.reviewedDigest,
            )
          : options.resolveApproval?.(
              action.approvalId,
              action.decision,
              items.find((entry) => entry.islandApproval?.approvalId === action.approvalId)
                ?.islandApproval?.computerApps,
            );
      if (!work) {
        const nav = shown.find(
          (entry) => entry.islandApproval?.approvalId === action.approvalId,
        )?.target;
        if (nav) void Promise.resolve(options.open(nav)).catch(() => {});
        return;
      }
      void work.then(
        () =>
          showFeedback(
            t(
              action.decision === "allow"
                ? "liveIsland.allowedFeedback"
                : "liveIsland.deniedFeedback",
            ),
            action.decision === "allow" ? "ok" : "neutral",
          ),
        () => showFeedback(t("liveIsland.actionFailed"), "error"),
      );
      return;
    }
    if (action.kind === "handoff") {
      if (action.action === "settings" && action.pane) {
        void options.openComputerSettings?.(action.pane).catch(() => {
          showFeedback(t("liveIsland.actionFailed"), "error");
        });
        return;
      }
      if (action.action === "continue" || action.action === "decline") {
        const work = options.resolveHandoff?.(action.id, action.action);
        if (!work) return;
        void work.then(
          () =>
            showFeedback(
              t(
                action.action === "continue"
                  ? "liveIsland.continuedFeedback"
                  : "liveIsland.declinedFeedback",
              ),
              action.action === "continue" ? "ok" : "neutral",
            ),
          () => showFeedback(t("liveIsland.actionFailed"), "error"),
        );
      }
    }
  };

  const ensureWindow = () => {
    window ??= createIslandWindow({
      dataDir: options.dataDir,
      outputDir: options.outputDir,
      logger: options.logger,
      open: (key) => {
        const navigation = target(key);
        if (navigation) return options.open(navigation);
      },
      onGuardAction: (action) => guardAction?.(action),
      onIslandAction: handleIslandAction,
    });
    return window;
  };

  const toIslandItems = (list: LiveActivityItem[], t: Translate) =>
    list.map((item) => {
      const card = cardForItem(item, language, t, voicePresence?.card);
      return {
        key: item.key,
        name: item.botName,
        text: statusText(item, language, t),
        ...(item.runnerName ? { runner: t("liveIsland.onRunner", { name: item.runnerName }) } : {}),
        open: t("liveIsland.open", { bot: item.botName }),
        avatar: item.avatar,
        startedAt: Math.max(0, Date.parse(item.startedAt) || 0),
        ...(item.kind === "waiting" ? { waiting: true } : {}),
        ...(card ? { card } : {}),
      };
    });

  const labels = (t: Translate): IslandPresentation["view"]["labels"] => ({
    previous: t("liveIsland.previous"),
    next: t("liveIsland.next"),
    // Templates: the window fills in the count, summary and running time itself.
    working: t("liveIsland.working"),
    othersWorking: t("liveIsland.othersWorking"),
    expand: t("liveIsland.expand"),
    cycle: t("liveIsland.cycle"),
    seconds: t("liveIsland.seconds"),
    minutes: t("liveIsland.minutes"),
    hours: t("liveIsland.hours"),
  });

  const computerTip = (t: Translate): IslandPresentation["view"]["computerTip"] => {
    if (computerTipDismissed) return undefined;
    const shortcut = formatShortcut(
      {
        key: ".",
        control: true,
        alt: true,
        mod: options.platform === "darwin",
        shift: options.platform !== "darwin",
      },
      options.platform,
    );
    const full = t("liveIsland.computerTip", { key: "{key}" });
    const [before = "", after = ""] = full.split("{key}");
    return {
      before: before.trim(),
      shortcut,
      after: after.trim(),
      gotIt: t("liveIsland.gotIt"),
    };
  };

  const toIslandGuard = (
    guard: GuardRenderState,
    t: Translate,
  ): IslandPresentation["view"]["guard"] => ({
    labels: guard.labels,
    rows: guard.rows.map((row) => ({
      botId: row.botId,
      runId: row.runId,
      botName: row.botName,
      avatar: row.avatar,
      ...(row.color ? { color: row.color } : {}),
      mode: row.mode,
      ...(row.stopped ? { stopped: true as const } : {}),
      text: slowText(row, t) ?? row.text,
      ...(row.resumeLabel ? { resumeLabel: row.resumeLabel } : {}),
      ...(row.pausedAt ? { pausedAt: row.pausedAt } : {}),
      hasTarget: !!row.target,
      canPause: row.canPause,
      canResume: row.canResume,
      showEscHint: row.showEscHint,
      ...(row.showBackgroundHint ? { showBackgroundHint: true } : {}),
      confirm: row.confirm
        ? {
            requestId: row.confirm.requestId,
            text: row.confirm.text,
            ...(row.confirm.detail ? { detail: row.confirm.detail } : {}),
            ...(row.confirm.allowLabel ? { allowLabel: row.confirm.allowLabel } : {}),
            ...(row.confirm.expiresAt
              ? {
                  expiresAt: Math.max(Date.now(), Date.parse(row.confirm.expiresAt) || Date.now()),
                  durationMs: 600_000,
                }
              : {}),
            ...(row.confirm.skipAppLabel ? { skipAppLabel: row.confirm.skipAppLabel } : {}),
          }
        : null,
    })),
  });

  // While the Bot acts, its control bar stands for its run: a quiet model shows there.
  const slowText = (row: GuardRenderState["rows"][number], t: Translate) => {
    if (row.mode !== "background" && row.mode !== "foreground") return undefined;
    const slow = items.find((item) => item.botId === row.botId && item.slow)?.slow;
    return slow ? slowLabel(slow, t) : undefined;
  };
  const render = () => {
    if (disposed || support === "no_display") return;
    const kinds = new Set(settings?.liveIslandKinds ?? LIVE_ISLAND_KINDS);
    // The card of a running conversation shows wherever the person is and whatever is unticked.
    const card = voicePresence?.card?.approvalId;
    const spoken = items.filter((item) => !!card && item.islandApproval?.approvalId === card);
    shown = [...spoken, ...items.filter((item) => !spoken.includes(item) && kinds.has(item.kind))];
    const activeGuard = guardState && guardState.rows.length > 0 ? guardState : undefined;

    if (activeGuard) {
      if (support === "wayland" && !waylandGuardLogged) {
        waylandGuardLogged = true;
        options.logger.info(
          JSON.stringify({ module: "live-island", event: "wayland_guard_unpinned" }),
        );
      }
      const t = createTranslator(language);
      const guardBots = new Set(activeGuard.rows.map((row) => row.botId));
      const islandEnabled = settings?.liveIsland !== false;
      // The control bar already stands for its own Bot, except when that Bot waits on the
      // person: its "needs you" card, or the one for this very use of the computer, has to show
      // under the bar, or it would only be in the chat.
      const otherItems =
        islandEnabled && support === "supported"
          ? shown.filter(
              (item) =>
                !guardBots.has(item.botId) ||
                !!item.islandHandoff ||
                !!item.islandApproval?.full ||
                spoken.includes(item),
            )
          : [];
      const configuredOpacity = settings?.liveIslandOpacity ?? DEFAULT_LIVE_ISLAND_OPACITY;
      const opacity = islandEnabled
        ? Math.max(MIN_COMPUTER_USE_ISLAND_OPACITY, configuredOpacity)
        : DEFAULT_LIVE_ISLAND_OPACITY;
      const hasConfirm = activeGuard.rows.some((row) => !!row.confirm);
      const voice = islandVoice(voicePresence, foreground, t);
      const isDoneOnly = activeGuard.rows.every((row) => row.mode === "done");
      const tip = !hasConfirm && !isDoneOnly ? computerTip(t) : undefined;
      const presentation: IslandPresentation = {
        title: guardTitle ?? t("liveIsland.windowTitle"),
        view: {
          mode: settings?.liveIslandContent ?? "full",
          opacity,
          labels: labels(t),
          items: toIslandItems(otherItems, t),
          guard: toIslandGuard(activeGuard, t),
          ...(tip ? { computerTip: tip } : {}),
          ...(voice ? { voice } : {}),
        },
      };
      if (reported !== "computer_guard" && options.platform === "win32")
        options.logger.info(
          JSON.stringify({
            module: "live-island",
            event: "present",
            platform: options.platform,
            reason: "computer_guard",
          }),
        );
      reported = "computer_guard";
      ensureWindow().show(presentation, "guard");
      return;
    }

    // An open microphone shows even with the island off, or unpinned where Wayland places windows.
    const voice = islandVoice(voicePresence, foreground, createTranslator(language));
    if (support !== "supported" && !voice) {
      window?.hide();
      return;
    }
    const hidden = !settings
      ? "settings_pending"
      : settings.liveIsland === false
        ? "disabled"
        : !shown.length && !feedback
          ? "activity_filtered"
          : foreground
            ? "gui_focused"
            : undefined;
    const reason = items.length ? (hidden ?? "owner_presenter") : undefined;
    if (reason && reason !== reported && options.platform === "win32")
      options.logger.info(
        JSON.stringify({
          module: "live-island",
          event: hidden ? "hidden" : "present",
          platform: options.platform,
          reason,
        }),
      );
    reported = reason;
    if (hidden && !voice && !(spoken.length && settings?.liveIsland !== false)) {
      window?.hide();
      return;
    }
    const t = createTranslator(language);
    const quiet = !!hidden || support !== "supported";
    // With the island off or unpinned the card stays in the window.
    const asking = support === "supported" && settings?.liveIsland !== false ? spoken : [];
    const presentation: IslandPresentation = {
      title: t("liveIsland.windowTitle"),
      view: {
        mode: settings?.liveIslandContent ?? "full",
        opacity: settings?.liveIslandOpacity ?? DEFAULT_LIVE_ISLAND_OPACITY,
        labels: labels(t),
        items: toIslandItems(quiet ? asking : shown, t),
        ...(feedback && !quiet ? { feedback } : {}),
        ...(voice ? { voice } : {}),
      },
    };
    ensureWindow().show(presentation, "normal");
  };

  return {
    support,
    activity(value: LiveActivity) {
      items = value.items;
      render();
    },
    settings(next: Settings, nextLanguage: Language) {
      settings = next;
      language = nextLanguage;
      render();
    },
    foreground(value: boolean) {
      if (foreground === value) return;
      foreground = value;
      render();
    },
    /** Conversation mode in the window, or null when it is off. */
    voice(presence: VoicePresence | null) {
      voicePresence = presence;
      render();
    },
    onVoiceAction(handler: (action: VoiceAction) => void) {
      voiceAction = handler;
    },
    createGuardWindow(input: {
      outputDir: string;
      title: string;
      onAction(raw: unknown): void;
    }): GuardWindow {
      guardTitle = input.title;
      guardAction = input.onAction;
      return {
        show(state: GuardRenderState) {
          guardState = state;
          render();
        },
        hide() {
          if (!guardState) return;
          guardState = undefined;
          render();
        },
        destroy() {
          guardState = undefined;
          guardAction = undefined;
          render();
        },
      };
    },
    withHiddenForScreenshot<T>(fn: () => Promise<T>): Promise<T> {
      return window ? window.withHiddenForScreenshot(fn) : fn();
    },
    withHiddenAt<T>(points: { x: number; y: number }[], fn: () => Promise<T>): Promise<T> {
      return window ? window.withHiddenAt(points, fn) : fn();
    },
    resetPosition() {
      if (disposed) return;
      if (window) window.resetPosition();
      else if (options.dataDir) writeIslandPosition(options.dataDir, null, options.logger);
    },
    dispose() {
      disposed = true;
      if (feedbackTimer) clearTimeout(feedbackTimer);
      feedbackTimer = undefined;
      feedback = undefined;
      guardState = undefined;
      guardAction = undefined;
      window?.destroy();
      window = undefined;
    },
  };
}

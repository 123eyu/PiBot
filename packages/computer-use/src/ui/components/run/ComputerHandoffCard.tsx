import { toolNameKey } from "@pibot/client-core";
import type { ComputerHandoffNotice } from "@pibot/computer-use-contract/full";
import { userStepLines } from "@pibot/computer-use-contract/i18n";
import type { TranslationKey } from "@pibot/i18n";
import { BotAvatar, useAction, useRpc, useT, useWorkspace } from "@pibot/renderer-kit";
import { ActionCard, Button, Icon, IconTile } from "@pibot/ui";
import { memo, type ReactNode, useEffect, useState } from "react";
import { PermissionResetPanel, usePermissionReset } from "../settings/PermissionResetAction.tsx";
import styles from "./computer-handoff.module.css";

type Translate = ReturnType<typeof useT>;
type Message = ComputerHandoffNotice["message"];
type Platform = ComputerHandoffNotice["platform"];

const PANES: Partial<Record<Message, "accessibility" | "screen">> = {
  accessibility: "accessibility",
  screen_recording: "screen",
  screen_recording_not_effective: "screen",
};
// Sentences that name platform places; the rest read the same everywhere.
const PER_PLATFORM: Record<Message, Partial<Record<Platform, TranslationKey>> | TranslationKey> = {
  accessibility: {
    darwin: "computerHandoff.say.accessibility.darwin",
    win32: "computerHandoff.say.accessibility.win32",
    linux: "computerHandoff.say.accessibility.linux",
  },
  screen_recording: {
    darwin: "computerHandoff.say.screen_recording.darwin",
    win32: "computerHandoff.say.screen_recording.win32",
    linux: "computerHandoff.say.screen_recording.linux",
  },
  // Only macOS has a grant that can look on yet not work; elsewhere it is the plain request.
  screen_recording_not_effective: {
    darwin: "computerHandoff.say.screen_recording_not_effective.darwin",
    win32: "computerHandoff.say.screen_recording.win32",
    linux: "computerHandoff.say.screen_recording.linux",
  },
  open_window: "computerHandoff.say.open_window",
  window_minimized: {
    darwin: "computerHandoff.say.window_minimized.darwin",
    win32: "computerHandoff.say.window_minimized.win32",
    linux: "computerHandoff.say.window_minimized.linux",
  },
  window_other_space: {
    darwin: "computerHandoff.say.window_other_space.darwin",
    win32: "computerHandoff.say.window_other_space.win32",
    linux: "computerHandoff.say.window_other_space.linux",
  },
  window_covered: "computerHandoff.say.window_covered",
  window_other: {
    darwin: "computerHandoff.say.window_other.darwin",
    win32: "computerHandoff.say.window_other.win32",
    linux: "computerHandoff.say.window_other.linux",
  },
  retry_limit: "computerHandoff.say.retry_limit",
  user_step: "computerHandoff.say.user_step",
};
const isPermission = (message: Message) => message in PANES;
const WINDOW_BRING_MESSAGES = new Set<Message>([
  "window_minimized",
  "window_other_space",
  "window_covered",
  "window_other",
]);
const SUBTITLES: Partial<Record<Message, Partial<Record<Platform, TranslationKey>>>> = {
  accessibility: {
    darwin: "computerHandoff.subtitle.accessibility.darwin",
    win32: "computerHandoff.subtitle.accessibility.win32",
    linux: "computerHandoff.subtitle.accessibility.linux",
  },
  screen_recording: {
    darwin: "computerHandoff.subtitle.screen_recording.darwin",
    win32: "computerHandoff.subtitle.screen_recording.win32",
    linux: "computerHandoff.subtitle.screen_recording.linux",
  },
  screen_recording_not_effective: {
    darwin: "computerHandoff.subtitle.screen_recording_not_effective.darwin",
    win32: "computerHandoff.subtitle.screen_recording.win32",
    linux: "computerHandoff.subtitle.screen_recording.linux",
  },
};

function formatCountdown(ms: number): string {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hours > 0) return `${hours}:${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

function useLiveCountdown(expiresAt: string, active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  const deadline = Date.parse(expiresAt);
  return Number.isFinite(deadline) ? Math.max(0, deadline - now) : 0;
}

/** The card's one sentence, chosen by brain and worded here per platform. */
export function handoffSentence(notice: ComputerHandoffNotice, botName: string, t: Translate) {
  if (notice.message === "user_step") {
    const lines = userStepLines(notice.ask, { app: notice.app.name, name: botName }, t);
    // One line each (the card keeps line breaks): what happened, what to do, what comes next.
    return [lines.title, lines.todo, lines.after].join("\n");
  }
  const entry = PER_PLATFORM[notice.message];
  const key =
    typeof entry === "string" ? entry : (entry[notice.platform] ?? entry.darwin ?? entry.linux);
  return key
    ? t(key, { app: notice.app.name, name: botName, step: t(toolNameKey(notice.tool)) })
    : "";
}

/** "10 minutes" in chat, "24 hours" for a routine. */
function expiryText(notice: ComputerHandoffNotice, t: Translate) {
  const ms = Date.parse(notice.expiresAt) - Date.parse(notice.createdAt);
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes >= 120 && minutes % 60 === 0
    ? t("computerHandoff.expiresHours", { hours: minutes / 60 })
    : t("computerHandoff.expiresMinutes", { minutes });
}

const resultKeys = {
  continued: "computerHandoff.result.continued",
  declined: "computerHandoff.result.declined",
  timeout: "computerHandoff.result.timeout",
  cancelled: "computerHandoff.result.cancelled",
} as const;

/** Answers a card from the chat or the inbox; the other place updates from the notice event. */
export function useHandoffActions(notice: ComputerHandoffNotice) {
  const { peer } = useRpc();
  const task = useAction();
  const [settingsFailed, setSettingsFailed] = useState(false);
  const resolve = (action: "continue" | "decline") => {
    if (!peer) return;
    void task.run(
      () => peer.call("computer.handoff.resolve", { id: notice.id, action }),
      (error) =>
        error instanceof Error && error.message === "computer_handoff_closed"
          ? "computerHandoff.closed"
          : "computerHandoff.failed",
    );
  };
  const pane = PANES[notice.message];
  const openSettings = pane
    ? () => {
        if (!peer) return;
        setSettingsFailed(false);
        peer.call("computer.openSystemSettings", { pane }).catch(() => setSettingsFailed(true));
      }
    : undefined;
  const reset = usePermissionReset({ pane: notice.platform === "darwin" ? pane : undefined });
  const permissionCard = isPermission(notice.message);
  return {
    task,
    resolve,
    openSettings,
    settingsFailed,
    reset,
    permissionCard,
    connected: !!peer,
  };
}

function Actions({
  notice,
  actions,
  extra,
}: {
  notice: ComputerHandoffNotice;
  actions: ReturnType<typeof useHandoffActions>;
  extra?: ReactNode;
}) {
  const t = useT();
  const [moreOpen, setMoreOpen] = useState(false);
  const { task, resolve, openSettings, reset, permissionCard, connected } = actions;
  if (notice.status !== "pending") return null;
  const showResetTrigger =
    permissionCard &&
    notice.platform === "darwin" &&
    !reset.confirming &&
    !reset.result &&
    !reset.callFailed;
  const bringPrimary = notice.platform !== "linux" && WINDOW_BRING_MESSAGES.has(notice.message);
  return (
    <div className={styles.actionsWrap}>
      <div className={styles.actions}>
        <Button
          variant="ghost"
          className={`${styles.button} ${styles.quiet}`}
          disabled={task.busy || !connected}
          onClick={() => resolve("decline")}
        >
          {t("computerHandoff.decline")}
        </Button>
        {showResetTrigger && (
          <Button
            variant="ghost"
            className={`${styles.button} ${styles.quiet}`}
            aria-expanded={moreOpen}
            disabled={!connected || reset.busy}
            onClick={() => setMoreOpen((open) => !open)}
          >
            {t("computerHandoff.more")}
            <Icon name="chevron" size={12} />
          </Button>
        )}
        {extra}
        <div className={styles.actionsRight}>
          {openSettings && (
            <Button
              variant="secondary"
              className={styles.button}
              disabled={!connected}
              onClick={openSettings}
            >
              <Icon name="settings" size={14} />
              {t("computerHandoff.openSettings")}
            </Button>
          )}
          <Button
            className={`${styles.button} ${styles.go}`}
            loading={task.busy}
            disabled={!connected}
            onClick={() => resolve("continue")}
          >
            {t(bringPrimary ? "computerHandoff.bringContinue" : "computerHandoff.continue")}
          </Button>
        </div>
      </div>
      {moreOpen && showResetTrigger && (
        <div className={styles.moreMenu}>
          <Button
            variant="secondary"
            className={styles.button}
            disabled={!connected || reset.busy}
            onClick={() => {
              setMoreOpen(false);
              reset.ask();
            }}
          >
            <Icon name="refresh" size={14} />
            {t("computerUse.permission.reset")}
          </Button>
        </div>
      )}
    </div>
  );
}

function Errors({ actions }: { actions: ReturnType<typeof useHandoffActions> }) {
  const t = useT();
  if (!actions.task.error && !actions.settingsFailed) return null;
  return (
    <p className={styles.error} role="alert">
      {actions.task.error ? t(actions.task.error) : t("computerHandoff.settingsFailed")}
    </p>
  );
}

/** The one line a card turns into once it is answered. */
export function HandoffResult({ notice }: { notice: ComputerHandoffNotice }) {
  const t = useT();
  if (notice.status === "pending") return null;
  return (
    <p
      className={styles.result}
      role="status"
      data-tone={notice.status === "continued" ? "ok" : undefined}
    >
      <span className={styles.dot} data-tone={notice.status === "continued" ? "ok" : "muted"} />
      {t(resultKeys[notice.status])}
    </p>
  );
}

/**
 * The "come help" card in the chat, after the reply's tool steps. It sits
 * in the
 * reply column under the Bot's own avatar, so it draws none itself; the pill names the Bot.
 */
export const ComputerHandoffCard = memo(function ComputerHandoffCard({
  notice,
  botName,
}: {
  notice: ComputerHandoffNotice;
  botName: string;
}) {
  const t = useT();
  const actions = useHandoffActions(notice);
  const [moreOpen, setMoreOpen] = useState(false);
  const remaining = useLiveCountdown(notice.expiresAt, notice.status === "pending");
  const subtitleKey = SUBTITLES[notice.message]?.[notice.platform];
  const showResetTrigger =
    actions.permissionCard &&
    notice.platform === "darwin" &&
    !actions.reset.confirming &&
    !actions.reset.result &&
    !actions.reset.callFailed;
  const bringPrimary = notice.platform !== "linux" && WINDOW_BRING_MESSAGES.has(notice.message);
  return (
    <div className={styles.row}>
      {notice.status === "pending" ? (
        <div tabIndex={-1} data-chat-awaiting="true">
          <ActionCard
            variant="chat"
            tone="decision"
            title={t("computerHandoff.titleBot", { name: botName })}
            description={subtitleKey ? t(subtitleKey) : undefined}
            icon={<IconTile icon="hand" tone="amber" size="sm" />}
            headerEnd={
              <span className={styles.pill} role="timer">
                {remaining > 0
                  ? t("computerHandoff.waitingTimer", { time: formatCountdown(remaining) })
                  : t("computerHandoff.waiting", { name: botName })}
              </span>
            }
            supplementary={
              showResetTrigger ? (
                <Button
                  variant="ghost"
                  aria-expanded={moreOpen}
                  disabled={!actions.connected || actions.reset.busy}
                  onClick={() => setMoreOpen((open) => !open)}
                >
                  {t("computerHandoff.more")}
                  <Icon name="chevron" size={12} />
                </Button>
              ) : undefined
            }
            dismiss={{
              label: t("computerHandoff.decline"),
              disabled: actions.task.busy || !actions.connected,
              onClick: () => actions.resolve("decline"),
            }}
            alternate={
              actions.openSettings
                ? {
                    label: t("computerHandoff.openSettings"),
                    disabled: !actions.connected,
                    onClick: actions.openSettings,
                  }
                : undefined
            }
            primary={{
              label: t(bringPrimary ? "computerHandoff.bringContinue" : "computerHandoff.continue"),
              loading: actions.task.busy,
              disabled: !actions.connected,
              onClick: () => actions.resolve("continue"),
            }}
          >
            {!isPermission(notice.message) && (
              <span className={styles.app}>
                <IconTile icon="laptop" tone="amber" size="sm" />
                {notice.app.name}
              </span>
            )}
            {actions.permissionCard ? (
              <ol className={styles.steps}>
                <li>
                  <span className={styles.stepNum}>1</span>
                  <span>{t("computerHandoff.step.open")}</span>
                </li>
                <li>
                  <span className={styles.stepNum}>2</span>
                  <span>{t("computerHandoff.step.enable")}</span>
                </li>
                <li>
                  <span className={styles.stepNum}>3</span>
                  <span>{t("computerHandoff.step.continue")}</span>
                </li>
              </ol>
            ) : (
              <p className={styles.say}>{handoffSentence(notice, botName, t)}</p>
            )}
            {moreOpen && showResetTrigger && (
              <div className={styles.moreMenu}>
                <Button
                  variant="secondary"
                  disabled={!actions.connected || actions.reset.busy}
                  onClick={() => {
                    setMoreOpen(false);
                    actions.reset.ask();
                  }}
                >
                  <Icon name="refresh" size={14} />
                  {t("computerUse.permission.reset")}
                </Button>
              </div>
            )}
            {actions.permissionCard && (
              <PermissionResetPanel
                platform={notice.platform}
                reset={actions.reset}
                variant="handoff"
                showTrigger={false}
                onOpenSettings={actions.openSettings}
              />
            )}
            <Errors actions={actions} />
            {!actions.permissionCard && <p className={styles.meta}>{expiryText(notice, t)}</p>}
          </ActionCard>
        </div>
      ) : (
        <HandoffResult notice={notice} />
      )}
    </div>
  );
});

/** The "come help" card in the inbox: the same card, compact. */
export function ComputerHandoffInbox({
  notice,
  meta,
  openChat,
  openBusy,
}: {
  notice: ComputerHandoffNotice;
  meta: string;
  openChat(): void;
  openBusy: boolean;
}) {
  const t = useT();
  const bot = useWorkspace().bots.find((item) => item.id === notice.botId);
  const name = bot?.name ?? t("workspace.botUnknown");
  const actions = useHandoffActions(notice);
  const go = (
    <Button
      variant="ghost"
      className={`${styles.button} ${styles.quiet}`}
      disabled={openBusy}
      onClick={openChat}
    >
      {t("computerHandoff.openChat")}
    </Button>
  );
  return (
    <article className={styles.inboxCard} aria-label={t("computerHandoff.title")}>
      <div className={styles.who}>
        <BotAvatar
          bot={bot}
          size={22}
          label={name}
          state={notice.status === "pending" ? "waiting" : "idle"}
        />
        <strong>{name}</strong>
        <small>{meta}</small>
      </div>
      <p className={`${styles.say} ${styles.compact}`}>{handoffSentence(notice, name, t)}</p>
      {notice.status === "pending" ? (
        <>
          <Actions notice={notice} actions={actions} extra={go} />
          {actions.permissionCard && (
            <PermissionResetPanel
              platform={notice.platform}
              reset={actions.reset}
              variant="handoff"
              showTrigger={false}
              onOpenSettings={actions.openSettings}
            />
          )}
        </>
      ) : (
        <div className={styles.actions}>
          <HandoffResult notice={notice} />
          {go}
        </div>
      )}
      <Errors actions={actions} />
    </article>
  );
}

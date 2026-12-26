import type { Bot } from "@pibot/protocol";
import { BotAvatar, hostPlatform, useT } from "@pibot/renderer-kit";
import {
  Button,
  formatShortcut,
  Icon,
  isShortcutKey,
  isSlashShortcut,
  OneLineText,
  shortcutAriaKeys,
} from "@pibot/ui";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import { Overlay } from "../workspace/Overlay.tsx";
import styles from "./chat.module.css";

const newTopicShortcut = { mod: true, shift: true, key: "O" };
const shortcuts = [
  [{ mod: true, key: "K" }, "chat.shortcut.search"],
  [{ mod: true, key: "N" }, "chat.shortcut.newChat"],
  [{ mod: true, key: "," }, "chat.shortcut.settings"],
  [{ mod: true, key: "L" }, "chat.focusComposer"],
  [newTopicShortcut, "workspace.newTopic"],
  [{ mod: true, key: "F" }, "chat.shortcut.findInChat"],
  [{ mod: true, key: "I" }, "chat.shortcut.toggleTasks"],
  [{ mod: true, shift: true, key: "E" }, "chat.shortcut.widenPane"],
  [{ mod: true, key: "J" }, "chat.focusPendingCard"],
  [{ mod: true, shift: true, key: "T" }, "chat.cycleThinking"],
  [{ mod: true, key: "ArrowDown" }, "chat.shortcut.jumpLatest"],
  [{ mod: true, key: "+ / − / 0" }, "chat.shortcut.textSize"],
  [{ mod: true, key: "/" }, "chat.shortcutList"],
] as const;

export function ChatHeader({
  active,
  name,
  bot,
  onProfile,
  state,
  agentBadge,
  status,
  panelOpen,
  onNewTopic,
  newTopicDisabled,
  changes,
  yolo,
  topics,
  avatar,
  profileLabel,
  profileId = "bot-panel",
  profileDisabled,
}: {
  active?: boolean;
  name: string;
  bot?: Bot;
  onProfile(): void;
  state: "waiting" | "working" | "idle";
  agentBadge?: ReactNode;
  status?: ReactNode;
  panelOpen: boolean;
  onNewTopic(): void;
  newTopicDisabled: boolean;
  /** Stable task, changes and browser navigation in the chat header. */
  changes?: ReactNode;
  /** The conversation's YOLO badge and "more" menu. */
  yolo?: ReactNode;
  topics?: ReactNode;
  avatar?: ReactNode;
  profileLabel?: string;
  profileId?: string;
  profileDisabled?: boolean;
}) {
  const t = useT();
  const platform = hostPlatform();
  const profileButton = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLElement>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.repeat) return;
    if (platform === "darwin" ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)
      return;
    if (document.querySelector("dialog[open]") || header.current?.closest("[inert]")) return;
    if (isShortcutKey(event, "l") && !event.shiftKey) {
      const input = header.current
        ?.closest("main")
        ?.querySelector<HTMLTextAreaElement>("[data-chat-composer-input]");
      if (!input || input.disabled) return;
      event.preventDefault();
      input.focus();
    } else if (
      isShortcutKey(event, "o") &&
      event.shiftKey &&
      !(profileDisabled ?? !bot) &&
      !newTopicDisabled
    ) {
      event.preventDefault();
      onNewTopic();
    } else if (isShortcutKey(event, "j") && !event.shiftKey) {
      const cards = header.current
        ?.closest("main")
        ?.querySelectorAll<HTMLElement>("[data-chat-awaiting]");
      const card =
        cards && [...cards].findLast((candidate) => candidate.getClientRects().length > 0);
      if (!card) return;
      event.preventDefault();
      card.focus({ preventScroll: true });
      card.scrollIntoView({
        block: "center",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      });
    } else if (isSlashShortcut(event)) {
      event.preventDefault();
      setShowShortcuts(true);
    }
  });
  useEffect(() => {
    if (!active) return;
    const listener = (event: KeyboardEvent) => handleShortcut(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [active]);
  return (
    <header ref={header} className={styles.header} data-chat-header>
      <div className={styles.headerLead}>
        {/* The avatar opens the same profile as the name (maintainers 2026-10-29). It stays out of the
            tab order and accessibility tree: the name button is the one labelled control. */}
        <button
          type="button"
          className={`${styles.headerAvatar} ${styles.headerAvatarButton}`}
          tabIndex={-1}
          aria-hidden="true"
          disabled={profileDisabled ?? !bot}
          onClick={() => {
            // The panel returns focus to whatever opened it; that must be the labelled name button.
            const focusOptions: FocusOptions & { focusVisible: boolean } = {
              preventScroll: true,
              focusVisible: false,
            };
            profileButton.current?.focus(focusOptions);
            onProfile();
          }}
        >
          {avatar ?? <BotAvatar bot={bot} size={36} label={name} state={state} />}
        </button>
        <div className={styles.headerIdentity}>
          <div className={styles.headerNameRow}>
            <button
              ref={profileButton}
              type="button"
              data-bot-panel-trigger
              className={styles.profileTrigger}
              aria-label={profileLabel ?? t("workspace.profile")}
              aria-expanded={panelOpen}
              aria-controls={profileId}
              disabled={profileDisabled ?? !bot}
              onClick={onProfile}
              title={name}
            >
              <OneLineText>{name}</OneLineText>
              <Icon name="chevron" size={12} />
            </button>
            {agentBadge && <span className={styles.headerBadge}>{agentBadge}</span>}
          </div>
          <div className={`${styles.headerSubtitle} ${styles.headerSubline}`}>
            {topics && <div className={styles.headerTopic}>{topics}</div>}
            {status}
          </div>
        </div>
      </div>
      {changes}
      {yolo}
      <Button
        variant="pill"
        className={styles.newTopic}
        aria-label={t("workspace.newTopic")}
        title={`${t("workspace.newTopic")} · ${formatShortcut(newTopicShortcut, platform)}`}
        aria-keyshortcuts={shortcutAriaKeys(newTopicShortcut, platform)}
        disabled={(profileDisabled ?? !bot) || newTopicDisabled}
        onClick={onNewTopic}
      >
        <Icon name="plus" size={14} />
        <OneLineText className={styles.newTopicLabel}>{t("workspace.newTopic")}</OneLineText>
      </Button>
      {showShortcuts && active && (
        <Overlay
          icon="info"
          tone="violet"
          title={t("chat.shortcutList")}
          close={() => setShowShortcuts(false)}
        >
          <dl className={styles.chatShortcuts}>
            {shortcuts.map(([shortcut, label]) => (
              <div key={label}>
                <dt>{t(label)}</dt>
                <dd>
                  <kbd>{formatShortcut(shortcut, platform)}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </Overlay>
      )}
    </header>
  );
}

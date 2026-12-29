import { hostPlatform, useNavigation, useSettings } from "@pibot/renderer-kit";
import { Button, formatShortcut, Icon, IconButton } from "@pibot/ui";
import { useEffect, useEffectEvent } from "react";
import chatStyles from "../chat/chat.module.css";
import {
  type ConversationChat,
  sameChat,
  useConversationEnded,
  useVoiceConversation,
} from "./ConversationProvider.tsx";
import styles from "./conversation.module.css";
import { callable } from "./conversation-text.ts";
import { VOICE_SHORTCUT } from "./VoiceButton.tsx";

/**
 * The band above the composer while conversation mode is on: what the microphone is doing, the
 * last thing heard, mute (also ⌘⇧M / Ctrl+Shift+M) and off. In a chat it is not talking to, it
 * names the one it is and offers to talk here instead.
 */
export function ConversationBar({ chat }: { chat: ConversationChat }) {
  const { t, settings } = useSettings();
  const { openSettings } = useNavigation();
  const conversation = useVoiceConversation();
  const ended = useConversationEnded();
  const follow = conversation?.follow;
  const showBand = conversation?.showBand;
  const showComposer = conversation?.showComposer;
  const unbound = !!conversation && !conversation.bound;

  // The first chat on screen with the mode on is the one it talks to.
  const start = useEffectEvent(() => follow?.(chat));
  useEffect(() => {
    if (unbound) start();
  }, [unbound]);
  useEffect(() => showBand?.(), [showBand]);
  const here = !!conversation?.bound && sameChat(conversation.bound, chat);
  // A new topic's choices can still change before the first words are said.
  const keep = useEffectEvent(() => follow?.(chat));
  const draftKey = here && !chat.conversationId ? JSON.stringify(chat.draft ?? null) : undefined;
  useEffect(() => {
    if (draftKey !== undefined) keep();
  }, [draftKey]);

  // Words that cannot be sent go into this composer.
  const { composerKey } = chat;
  useEffect(
    () => (here ? showComposer?.(composerKey) : undefined),
    [here, showComposer, composerKey],
  );

  const caption =
    here && !ended && !conversation?.unsent && conversation?.state !== "off"
      ? conversation?.caption
      : undefined;

  if (ended)
    return (
      <div className={`${chatStyles.band} ${styles.bar}`} data-tone="info" role="status">
        <span className={styles.dot} data-state="off" aria-hidden="true" />
        <span className={styles.text}>{t(`voice.conversation.notice.${ended}`)}</span>
      </div>
    );
  if (!conversation?.bound) return null;
  const { state, notice, heard, unsent, muted, speaking, paused, botName } = conversation;
  const shortcut = formatShortcut(VOICE_SHORTCUT, hostPlatform());
  const muteLabel = t(muted ? "voice.conversation.unmute" : "voice.conversation.mute", {
    shortcut,
  });
  return (
    <div className={`${chatStyles.band} ${styles.bar}`} data-tone="info" role="status">
      <span className={styles.dot} data-state={state} aria-hidden="true" />
      <span className={styles.text}>
        <span className={styles.state}>
          {here
            ? t(`voice.conversation.state.${state}`, { bot: botName })
            : t("voice.conversation.elsewhere", { bot: botName })}
        </span>
        {caption && (
          <span className={styles.heard} aria-hidden={!caption.final}>
            {t(caption.final ? "voice.conversation.heard" : "voice.conversation.preview", {
              text: caption.text,
            })}
          </span>
        )}
        {here && !caption && !unsent && heard && state !== "off" && (
          <span className={styles.heard}>“{heard}”</span>
        )}
        {unsent && (
          <span className={styles.heard}>{t("voice.conversation.heard", { text: unsent })}</span>
        )}
      </span>
      {unsent && (
        <Button variant="pill" onClick={conversation.undo}>
          {t("voice.conversation.undo")}
        </Button>
      )}
      {here && !notice && settings?.voiceNameOnly && !callable(botName) && (
        <span className={styles.problem}>{t("voice.conversation.nameUnavailable")}</span>
      )}
      {notice && (
        <span className={styles.problem}>
          {notice === "not_sent" && conversation.reviewDraft
            ? conversation.reviewDraft
            : t(`voice.conversation.notice.${notice}`)}
          {notice === "denied" || notice === "mic_lost" ? (
            <button
              type="button"
              onClick={() => {
                conversation.dismiss();
                void window.pibotVoice?.openMicrophoneSettings();
              }}
            >
              {t("voice.openMicrophoneSettings")}
            </button>
          ) : notice === "no_model" ? (
            <button
              type="button"
              onClick={() => {
                conversation.dismiss();
                openSettings("voice");
              }}
            >
              {t("voice.openSettings")}
            </button>
          ) : null}
        </span>
      )}
      {!here && (
        <Button
          variant="pill"
          // Nothing said to that chat can end up in this one: it is started anew here.
          onClick={conversation.endForOther}
        >
          {t("voice.conversation.endThere")}
        </Button>
      )}
      {here && paused && (
        <Button variant="pill" onClick={conversation.resume}>
          {t("voice.conversation.resume")}
        </Button>
      )}
      <IconButton
        className={styles.action}
        type="button"
        variant={muted ? "primary" : "ghost"}
        label={muteLabel}
        title={muteLabel}
        aria-pressed={muted}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => conversation.mute(!muted)}
      >
        <Icon name={muted ? "micOff" : "mic"} size={16} />
      </IconButton>
      {speaking && (
        <IconButton
          className={styles.action}
          type="button"
          variant="ghost"
          label={t("voice.conversation.quiet")}
          title={t("voice.conversation.quiet")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={conversation.quiet}
        >
          <Icon name="stop" size={14} />
        </IconButton>
      )}
      <IconButton
        className={styles.action}
        type="button"
        variant="ghost"
        label={t("voice.conversation.off")}
        title={t("voice.conversation.off")}
        onMouseDown={(event) => event.preventDefault()}
        onClick={conversation.off}
      >
        <Icon name="close" size={14} />
      </IconButton>
    </div>
  );
}

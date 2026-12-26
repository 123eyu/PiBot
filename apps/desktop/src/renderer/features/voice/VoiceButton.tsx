import { hostPlatform, useNavigation, useT } from "@pibot/renderer-kit";
import { formatShortcut, Icon, IconButton, type Shortcut } from "@pibot/ui";
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import chatStyles from "../chat/chat.module.css";
import { shouldSend } from "../chat/composer/input.ts";
import { insertDictation } from "./insert-dictation.ts";
import { LiveTextLayer } from "./LiveTextLayer.tsx";
import { useLiveDictation } from "./use-live-dictation.ts";
import { useVoiceRecorder } from "./use-voice-recorder.ts";
import { CONVERSATION_END, useConversationReady, useVoiceInput } from "./use-voice-status.ts";
import styles from "./voice.module.css";

/** ⌘⇧M / Ctrl+Shift+M: free in Chromium and in Pi Bot's own shortcuts. */
export const VOICE_SHORTCUT: Shortcut = { key: "M", mod: true, shift: true };

export function matchesVoiceShortcut(event: KeyboardEvent, mac: boolean) {
  return (
    event.key.toLowerCase() === "m" &&
    event.shiftKey &&
    !event.altKey &&
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  );
}

/**
 * The composer's microphone: present only with voice input on and a model downloaded. Press (or
 * the shortcut) to dictate, press again to stop. With the live model the text appears as the
 * person speaks; with only the accurate one it is inserted at the caret afterwards.
 */
export function VoiceButton({
  disabled,
  input,
  text,
  edit,
}: {
  disabled: boolean;
  input: RefObject<HTMLTextAreaElement | null>;
  text: string;
  /** The composer's own way to change its draft. */
  edit(value: string): void;
}) {
  const t = useT();
  const { model: accurate, recognition } = useVoiceInput();
  // In conversation mode the microphone is always listening; the dictation button steps aside
  // and its shortcut mutes the listener instead.
  const conversation = useConversationReady();
  const how = conversation.on ? undefined : recognition;
  const model = how;
  const afterwards = useVoiceRecorder(how === "accurate" ? accurate : undefined, (spoken) =>
    insertDictation(input.current, text, spoken, edit),
  );
  const live = useLiveDictation({
    enabled: how === "live" || how === "both",
    accurate: how === "both",
    input,
    text,
    edit,
  });
  const voice = how === "accurate" ? afterwards : live;
  const { openSettings } = useNavigation();
  const platform = hostPlatform();
  const [now, setNow] = useState(Date.now);
  const busy =
    voice.phase === "starting" || voice.phase === "transcribing" || voice.phase === "settling";

  useEffect(() => {
    if (voice.phase !== "recording") return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [voice.phase]);

  const key = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      !matchesVoiceShortcut(event, platform === "darwin")
    )
      return;
    // A dialog (settings, a confirmation) owns the keyboard while it is open.
    if (document.querySelector("dialog[open]")) return;
    event.preventDefault();
    if (voice.phase === "recording" || voice.phase === "starting") voice.toggle();
    else if (!disabled && voice.phase === "idle") voice.toggle();
  });
  const cancelKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Escape" && voice.phase !== "idle" && voice.phase !== "transcribing") {
      event.preventDefault();
      event.stopPropagation();
      voice.cancel();
    }
  });
  useEffect(() => {
    if (!model) return;
    const onKey = (event: KeyboardEvent) => {
      cancelKey(event);
      key(event);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [model]);

  // Sending while dictating: the last words settle first, then the message goes out whole.
  const anchor = useRef<HTMLDivElement>(null);
  const dictating = live.phase === "recording" || live.phase === "settling";
  const sendAfter = useEffectEvent((form: HTMLFormElement) => {
    void live.finish().then((done) => {
      if (done) setTimeout(() => form.requestSubmit(), 0);
    });
  });
  const settle = useEffectEvent(() => void live.finish());
  useEffect(() => {
    const box = input.current;
    const form = box?.form;
    if (!dictating || !box || !form) return;
    const hold = (event: Event) => {
      // Other forms on the page, like Find in Chat, have nothing to do with this message.
      if (event.type === "submit" && event.target !== form) return;
      event.preventDefault();
      event.stopPropagation();
      sendAfter(form);
    };
    const enter = (event: KeyboardEvent) => {
      if (event.target !== box || !shouldSend(event, event.isComposing)) return;
      // An open list of mentions or skills takes the plain Enter: it chooses, it does not send.
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
      if (plain && box.hasAttribute("aria-activedescendant")) return;
      hold(event);
    };
    // "Send as…" opens a menu: by the time a choice is made the text is final.
    const menu = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest("[data-composer-actions] button:not([type=submit])") &&
        !anchor.current?.contains(target)
      )
        settle();
    };
    window.addEventListener("submit", hold, true);
    window.addEventListener("keydown", enter, true);
    window.addEventListener("pointerdown", menu, true);
    return () => {
      window.removeEventListener("submit", hold, true);
      window.removeEventListener("keydown", enter, true);
      window.removeEventListener("pointerdown", menu, true);
    };
  }, [dictating, input]);

  const { cancel: cancelRecording, stop: stopRecording } = afterwards;
  const { disable, stop: stopLive } = live;
  useLayoutEffect(() => {
    // Closing keeps the draft. Turning input off must work even if saving the setting fails.
    const off = () => {
      cancelRecording();
      disable();
    };
    const unsubscribe = window.pibotVoice?.onDictationClose(() => {
      stopRecording();
      stopLive();
    });
    window.addEventListener(CONVERSATION_END, off);
    return () => {
      unsubscribe?.();
      window.removeEventListener(CONVERSATION_END, off);
    };
  }, [cancelRecording, disable, stopLive, stopRecording]);

  // Turning voice off or deleting the model mid-recording drops the recording.
  useEffect(() => {
    if (how !== "accurate") afterwards.cancel();
  }, [how, afterwards.cancel]);

  if (!model) return null;
  const shortcut = formatShortcut(VOICE_SHORTCUT, platform);
  const seconds =
    voice.phase === "recording" && voice.startedAt
      ? Math.max(0, Math.floor((now - voice.startedAt) / 1000))
      : 0;
  const label =
    voice.phase === "recording"
      ? t("voice.stop", {
          time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`,
        })
      : voice.phase === "transcribing"
        ? t("voice.transcribing")
        : t("voice.record", { shortcut });
  return (
    <div ref={anchor} className={styles.anchor}>
      {input.current && live.spans.some((span) => !span.settled) && (
        <LiveTextLayer input={input.current} text={text} spans={live.spans} />
      )}
      {/* Words that may still change are not read out; each settled stretch is, once. */}
      <span className={styles.announce} role="status">
        {live.announced}
      </span>
      {voice.notice && (
        <div className={`${chatStyles.band} ${styles.notice}`} data-tone="warn" role="alert">
          <span>{t(`voice.notice.${voice.notice}`)}</span>
          {voice.notice === "denied" && (
            <button
              type="button"
              onClick={() => {
                voice.dismiss();
                void window.pibotVoice?.openMicrophoneSettings();
              }}
            >
              {t("voice.openMicrophoneSettings")}
            </button>
          )}
          {voice.notice === "no_model" && (
            <button
              type="button"
              onClick={() => {
                voice.dismiss();
                openSettings("voice");
              }}
            >
              {t("voice.openSettings")}
            </button>
          )}
          <button type="button" aria-label={t("voice.dismiss")} onClick={voice.dismiss}>
            <Icon name="close" size={12} />
          </button>
        </div>
      )}
      <IconButton
        className={chatStyles.composerButton}
        type="button"
        variant={voice.phase === "recording" ? "primary" : "secondary"}
        label={label}
        title={label}
        aria-pressed={voice.phase === "recording"}
        aria-busy={busy || undefined}
        data-voice-phase={voice.phase}
        // Pressed again while it starts, it takes that back: the microphone may be open already.
        disabled={voice.phase !== "starting" && (busy || (disabled && voice.phase !== "recording"))}
        // Keeps focus (and the caret the text goes to) in the composer.
        onMouseDown={(event) => event.preventDefault()}
        // The live model takes a second or two to load; the first words should not wait for it.
        onPointerEnter={() => {
          if (how !== "accurate" && voice.phase === "idle") window.pibotVoice?.warmDictation();
        }}
        onClick={voice.toggle}
      >
        {voice.phase === "recording" ? (
          <span className={styles.recording}>
            <Icon name="stop" size={16} />
          </span>
        ) : voice.phase === "transcribing" ? (
          <span className={styles.spinner} />
        ) : (
          <Icon name="mic" size={18} />
        )}
      </IconButton>
    </div>
  );
}

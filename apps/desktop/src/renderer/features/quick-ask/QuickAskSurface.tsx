import { createTranslator, resolveLanguage } from "@pibot/i18n";
import { BotAvatar } from "@pibot/renderer-kit";
import { Icon, OneLineText, ThemeProvider } from "@pibot/ui";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { QuickAskScreenshot, QuickAskState } from "../../../shared/quick-ask.ts";
import { BotMenu, QUICK_ASK_MENU_ID, quickAskOptionId } from "./BotMenu.tsx";
import styles from "./quick-ask.module.css";
import { LAST_BOT_KEY, readStorage, writeStorage } from "./quick-ask-storage.ts";
import { useBotMention } from "./use-bot-mention.ts";

const OPEN_AFTER_SEND_KEY = "pibot.quickAsk.openAfterSend";

export function QuickAskSurface() {
  const [state, setState] = useState<QuickAskState>(() => ({
    bots: [],
    theme: "system",
    language: resolveLanguage("system", navigator.language),
    ready: false,
  }));
  const [selectedBotId, setSelectedBotId] = useState<string>(() => readStorage(LAST_BOT_KEY) ?? "");
  const [text, setText] = useState("");
  const [screenshot, setScreenshot] = useState<QuickAskScreenshot | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorKey, setErrorKey] = useState<
    "quickAsk.captureFailed" | "quickAsk.sendFailed" | "quickAsk.unavailable" | null
  >(null);
  const [talkNotice, setTalkNotice] = useState(false);
  const [openAfterSend, setOpenAfterSend] = useState<boolean>(
    () => readStorage(OPEN_AFTER_SEND_KEY) !== "false",
  );

  const frameRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const language = useMemo(
    () => resolveLanguage(state.language, navigator.language),
    [state.language],
  );
  const t = useMemo(() => createTranslator(language), [language]);

  useEffect(() => {
    document.documentElement.dataset.quickAsk = "";
    return () => {
      delete document.documentElement.dataset.quickAsk;
    };
  }, []);

  useEffect(() => {
    const api = window.pibot?.quickAsk;
    if (!api) return;
    const offState = api.onState((next) => {
      setState(next);
    });
    const offFocus = api.onFocus(() => {
      setErrorKey(null);
      setSubmitting(false);
      setTalkNotice(false);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    });
    api.requestState();
    return () => {
      offState();
      offFocus();
    };
  }, []);

  const selectedBot = useMemo(() => {
    if (!state.bots.length) return undefined;
    return (
      state.bots.find((bot) => bot.id === selectedBotId) ??
      state.bots.find((bot) => bot.isMain) ??
      state.bots[0]
    );
  }, [state.bots, selectedBotId]);

  // The first time, the window asks for focus before the Bot list has arrived and the input exists;
  // after a failed send the input comes back from being disabled. Both need the cursor again.
  const inputUsable = state.ready && Boolean(selectedBot) && !submitting;
  useEffect(() => {
    if (inputUsable) textareaRef.current?.focus();
  }, [inputUsable]);

  const chooseBot = useCallback((botId: string) => {
    setSelectedBotId(botId);
    writeStorage(LAST_BOT_KEY, botId);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, []);

  const cycleBot = useCallback(
    (delta: 1 | -1) => {
      if (state.bots.length <= 1) return;
      const currentIndex = Math.max(
        0,
        state.bots.findIndex((bot) => bot.id === selectedBot?.id),
      );
      const nextIndex = (currentIndex + delta + state.bots.length) % state.bots.length;
      const next = state.bots[nextIndex];
      if (next) chooseBot(next.id);
    },
    [state.bots, selectedBot?.id, chooseBot],
  );

  const mention = useBotMention({
    bots: state.bots,
    text,
    setText,
    choose: chooseBot,
    textarea: textareaRef,
  });
  const resetMention = mention.reset;

  // Keep outer floating window height synchronized with card content.
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const sync = () => {
      const measured = Math.ceil(frame.getBoundingClientRect().height);
      if (measured > 0) window.pibot?.quickAsk?.resize(measured);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  // Auto-grow the input up to 4 lines and shrink back cleanly when cleared.
  useLayoutEffect(() => {
    const input = textareaRef.current;
    if (!input) return;
    input.style.height = "auto";
    if (text.length > 0) {
      input.style.height = `${Math.min(input.scrollHeight, 128)}px`;
    }
  }, [text]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        window.pibot?.quickAsk?.hide();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const toggleScreen = useCallback(async () => {
    if (capturing || submitting) return;
    setErrorKey(null);
    if (screenshot) {
      setScreenshot(null);
      textareaRef.current?.focus();
      return;
    }
    const capture = window.pibot?.captureQuickAskScreen ?? window.pibot?.quickAsk?.captureScreen;
    if (!capture) {
      setErrorKey("quickAsk.captureFailed");
      return;
    }
    setCapturing(true);
    try {
      const result = await capture();
      if (result.ok) setScreenshot(result.screenshot);
      else setErrorKey("quickAsk.captureFailed");
    } catch {
      setErrorKey("quickAsk.captureFailed");
    } finally {
      setCapturing(false);
      textareaRef.current?.focus();
    }
  }, [capturing, submitting, screenshot]);

  const canPick = state.bots.length > 1;
  const canSend =
    state.ready &&
    Boolean(selectedBot) &&
    !submitting &&
    !capturing &&
    (Boolean(text.trim()) || Boolean(screenshot));

  const talk = state.talk;
  const talking = talk?.state === "talking";
  const here = Boolean(selectedBot && talking && talk?.botId === selectedBot.id);
  const elsewhere = talking && !here;
  const talkDisabled =
    // Ending must work without a connection too; starting could not be saved.
    (!state.ready && !here) ||
    !selectedBot ||
    submitting ||
    capturing ||
    !talk ||
    !selectedBot.talks ||
    talk.state === "unsupported";
  const talkText = t(talking ? "quickAsk.talkEnd" : "quickAsk.talk");
  const talkAriaLabel = selectedBot
    ? t(
        here
          ? "quickAsk.talkEndLabel"
          : elsewhere
            ? "quickAsk.talkEndElsewhere"
            : "quickAsk.talkLabel",
        { name: selectedBot.name },
      )
    : undefined;
  const talkTitle = !selectedBot
    ? undefined
    : !selectedBot.talks
      ? t("quickAsk.talkNotThisBot", { name: selectedBot.name })
      : talk?.state === "unsupported"
        ? t("voice.unavailable")
        : talkAriaLabel;
  const talkProblem =
    talk?.state === "voice_off"
      ? "quickAsk.voiceOff"
      : talk?.state === "no_models"
        ? "quickAsk.voiceNoModels"
        : null;
  const talkReason =
    state.ready && selectedBot && talkProblem && (talkNotice || state.talkFirst)
      ? talkProblem
      : null;

  const onTalkClick = () => {
    if (!selectedBot || talkDisabled || !talk) return;
    if (talk.state === "voice_off" || talk.state === "no_models") {
      setTalkNotice(true);
      return;
    }
    window.pibot?.quickAsk?.talk(
      here ? { action: "end" } : { action: "start", botId: selectedBot.id },
    );
  };

  const submit = useCallback(async () => {
    if (!canSend || !selectedBot) return;
    const api = window.pibot?.quickAsk;
    if (!api) return;
    setSubmitting(true);
    setErrorKey(null);
    try {
      const reply = await api.submit({
        requestId: crypto.randomUUID(),
        botId: selectedBot.id,
        text: text.trim(),
        openAfterSend,
        ...(screenshot
          ? {
              screenshot: {
                name: screenshot.name,
                mimeType: screenshot.mimeType,
                base64: screenshot.base64,
              },
            }
          : {}),
      });
      if (reply.ok) {
        setText("");
        resetMention();
        setScreenshot(null);
        setErrorKey(null);
      } else {
        setErrorKey(reply.error === "unavailable" ? "quickAsk.unavailable" : "quickAsk.sendFailed");
      }
    } catch {
      setErrorKey("quickAsk.sendFailed");
    } finally {
      setSubmitting(false);
    }
  }, [canSend, selectedBot, text, openAfterSend, screenshot, resetMention]);

  const onInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (!event.shiftKey && mention.onKey(event.key)) {
      event.preventDefault();
      // Esc closes the list only; the window's own Esc handler would hide the whole bar.
      event.stopPropagation();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      cycleBot(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  return (
    <ThemeProvider theme={state.theme}>
      <div ref={frameRef} className={styles.frame}>
        <section className={styles.card} aria-label={t("quickAsk.label")}>
          {!state.ready || !selectedBot ? (
            <div className={styles.askRow}>
              <p className={styles.unavailable} role="status">
                {t("quickAsk.unavailable")}
              </p>
              {talking && (
                <button
                  type="button"
                  className={styles.talkButton}
                  data-active="true"
                  onClick={() => window.pibot?.quickAsk?.talk({ action: "end" })}
                >
                  <Icon name="voice" size={14} />
                  <span>{t("quickAsk.talkEnd")}</span>
                </button>
              )}
            </div>
          ) : (
            <div className={styles.inputWrap}>
              <div className={styles.askRow}>
                <button
                  type="button"
                  className={styles.botChip}
                  disabled={submitting || !canPick}
                  aria-label={t("quickAsk.currentBot", { name: selectedBot.name })}
                  aria-haspopup="listbox"
                  aria-expanded={mention.open}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={mention.toggle}
                >
                  <BotAvatar bot={selectedBot} size={20} />
                  <span className={styles.botName}>{selectedBot.name}</span>
                </button>
                <textarea
                  ref={textareaRef}
                  rows={1}
                  className={styles.textarea}
                  value={text}
                  disabled={submitting}
                  role="combobox"
                  aria-label={t("quickAsk.label")}
                  aria-autocomplete="list"
                  aria-expanded={mention.open}
                  aria-controls={mention.open ? QUICK_ASK_MENU_ID : undefined}
                  aria-activedescendant={
                    mention.open ? quickAskOptionId(mention.active) : undefined
                  }
                  placeholder={t(canPick ? "quickAsk.placeholderPick" : "quickAsk.placeholder", {
                    name: selectedBot.name,
                  })}
                  onChange={(event) =>
                    mention.onChange(event.target.value, event.target.selectionStart)
                  }
                  onCompositionStart={mention.onCompositionStart}
                  onCompositionEnd={(event) =>
                    mention.onCompositionEnd(
                      event.currentTarget.value,
                      event.currentTarget.selectionStart,
                    )
                  }
                  onKeyDown={onInputKeyDown}
                />
                <button
                  type="button"
                  className={styles.talkButton}
                  data-active={here ? "true" : undefined}
                  disabled={talkDisabled}
                  aria-label={talkAriaLabel}
                  title={talkTitle}
                  onClick={onTalkClick}
                >
                  <Icon name="voice" size={14} />
                  <span>{talkText}</span>
                </button>
              </div>
              {screenshot && (
                <div className={styles.attachmentRow}>
                  <span className={styles.attachmentChip}>
                    <img
                      src={screenshot.dataUrl}
                      alt={t("quickAsk.screenAttached")}
                      className={styles.attachmentThumb}
                    />
                    <OneLineText>{t("quickAsk.screenAttached")}</OneLineText>
                    <button
                      type="button"
                      className={styles.removeAttachment}
                      aria-label={t("quickAsk.removeScreen")}
                      onClick={() => {
                        setScreenshot(null);
                        textareaRef.current?.focus();
                      }}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </span>
                </div>
              )}
            </div>
          )}

          {mention.open && (
            <BotMenu
              bots={mention.choices}
              active={mention.active}
              onHover={mention.setActive}
              onPick={mention.pick}
              t={t}
            />
          )}
          {mention.missing && canPick && (
            <p className={styles.missing} role="status">
              {t("quickAsk.noSuchBot", { name: mention.missing })}
            </p>
          )}

          {talkReason && (
            <p className={styles.talkReason} role="status">
              <span>{t(talkReason)}</span>
              <button
                type="button"
                className={styles.talkSettings}
                onClick={() => window.pibot?.quickAsk?.talk({ action: "settings" })}
              >
                {t("voice.openSettings")}
              </button>
            </p>
          )}

          {errorKey && (
            <p className={styles.error} role="alert">
              {t(errorKey)}
            </p>
          )}

          <div className={styles.footer}>
            <div className={styles.footerLeft}>
              <button
                type="button"
                className={styles.screenToggle}
                data-active={screenshot ? "true" : undefined}
                aria-pressed={Boolean(screenshot)}
                disabled={!state.ready || !selectedBot || capturing || submitting}
                onClick={() => void toggleScreen()}
              >
                <Icon name="camera" size={14} />
                <span>{t(capturing ? "quickAsk.capturingScreen" : "quickAsk.attachScreen")}</span>
              </button>
              <label className={styles.openToggle}>
                <input
                  type="checkbox"
                  checked={openAfterSend}
                  onChange={(event) => {
                    const next = event.target.checked;
                    setOpenAfterSend(next);
                    writeStorage(OPEN_AFTER_SEND_KEY, next ? "true" : "false");
                  }}
                />
                <span>{t("quickAsk.openAfterSend")}</span>
              </label>
            </div>
            <div className={styles.footerRight}>
              <span className={styles.hint}>
                {t(
                  mention.open
                    ? "quickAsk.hintList"
                    : canPick
                      ? "quickAsk.hint"
                      : "quickAsk.hintSingle",
                )}
              </span>
              <button
                type="button"
                className={styles.sendButton}
                disabled={!canSend}
                aria-label={t("quickAsk.send")}
                onClick={() => void submit()}
              >
                <Icon name="send" size={14} />
                <span>{t("quickAsk.send")}</span>
              </button>
            </div>
          </div>
        </section>
      </div>
    </ThemeProvider>
  );
}

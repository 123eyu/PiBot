import {
  type AppChoicePauseSchema,
  type Message,
  QUESTION_DISMISSED,
  QUESTION_PASSED_OVER,
} from "@pibot/protocol";
import { useRpc, useT } from "@pibot/renderer-kit";
import { ActionCard, Button, IconTile } from "@pibot/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import cards from "./chat-cards.module.css";
import styles from "./execution.module.css";
import { userQuestionError } from "./user-question-error.ts";

type Pause = ReturnType<typeof AppChoicePauseSchema.parse>;
type AppOption = { name: string; hint?: string };
type Choice = number | "none";
type ErrorKey = ReturnType<typeof userQuestionError>;

export function AppChoiceCard({
  message,
  pause,
}: {
  message: Pick<Message, "id" | "status">;
  pause: Pause;
}) {
  const { peer } = useRpc();
  const t = useT();
  // App names live only in component state: never in a store, cache, draft or log.
  const [apps, setApps] = useState<readonly AppOption[]>();
  const [selected, setSelected] = useState<Choice>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorKey>();
  const [loadError, setLoadError] = useState<ErrorKey>();
  const [answer, setAnswer] = useState<string>();
  const [dismissed, setDismissed] = useState(false);
  const [alreadyAnswered, setAlreadyAnswered] = useState(false);
  const [over, setOver] = useState(false);
  const pending = useRef(false);
  const lifetime = useRef<AbortController | undefined>(undefined);
  const loadingGet = useRef<AbortController | undefined>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another card or connection starts over
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setApps(undefined);
    setSelected(undefined);
    setBusy(false);
    setError(undefined);
    setLoadError(undefined);
    setAnswer(undefined);
    setDismissed(false);
    setAlreadyAnswered(false);
    setOver(false);
    pending.current = false;
    return () => {
      controller.abort();
      loadingGet.current?.abort();
      loadingGet.current = undefined;
    };
  }, [message.id, peer]);

  useEffect(() => {
    if (pause.answer) setApps(undefined);
  }, [pause.answer]);

  const finalAnswer = pause.answer?.text;
  const settled = !!finalAnswer || dismissed || !!answer || alreadyAnswered || over;

  const load = useCallback(async () => {
    const signal = lifetime.current?.signal;
    if (!peer || !signal || signal.aborted || pending.current || loadingGet.current) return;
    const controller = new AbortController();
    loadingGet.current = controller;
    const request = AbortSignal.any([signal, controller.signal]);
    setLoadError(undefined);
    try {
      const result = await peer.call(
        "computer.appChoice.get",
        { messageId: message.id },
        { signal: request, timeoutMs: 10_000 },
      );
      if (request.aborted) return;
      if (result.apps.length === 0) {
        setApps(undefined);
        setOver(true);
        return;
      }
      setApps(result.apps);
      setSelected((current) =>
        typeof current === "number" && current >= result.apps.length ? undefined : current,
      );
    } catch (err) {
      if (request.aborted) return;
      const key = userQuestionError(err);
      if (key === "execution.questionUnavailable" || key === "execution.questionChanged") {
        setApps(undefined);
        setOver(true);
      } else if (key === "execution.questionAlreadyAnswered") {
        setApps(undefined);
        setAlreadyAnswered(true);
      } else {
        // Nobody knows whether it still counts.
        setApps(undefined);
        setLoadError(key);
      }
    } finally {
      if (loadingGet.current === controller) loadingGet.current = undefined;
    }
  }, [message.id, peer]);

  useEffect(() => {
    if (!peer || settled || message.status !== "done") return;
    void load();
    // Re-check when the window comes back: the offer may have expired or been answered elsewhere.
    const refresh = () => void load();
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    // The names must not stay on a page that is only left open.
    const again = setInterval(onVisibility, 60_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(again);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [peer, settled, message.status, load]);

  const prompt = t("execution.appChoicePrompt", { wanted: pause.appChoice.wanted });

  if (settled)
    return (
      <section className={`${styles.questionCard} ${cards.answered}`} role="status">
        <strong>{prompt}</strong>
        <p>
          {finalAnswer === QUESTION_PASSED_OVER
            ? t("execution.questionPassedOver")
            : finalAnswer === QUESTION_DISMISSED
              ? t("workspace.inboxDismissed")
              : finalAnswer
                ? t("execution.questionAnswered", { answer: finalAnswer })
                : dismissed
                  ? t("workspace.inboxDismissed")
                  : answer
                    ? t("execution.questionAnswered", { answer })
                    : alreadyAnswered
                      ? t("execution.questionAlreadyAnswered")
                      : t("execution.appChoiceOver")}
        </p>
      </section>
    );

  if (!apps)
    return (
      <section className={styles.questionCard} role="status">
        <strong>{prompt}</strong>
        {loadError ? (
          <>
            <p role="alert" className={styles.error}>
              {t(loadError)}
            </p>
            <div>
              <Button variant="secondary" disabled={!peer} onClick={() => void load()}>
                {t("common.retry")}
              </Button>
            </div>
          </>
        ) : (
          <p className={styles.hint}>{t("common.loading")}</p>
        )}
      </section>
    );

  const submit = async (close: boolean) => {
    const signal = lifetime.current?.signal;
    if (!peer || !signal || signal.aborted || pending.current || message.status !== "done") return;
    const pick = close || selected === "none" ? null : selected;
    if (pick === undefined) return;
    const picked = pick === null ? undefined : apps[pick];
    if (pick !== null && !picked) return;
    loadingGet.current?.abort();
    loadingGet.current = undefined;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await peer.call(
        "computer.appChoice.pick",
        { messageId: message.id, pick },
        { signal, timeoutMs: 95_000 },
      );
      if (!signal.aborted) {
        setApps(undefined);
        if (pick === null) setDismissed(true);
        else setAnswer(picked?.name);
      }
    } catch (err) {
      if (signal.aborted) return;
      const key = userQuestionError(err);
      if (key === "execution.questionUnavailable" || key === "execution.questionChanged") {
        setApps(undefined);
        setOver(true);
      } else if (key === "execution.questionAlreadyAnswered") {
        // Another window already settled this card; wait for the message update with the answer.
        setApps(undefined);
        setAlreadyAnswered(true);
      } else {
        setError(key);
      }
    } finally {
      if (!signal.aborted) {
        pending.current = false;
        setBusy(false);
      }
    }
  };

  const disabled = !peer || busy || message.status !== "done";
  return (
    <section
      tabIndex={-1}
      aria-label={t("execution.appChoiceTitle")}
      data-chat-awaiting
      onKeyDown={(event) => {
        if (
          !event.nativeEvent.isTrusted ||
          event.target !== event.currentTarget ||
          event.key !== "Enter" ||
          event.repeat ||
          disabled ||
          selected === undefined
        )
          return;
        event.preventDefault();
        void submit(false);
      }}
    >
      <ActionCard
        variant="chat"
        tone="decision"
        title={t("execution.appChoiceTitle")}
        icon={<IconTile icon="star" tone="violet" size="sm" />}
        className={`${styles.questionActionCard} ${cards.question}`}
        dismiss={{
          label: t("workspace.close"),
          disabled,
          onClick: (event) => {
            if (!event.nativeEvent.isTrusted) return;
            void submit(true);
          },
        }}
        primary={{
          label: t(busy ? "execution.questionSubmitting" : "execution.questionContinue"),
          loading: busy,
          disabled: disabled || selected === undefined,
          onClick: (event) => {
            if (!event.nativeEvent.isTrusted) return;
            void submit(false);
          },
        }}
      >
        <strong className={styles.questionPrompt}>{prompt}</strong>
        <fieldset disabled={disabled}>
          <legend className={cards.visuallyHidden}>{t("execution.appChoiceTitle")}</legend>
          {apps.map((app, index) => (
            <label
              key={`${app.name}\n${app.hint ?? ""}`}
              className={`${styles.questionOption} ${cards.option}`}
            >
              <input
                type="radio"
                name={`app-choice-${message.id}`}
                value={String(index)}
                checked={selected === index}
                onChange={(event) => {
                  if (!event.nativeEvent.isTrusted) return;
                  setSelected(index);
                }}
              />
              <span className={styles.questionText}>
                <b>{app.name}</b>
                {app.hint && <small className={styles.questionHint}>{app.hint}</small>}
              </span>
            </label>
          ))}
          <label className={`${styles.questionOption} ${cards.option}`}>
            <input
              type="radio"
              name={`app-choice-${message.id}`}
              value="none"
              checked={selected === "none"}
              onChange={(event) => {
                if (!event.nativeEvent.isTrusted) return;
                setSelected("none");
              }}
            />
            <span className={styles.questionText}>
              <b>{t("execution.appChoiceNone")}</b>
            </span>
          </label>
        </fieldset>
        {error && (
          <p role="alert" className={styles.error}>
            {t(error)}
          </p>
        )}
      </ActionCard>
    </section>
  );
}

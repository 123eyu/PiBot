import type { TranslationKey } from "@pibot/i18n";
import type { BrowserExtensionStatusSchema } from "@pibot/protocol";
import { useNavigation, useRpc, useRpcEvent, useT } from "@pibot/renderer-kit";
import { useRoutineNavigation } from "@pibot/routines/ui";
import { Button, type IconName, IconTile, type Tone } from "@pibot/ui";
import { type CSSProperties, useEffect, useState } from "react";
import type { z } from "zod";
import { browserExtensionStores } from "../../../app/browser-extension-store.ts";
import { BrowserExtensionInstallCard } from "../status/BrowserExtensionInstallCard.tsx";
import type { ChatScreenModel } from "./chat-screen-model.ts";
import { StepCard } from "./StepCard.tsx";
import starter from "./starter-cards.module.css";
import { agentNames, useTeamAgents, WelcomeTeamStep } from "./WelcomeTeamStep.tsx";
import styles from "./welcome-cards.module.css";

type ExtensionStatus = z.infer<typeof BrowserExtensionStatusSchema>;
type Step = "tidy" | "browser" | "team";
type CardTone = Exclude<Tone, "red" | "neutral">;

/** The extension status, kept current; "failed" when the brain could not say. */
function useExtensionStatus() {
  const { peer } = useRpc();
  const [status, setStatus] = useState<ExtensionStatus | "failed">();
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is the retry trigger.
  useEffect(() => {
    if (!peer) return;
    const abort = new AbortController();
    peer
      .call("browserExtension.status", {}, { signal: abort.signal, timeoutMs: 5000 })
      .then(setStatus)
      .catch(() => {
        if (!abort.signal.aborted) setStatus((current) => current ?? "failed");
      });
    return () => abort.abort();
  }, [peer, attempt]);
  useRpcEvent("browserExtension.changed", setStatus);
  return { status, retry: () => setAttempt((value) => value + 1) };
}

/**
 * The empty chat of an ordinary Bot with a model: four things only Pi Bot can do, each ending in a
 * real result (a tidy plan, a page read in the person's browser, a team, a routine). A first-time
 * need (a folder grant, the browser extension, a team's members) opens a plain-words step under the
 * cards instead of a dead end.
 */
export function WelcomeCards({ screen }: { screen: ChatScreenModel }) {
  const t = useT();
  const { openSettings } = useNavigation();
  const { openRoutines } = useRoutineNavigation();
  const { state, busy, sendingBlocked, editText, textarea, send, folders, name, controller } =
    screen;
  const [step, setStep] = useState<Step>();
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<TranslationKey>();
  const extension = useExtensionStatus();
  const agents = useTeamAgents();
  const agent = agents.length ? agentNames(agents, t) : undefined;
  const status = typeof extension.status === "object" ? extension.status : undefined;
  const usable = status?.extension === "connected" && status.preference !== "bot";
  const disabled = busy || sendingBlocked;
  const prefill = (text: string) => {
    editText(text);
    textarea.current?.focus();
  };
  // Connecting the extension from the step finishes the job the card started.
  useEffect(() => {
    if (step !== "browser" || !usable) return;
    setStep(undefined);
    editText(t("welcomeCards.browser.prompt"));
    textarea.current?.focus();
  }, [step, usable, editText, textarea, t]);

  const tidy = async (start: "downloads" | "desktop") => {
    setPicking(true);
    setPickError(undefined);
    try {
      const result = await folders.pickStart(start);
      if (!result) return;
      if ("error" in result) {
        setPickError(result.error);
        return;
      }
      const prompt = t("welcomeCards.tidy.prompt", { folder: result.folder.name });
      if (await send(prompt, [], undefined, true)) {
        setStep(undefined);
      } else {
        setPickError(
          controller.getSnapshot().requestError === "no_model"
            ? "chat.noModel"
            : "welcomeCards.tidy.sendFailed",
        );
      }
    } finally {
      setPicking(false);
    }
  };

  const cards: {
    id: string;
    icon: IconName;
    tone: CardTone;
    title: string;
    detail: string;
    pick(): void;
  }[] = [
    {
      id: "tidy",
      icon: "folder",
      tone: "amber",
      title: t("welcomeCards.tidy.title"),
      detail: t("welcomeCards.tidy.detail"),
      pick: () => setStep("tidy"),
    },
    {
      id: "browser",
      icon: "globe",
      tone: "blue",
      title: t("welcomeCards.browser.title"),
      detail: t(
        usable || !status ? "welcomeCards.browser.detail" : "welcomeCards.browser.detailSetup",
      ),
      pick: () => {
        if (usable) {
          setStep(undefined);
          prefill(t("welcomeCards.browser.prompt"));
        } else setStep("browser");
      },
    },
    {
      id: "team",
      icon: "users",
      tone: "teal",
      title: agent ? t("welcomeCards.team.agentTitle", { agent }) : t("welcomeCards.team.title"),
      detail: agent ? t("welcomeCards.team.agentDetail", { agent }) : t("welcomeCards.team.detail"),
      pick: () => setStep("team"),
    },
    {
      id: "routine",
      icon: "clock",
      tone: "violet",
      title: t("welcomeCards.routine.title"),
      detail: t("welcomeCards.routine.detail"),
      pick: () => {
        setStep(undefined);
        openRoutines("new", state.bot?.id, {
          name: t("welcomeCards.routine.name"),
          instructions: t("welcomeCards.routine.instructions"),
          // Check first: no model and no tokens until the page actually changes.
          triggers: [],
          check: { kind: "web", url: "", intervalMin: 15 },
          notify: "on_attention",
        });
      },
    },
  ];

  return (
    <div className={styles.wrap}>
      <div className={starter.grid}>
        {cards.map((card) => (
          <button
            key={card.id}
            type="button"
            className={`${starter.card} ${styles.card}`}
            style={{ "--starter-c": `var(--avatar-${card.tone})` } as CSSProperties}
            disabled={disabled}
            aria-expanded={card.id === "routine" ? undefined : step === card.id}
            onClick={card.pick}
          >
            <IconTile
              icon={card.icon}
              tone={card.tone}
              size="lg"
              className={`${starter.tile} ${styles.tile}`}
            />
            <span className={styles.text}>
              <span className={styles.title}>{card.title}</span>
              <span className={styles.detail}>{card.detail}</span>
            </span>
          </button>
        ))}
      </div>
      {step === "tidy" && (
        <StepCard icon="folder" tone="amber" title={t("welcomeCards.tidy.stepTitle")}>
          <p className={styles.body}>{t("welcomeCards.tidy.stepBody", { name })}</p>
          {pickError && (
            <p className={styles.failure} role="alert">
              {t(pickError)}
              {pickError === "chat.noModel" && (
                <Button
                  variant="ghost"
                  onClick={
                    screen.state.models.length > 0 && screen.state.bot
                      ? screen.modelsSettings
                      : screen.credentialsSettings
                  }
                >
                  {t("chat.configureModel")}
                </Button>
              )}
            </p>
          )}
          <div className={styles.actions}>
            <Button loading={picking} disabled={disabled} onClick={() => void tidy("downloads")}>
              {t("welcomeCards.tidy.downloads")}
            </Button>
            <Button
              variant="secondary"
              disabled={disabled || picking}
              onClick={() => void tidy("desktop")}
            >
              {t("welcomeCards.tidy.desktop")}
            </Button>
            <Button variant="ghost" disabled={picking} onClick={() => setStep(undefined)}>
              {t("common.cancel")}
            </Button>
          </div>
        </StepCard>
      )}
      {step === "browser" && (
        <BrowserStep
          status={extension.status}
          retry={extension.retry}
          close={() => setStep(undefined)}
          settings={() => openSettings("browser")}
        />
      )}
      {step === "team" && <WelcomeTeamStep agents={agents} close={() => setStep(undefined)} />}
    </div>
  );
}

/** Not connected yet: the install card, or why it cannot be used here and where to change it. */
function BrowserStep({
  status,
  retry,
  close,
  settings,
}: {
  status: ExtensionStatus | "failed" | undefined;
  retry(): void;
  close(): void;
  settings(): void;
}) {
  const t = useT();
  if (!status)
    return (
      <StepCard icon="globe" tone="blue" title={t("welcomeCards.browser.title")}>
        <p className={styles.body} role="status">
          {t("common.loading")}
        </p>
      </StepCard>
    );
  const store = status !== "failed" && status.defaultBrowser?.id;
  if (status !== "failed" && status.preference !== "bot" && store && browserExtensionStores[store])
    return (
      <div className={styles.flush}>
        <BrowserExtensionInstallCard requested={{ onClose: close }} />
      </div>
    );
  const [title, body] =
    status === "failed"
      ? [t("welcomeCards.browser.title"), t("welcomeCards.browser.failed")]
      : status.preference === "bot"
        ? [t("welcomeCards.browser.optedOutTitle"), t("welcomeCards.browser.optedOutBody")]
        : [t("welcomeCards.browser.unsupportedTitle"), t("welcomeCards.browser.unsupportedBody")];
  return (
    <StepCard icon="globe" tone="blue" title={title}>
      <p className={styles.body}>{body}</p>
      <div className={styles.actions}>
        {status === "failed" ? (
          <Button onClick={retry}>{t("common.retry")}</Button>
        ) : (
          <Button onClick={settings}>{t("welcomeCards.browser.settings")}</Button>
        )}
        <Button variant="ghost" onClick={close}>
          {t("common.cancel")}
        </Button>
      </div>
    </StepCard>
  );
}

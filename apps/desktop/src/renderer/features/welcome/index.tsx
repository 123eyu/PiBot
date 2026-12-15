import type { ComputerPermissions } from "@pibot/computer-use-contract/full";
import { credentialStoreKey } from "@pibot/i18n";
import { IdSchema } from "@pibot/protocol";
import { hostPlatform, TaskStatus, useRpc, useSettings, useTask } from "@pibot/renderer-kit";
import {
  type FirstBotHandle,
  type FirstBotHelperSummary,
  type FirstBotStatus,
  FirstBotStep,
} from "@pibot/teams/ui";
import { Button, Icon, IconTile, OneLineText, SegmentedControl } from "@pibot/ui";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { languageSegmentControl } from "../settings/language-options.ts";
import { requirePeer } from "../settings/operations.ts";
import { ModelStep, type ModelStepHandle, type ModelStepStatus } from "./ModelStep.tsx";
import { readPermissionStep, welcomeSteps } from "./permission-step.ts";
import { SystemPermissionsStep } from "./SystemPermissionsStep.tsx";
import {
  type StageExternalAgentState,
  type StageModelState,
  WelcomeStage,
} from "./WelcomeStage.tsx";
import styles from "./welcome.module.css";

// Stable step IDs keep the Bot sub-pages intact when a platform omits system permissions.
const LAST = 4;

/*
 * Granting Screen Recording on macOS needs a restart, which used to send welcome back to step 1.
 * Reaching permissions (or chat) is remembered locally so reopening resumes there without repeating
 * earlier setup steps.
 */
const RESUME_KEY = "pibot.welcome.resume";
// An external agent Bot picked on the model step; the rest of welcome still runs and its last
// step opens that Bot's chat (owner 2026-12-14), so a restart must not create a second one.
const RESUME_AGENT_KEY = "pibot.welcome.agent";
const RESUMABLE = new Set([3, LAST]);
function resumedStep(): number {
  try {
    const saved = localStorage.getItem(RESUME_KEY);
    const value = Number(saved);
    if (RESUMABLE.has(value)) return value;
    // Older builds stored the agent Bot id here and had already finished every other step.
    return IdSchema.safeParse(saved).success ? LAST : 0;
  } catch {
    return 0; // Storage blocked: start from step 1 safely.
  }
}
function resumedAgent(): string | undefined {
  try {
    const legacy = IdSchema.safeParse(localStorage.getItem(RESUME_KEY));
    if (legacy.success) return legacy.data;
    const saved = IdSchema.safeParse(localStorage.getItem(RESUME_AGENT_KEY));
    return saved.success ? saved.data : undefined;
  } catch {
    return undefined;
  }
}
function rememberStep(step: number) {
  try {
    if (RESUMABLE.has(step)) localStorage.setItem(RESUME_KEY, String(step));
  } catch {
    // Not remembering only means a restart begins from step 1 again.
  }
}
function forgetStep() {
  try {
    localStorage.removeItem(RESUME_KEY);
    localStorage.removeItem(RESUME_AGENT_KEY);
  } catch {
    // Nothing to clean up when storage is blocked.
  }
}

const STEP_NAME_KEYS = [
  "welcome.step.intro",
  "welcome.step.model",
  "welcome.step.helper",
  "welcome.step.permissions",
  "welcome.step.chat",
] as const;

const PRIVACY_KEYS = [
  "welcome.privacy.intro",
  "welcome.privacy.model",
  "welcome.privacy.helper",
  "welcome.privacy.permissions",
  "welcome.privacy.chat",
] as const;

const STARTER_KEYS = [
  "welcome.pi.starter.plan",
  "welcome.pi.starter.tidy",
  "welcome.pi.starter.sheet",
  "welcome.pi.starter.learn",
] as const;

export type WelcomeFinish = { initialPrompt?: string; botId?: string };

export function WelcomeFlow({
  onDone: finishWelcome,
}: {
  onDone(result?: WelcomeFinish): void | Promise<void>;
}) {
  const { peer } = useRpc();
  const { t, language, settings, availableLanguagePacks = [], update } = useSettings();
  const task = useTask();
  const reasonId = useId();
  const [step, setStep] = useState<number>(resumedStep);
  const [agentBotId, setAgentBotId] = useState<string | undefined>(resumedAgent);
  useEffect(() => {
    rememberStep(step);
  }, [step]);

  // Warm external-agent detection on Step 0 so Step 1 can show detected agents immediately.
  useEffect(() => {
    if (step !== 0 || !peer) return;
    const controller = new AbortController();
    void peer
      .call("externalAgents.detect", {}, { signal: controller.signal, timeoutMs: 90_000 })
      .catch(() => {
        // ModelStep runs its own detection call; warming is best-effort only.
      });
    return () => controller.abort();
  }, [step, peer]);

  const onDone = useCallback(
    (result?: WelcomeFinish) => {
      void task.run(async () => {
        requirePeer(peer);
        await finishWelcome(result);
        forgetStep();
      });
    },
    [finishWelcome, peer, task],
  );

  const [omitPermissions, setOmitPermissions] = useState(hostPlatform() === "win32");
  // With an external agent instead of a model there is nothing for a helper to run on, so that
  // step is dropped (owner 2026-12-14); permissions stay because agent Bots can operate the computer.
  const steps = welcomeSteps(omitPermissions).filter((id) => !agentBotId || id !== 2);
  const permissionRead = useRef<AbortController | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a retired peer must not navigate from its late status reply.
  useLayoutEffect(() => () => permissionRead.current?.abort(), [peer]);

  const [permissionsReady, setPermissionsReady] = useState(false);
  const [permissionItems, setPermissionItems] = useState<ComputerPermissions["items"]>([]);
  const [stageModel, setStageModel] = useState<StageModelState>({ status: "idle" });
  const [createdHelper, setCreatedHelper] = useState<FirstBotHelperSummary>();
  const [externalAgent, setExternalAgent] = useState<StageExternalAgentState>();

  useEffect(() => {
    if (!agentBotId || !peer) {
      setExternalAgent(undefined);
      return;
    }
    const controller = new AbortController();
    void peer
      .call("bots.list", undefined, { signal: controller.signal, timeoutMs: 10_000 })
      .then((bots) => {
        if (controller.signal.aborted) return;
        const matched = bots.find((bot) => bot.id === agentBotId);
        if (matched) {
          setExternalAgent({
            name: matched.name,
            avatarImage: matched.avatarImage,
            avatarColor: matched.avatarColor,
          });
        }
      })
      .catch(() => {
        // Stage avatar is decorative; fallback cleanly if bot metadata is unavailable.
      });
    return () => controller.abort();
  }, [agentBotId, peer]);

  const afterBot = useCallback(
    (_result?: unknown, helper?: FirstBotHelperSummary) => {
      setCreatedHelper(helper);
      void task.run(async () => {
        permissionRead.current?.abort();
        const request = new AbortController();
        permissionRead.current = request;
        const skip = await readPermissionStep(
          hostPlatform(),
          (signal) =>
            requirePeer(peer).call("computer.permissions", undefined, { signal, timeoutMs: 5_000 }),
          request.signal,
        );
        if (request.signal.aborted) return;
        setOmitPermissions(skip);
        setStep(skip ? LAST : 3);
      });
    },
    [peer, task],
  );

  const startWithAgent = useCallback(
    (botId: string) => {
      try {
        localStorage.setItem(RESUME_AGENT_KEY, botId);
      } catch {
        // Not remembering only means a restart offers to create the agent Bot again.
      }
      setAgentBotId(botId);
      // Pi stays first among pins; the agent the person chose to start with sits right below it.
      void peer
        ?.call("sidebar.update", {
          conversationKey: `dm:${botId}`,
          pinnedAt: new Date().toISOString(),
        })
        .catch(() => {
          // Pinning is a convenience; the Bot and its chat exist either way.
        });
      afterBot();
    },
    [afterBot, peer],
  );

  const modelStep = useRef<ModelStepHandle>(null);
  const [modelStatus, setModelStatus] = useState<ModelStepStatus>({ busy: false, ready: false });
  const botStep = useRef<FirstBotHandle>(null);
  const [botRole, setBotRole] = useState<string>();
  const [botSkipped, setBotSkipped] = useState(false);
  const [botStatus, setBotStatus] = useState<FirstBotStatus>({
    stage: "pick",
    busy: false,
    ready: false,
    skipped: false,
  });

  // Glow the Continue button once when Step 2 becomes ready.
  const prevModelReady = useRef(false);
  const [continueGlow, setContinueGlow] = useState(false);
  useEffect(() => {
    if (step === 1 && modelStatus.ready && !prevModelReady.current) {
      setContinueGlow(true);
      const timer = window.setTimeout(() => setContinueGlow(false), 1200);
      prevModelReady.current = true;
      return () => window.clearTimeout(timer);
    }
    if (!modelStatus.ready || step !== 1) {
      prevModelReady.current = false;
      setContinueGlow(false);
    }
  }, [step, modelStatus.ready]);

  const body = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll back to top when switching steps.
  useLayoutEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [step, botStatus.stage]);

  const stepBusy = (step === 1 && modelStatus.busy) || (step === 2 && botStatus.busy);
  const primaryDisabled =
    !peer ||
    (step === 1 && !modelStatus.ready && !agentBotId) ||
    (step === 2 && !botStatus.ready) ||
    (step === 3 && !permissionsReady);

  const next = useCallback(() => {
    if (step === 1 && agentBotId && !modelStatus.ready) afterBot();
    else if (step === 1) modelStep.current?.next();
    else if (step === 2) botStep.current?.next();
    else if (step === LAST) onDone(agentBotId ? { botId: agentBotId } : undefined);
    else setStep((current) => current + 1);
  }, [step, agentBotId, modelStatus.ready, onDone, afterBot]);

  const back = useCallback(() => {
    if (step === 1) modelStep.current?.back();
    else if (step !== 2 || !botStep.current?.back())
      setStep(steps[Math.max(0, steps.indexOf(step) - 1)] ?? 0);
  }, [step, steps]);

  // Enter continues when the primary action is enabled and focus is not inside a form control.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.defaultPrevented || event.metaKey || event.ctrlKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "BUTTON" ||
          target.tagName === "A" ||
          target.tagName === "SELECT")
      ) {
        return;
      }
      if (!primaryDisabled && !task.busy && !stepBusy) {
        event.preventDefault();
        next();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [primaryDisabled, task.busy, stepBusy, next]);

  const languageControl = languageSegmentControl({
    setting: settings?.language,
    resolvedLanguage: language,
    packs: availableLanguagePacks,
    systemLabel: t("language.system"),
    zhLabel: t("language.zh"),
    enLabel: t("language.en"),
  });

  const activeIndex = Math.max(0, steps.indexOf(step));
  const stepNameKey = STEP_NAME_KEYS[step] ?? "welcome.step.intro";
  const progressLabel = `${t("welcome.progress", { step: activeIndex + 1, total: steps.length })}: ${t(stepNameKey)}`;

  const activeHelper = step === 2 ? botStatus.helper : createdHelper;
  const activeHelperSkipped = step === 2 ? botStatus.skipped : !createdHelper;

  const primaryLabel =
    step === 0
      ? t("welcome.start")
      : step === 2 && botStatus.helper && !botStatus.skipped
        ? t("builtin.firstBot.invite", { name: botStatus.helper.name })
        : step === LAST
          ? t(agentBotId ? "welcome.external.chat" : "welcome.pi.chat")
          : t("common.continue");

  const disabledReason =
    step === 1 && !modelStatus.ready && !agentBotId && modelStatus.reasonKey
      ? t(modelStatus.reasonKey)
      : step === 3 && !permissionsReady
        ? t("welcome.computer.laterNote")
        : undefined;

  const eyebrow =
    step === 0
      ? t("welcome.eyebrow.intro")
      : step === 1
        ? t("welcome.eyebrow.model")
        : step === 2
          ? t("welcome.eyebrow.helper")
          : step === 3
            ? t("welcome.eyebrow.permissions")
            : t("welcome.eyebrow.chat", { step: steps.length });

  const heading =
    step === 0
      ? t("welcome.title")
      : step === 1
        ? t("welcome.model.title")
        : step === 2
          ? t("builtin.firstBot.title")
          : step === 3
            ? t("welcome.computer.title")
            : agentBotId
              ? t("welcome.external.ready")
              : createdHelper
                ? t("welcome.pi.titleWithHelper", { name: createdHelper.name })
                : t("welcome.pi.title");

  const subtitle =
    step === 0
      ? omitPermissions
        ? t("welcome.subtitleNoPerms")
        : t("welcome.subtitle", { count: steps.length - 1 })
      : step === 1
        ? t("welcome.model.subtitle")
        : step === 2
          ? t("builtin.firstBot.subtitle")
          : step === 3
            ? t(
                hostPlatform() === "darwin"
                  ? "welcome.computer.body"
                  : "welcome.computer.bodyOther",
              )
            : agentBotId
              ? t("welcome.external.readyNote")
              : createdHelper
                ? t("welcome.pi.subtitleWithHelper", { name: createdHelper.name })
                : t("welcome.pi.subtitle");

  const privacyKey = PRIVACY_KEYS[step] ?? "welcome.privacy.intro";

  return (
    <main className={styles.root}>
      <WelcomeStage
        step={step}
        model={stageModel}
        helper={activeHelper}
        helperSkipped={activeHelperSkipped}
        externalAgent={externalAgent}
        permissions={permissionItems}
      />

      <section className={styles.decision}>
        <div ref={body} className={styles.body}>
          <div className={styles.content} key={`step-${step}`}>
            <TaskStatus task={task} />
            {/* Mirror the decorative stage's privacy note for screen readers. */}
            <p className={styles.srOnly}>
              {t(privacyKey, { store: t(credentialStoreKey(hostPlatform())) })}
            </p>

            {!(step === 2 && botStatus.stage === "more") && (
              <header className={styles.stepHeader}>
                <span className={styles.eyebrow}>{eyebrow}</span>
                <h1 className={styles.title}>{heading}</h1>
                <p className={styles.subtitle}>{subtitle}</p>
              </header>
            )}

            {step === 0 && (
              <>
                <div className={styles.valueList}>
                  {(
                    [
                      ["team", "users", "violet"],
                      ["local", "home", "teal"],
                      ["approval", "shield", "orange"],
                    ] as const
                  ).map(([value, icon, tone]) => (
                    <div key={value} className={styles.valueRow}>
                      <IconTile icon={icon} tone={tone} size="md" className={styles.valueTile} />
                      <div className={styles.valueText}>
                        <strong>{t(`welcome.value.${value}.title`)}</strong>
                        <p>{t(`welcome.value.${value}.body`)}</p>
                      </div>
                    </div>
                  ))}
                </div>

                <div className={styles.prefsBar}>
                  <div className={styles.prefGroup}>
                    <span className={styles.prefLabel}>{t("language.label")}</span>
                    <SegmentedControl
                      label={t("language.label")}
                      disabled={task.busy || !peer}
                      value={languageControl.value}
                      options={languageControl.options}
                      onValueChange={(nextLanguage) =>
                        void task.run(async () => {
                          requirePeer(peer);
                          await update({ language: nextLanguage });
                        })
                      }
                    />
                  </div>
                  <div className={styles.prefGroup}>
                    <span className={styles.prefLabel}>{t("theme.label")}</span>
                    <SegmentedControl
                      label={t("theme.label")}
                      disabled={task.busy || !peer}
                      value={settings?.theme ?? "system"}
                      options={[
                        { value: "system", label: t("theme.system") },
                        { value: "light", label: t("welcome.theme.lightShort") },
                        { value: "dark", label: t("welcome.theme.darkShort") },
                      ]}
                      onValueChange={(nextTheme) =>
                        void task.run(async () => {
                          requirePeer(peer);
                          await update({ theme: nextTheme });
                        })
                      }
                    />
                  </div>
                </div>
              </>
            )}

            {step === 1 && (
              <ModelStep
                ref={modelStep}
                onStatus={setModelStatus}
                onStageChange={setStageModel}
                onBack={() => setStep(0)}
                onContinue={() => setStep(2)}
                onAgentCreated={startWithAgent}
              />
            )}

            {step === 2 && (
              <FirstBotStep
                ref={botStep}
                initialRole={botRole}
                initialSkipped={botSkipped}
                onRole={(roleId, skipped) => {
                  setBotRole(roleId);
                  setBotSkipped(skipped);
                }}
                onStatus={setBotStatus}
                onFinish={afterBot}
              />
            )}

            {step === 3 && (
              <SystemPermissionsStep
                onReady={setPermissionsReady}
                onItemsChange={setPermissionItems}
              />
            )}

            {step === LAST && !agentBotId && (
              <div className={styles.readyBody}>
                <div className={styles.starterGrid}>
                  {STARTER_KEYS.map((key) => {
                    const text = t(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        className={styles.starterCard}
                        onClick={() => onDone({ initialPrompt: text })}
                      >
                        <Icon name="send" size={14} className={styles.starterIcon} />
                        <span>{text}</span>
                      </button>
                    );
                  })}
                </div>
                <div className={styles.readyTip}>
                  <Icon name="info" size={15} className={styles.readyTipIcon} />
                  <span>
                    {createdHelper
                      ? t("welcome.pi.footerTipWithHelper", { name: createdHelper.name })
                      : t("welcome.pi.footerTip")}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        <footer className={styles.footer}>
          <ol className={styles.stepper} aria-label={progressLabel}>
            {steps.map((stepId, idx) => {
              const done = idx < activeIndex;
              const current = stepId === step;
              const name = t(STEP_NAME_KEYS[stepId] ?? "welcome.step.intro");
              return (
                <li
                  key={stepId}
                  className={styles.stepItem}
                  aria-current={current ? "step" : undefined}
                  data-done={done || undefined}
                >
                  <span className={styles.stepBadge} aria-hidden="true">
                    {done ? <Icon name="check" size={11} /> : idx + 1}
                  </span>
                  <span className={styles.stepName}>
                    <OneLineText>{name}</OneLineText>
                  </span>
                </li>
              );
            })}
          </ol>

          <div className={styles.footerRight}>
            {disabledReason && (
              <span id={reasonId} className={styles.footerReason}>
                {disabledReason}
              </span>
            )}
            <div className={styles.footerActions}>
              {step > 0 && (
                <Button variant="ghost" disabled={task.busy || stepBusy} onClick={back}>
                  <Icon name="back" size={14} />
                  <OneLineText>{t("common.back")}</OneLineText>
                </Button>
              )}
              {step === 1 && !modelStatus.ready && !agentBotId && (
                <Button
                  variant="secondary"
                  disabled={!peer || task.busy || stepBusy}
                  onClick={() => onDone()}
                >
                  {t("welcome.model.later")}
                </Button>
              )}
              {step === 3 && !permissionsReady && (
                <Button variant="secondary" disabled={task.busy} onClick={() => setStep(LAST)}>
                  <OneLineText>{t("welcome.computer.later")}</OneLineText>
                </Button>
              )}
              <Button
                className={`${styles.primaryAction} ${continueGlow ? styles.primaryGlow : ""}`}
                loading={task.busy || stepBusy}
                disabled={step < LAST ? primaryDisabled : false}
                aria-describedby={disabledReason ? reasonId : undefined}
                onClick={next}
              >
                <OneLineText>{primaryLabel}</OneLineText>
                <Icon name="chevronRight" size={14} />
              </Button>
            </div>
          </div>
        </footer>
      </section>
    </main>
  );
}

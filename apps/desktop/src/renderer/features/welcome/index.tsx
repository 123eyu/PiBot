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
import {
  type CreatedExternalAgent,
  ExternalAgentsSection,
  useInstalledExternalAgents,
} from "./ExternalAgentsInline.tsx";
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
// An external agent Bot invited during welcome; remembered locally so a macOS Screen Recording
// restart resumes with the same Bot instead of losing it.
const RESUME_AGENT_KEY = "pibot.welcome.agent";
// Whether Pi has a configured model from Step 1, preserved across macOS Screen Recording restarts.
const RESUME_PI_MODEL_KEY = "pibot.welcome.piModel";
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
function resumedPiModel(hasResumedAgent: boolean): boolean {
  try {
    const saved = localStorage.getItem(RESUME_PI_MODEL_KEY);
    if (saved === "1") return true;
    if (saved === "0") return false;
    return resumedStep() >= 3 && !hasResumedAgent;
  } catch {
    return false;
  }
}
function rememberStep(step: number) {
  try {
    if (RESUMABLE.has(step)) localStorage.setItem(RESUME_KEY, String(step));
  } catch {
    // Not remembering only means a restart begins from step 1 again.
  }
}
function rememberPiModel(configured: boolean) {
  try {
    localStorage.setItem(RESUME_PI_MODEL_KEY, configured ? "1" : "0");
  } catch {
    // Not remembering only means a restart begins from step 1 again.
  }
}
function forgetStep() {
  try {
    localStorage.removeItem(RESUME_KEY);
    localStorage.removeItem(RESUME_AGENT_KEY);
    localStorage.removeItem(RESUME_PI_MODEL_KEY);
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

const EXTERNAL_STARTER_KEYS = [
  "welcome.external.starter.explore",
  "welcome.external.starter.review",
  "welcome.external.starter.debug",
  "welcome.external.starter.test",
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
  const [piModelConfigured, setPiModelConfigured] = useState<boolean>(() =>
    resumedPiModel(Boolean(resumedAgent())),
  );
  const [readyTarget, setReadyTarget] = useState<"pi" | "external">("pi");
  const [externalAgentBusy, setExternalAgentBusy] = useState(false);
  const { agents: installedExternalAgents, addedKeys: detectedAddedKeys } =
    useInstalledExternalAgents();
  useEffect(() => {
    rememberStep(step);
  }, [step]);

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
  const steps = welcomeSteps(omitPermissions);
  const permissionRead = useRef<AbortController | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a retired peer must not navigate from its late status reply.
  useLayoutEffect(() => () => permissionRead.current?.abort(), [peer]);

  const [permissionsReady, setPermissionsReady] = useState(false);
  const [permissionItems, setPermissionItems] = useState<ComputerPermissions["items"]>([]);
  const [stageModel, setStageModel] = useState<StageModelState>({ status: "idle" });
  const [createdHelper, setCreatedHelper] = useState<FirstBotHelperSummary>();
  const [externalAgent, setExternalAgent] = useState<StageExternalAgentState>();

  const handleStageModel = useCallback((next: StageModelState) => {
    setStageModel((current) =>
      current.status === next.status &&
      current.providerName === next.providerName &&
      current.modelName === next.modelName &&
      current.via === next.via
        ? current
        : next,
    );
  }, []);

  const handlePermissionItems = useCallback((next: ComputerPermissions["items"]) => {
    setPermissionItems((current) =>
      current.length === next.length &&
      current.every(
        (item, index) => item.kind === next[index]?.kind && item.status === next[index]?.status,
      )
        ? current
        : next,
    );
  }, []);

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

  const handleExternalAgentCreated = useCallback(
    (agent: CreatedExternalAgent) => {
      try {
        localStorage.setItem(RESUME_AGENT_KEY, agent.botId);
      } catch {
        // Not remembering only means a restart offers to add the agent Bot again.
      }
      setAgentBotId(agent.botId);
      setExternalAgent({
        id: agent.id,
        name: agent.name,
        avatarImage: agent.avatarImage,
        avatarColor: agent.avatarColor,
      });
      // Pi stays first among pins; the invited external agent sits right below it.
      void peer
        ?.call("sidebar.update", {
          conversationKey: `dm:${agent.botId}`,
          pinnedAt: new Date().toISOString(),
        })
        .catch(() => {
          // Pinning is a convenience; the Bot and its chat exist either way.
        });
    },
    [peer],
  );

  const handleModelContinue = useCallback(() => {
    setPiModelConfigured(true);
    rememberPiModel(true);
    setStep(2);
  }, []);

  const handleSkipModelForExternal = useCallback(() => {
    setPiModelConfigured(false);
    rememberPiModel(false);
    setStep(2);
  }, []);

  const modelStep = useRef<ModelStepHandle>(null);
  const [modelStatus, setModelStatus] = useState<ModelStepStatus>({ busy: false, ready: false });
  const handleModelStatus = useCallback((next: ModelStepStatus) => {
    setModelStatus((current) =>
      current.busy === next.busy &&
      current.ready === next.ready &&
      current.reasonKey === next.reasonKey
        ? current
        : next,
    );
  }, []);
  const botStep = useRef<FirstBotHandle>(null);
  const [botRole, setBotRole] = useState<string>();
  const [botSkipped, setBotSkipped] = useState(false);
  const handleBotRole = useCallback((roleId: string | undefined, skipped: boolean) => {
    setBotRole(roleId);
    setBotSkipped(skipped);
  }, []);
  const [botStatus, setBotStatus] = useState<FirstBotStatus>({
    stage: "pick",
    busy: false,
    ready: false,
    skipped: false,
  });

  const hasPiModel = step === 1 ? modelStatus.ready : piModelConfigured;
  const readyCase = agentBotId ? (hasPiModel ? "both" : "external") : "pi";

  // Glow the Continue button once when Step 1 (or external-only Step 2) becomes ready.
  const prevStepReady = useRef(false);
  const [continueGlow, setContinueGlow] = useState(false);
  const glowReady =
    (step === 1 && modelStatus.ready) || (step === 2 && !hasPiModel && !!agentBotId);
  useEffect(() => {
    if (glowReady && !prevStepReady.current) {
      setContinueGlow(true);
      const timer = window.setTimeout(() => setContinueGlow(false), 1200);
      prevStepReady.current = true;
      return () => window.clearTimeout(timer);
    }
    if (!glowReady) {
      prevStepReady.current = false;
      setContinueGlow(false);
    }
  }, [glowReady]);

  const body = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll back to top when switching steps.
  useLayoutEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [step, botStatus.stage]);

  const stepBusy =
    (step === 1 && modelStatus.busy) || (step === 2 && (botStatus.busy || externalAgentBusy));
  const primaryDisabled =
    !peer ||
    (step === 1 && !modelStatus.ready) ||
    (step === 2 && (hasPiModel ? !botStatus.ready : !agentBotId)) ||
    (step === 3 && !permissionsReady);

  const next = useCallback(() => {
    if (step === 1) modelStep.current?.next();
    else if (step === 2 && !hasPiModel) afterBot();
    else if (step === 2) botStep.current?.next();
    else if (step === LAST) {
      if (readyCase === "external" && agentBotId) onDone({ botId: agentBotId });
      else if (readyCase === "both" && readyTarget === "external" && agentBotId)
        onDone({ botId: agentBotId });
      else onDone();
    } else setStep((current) => current + 1);
  }, [step, hasPiModel, readyCase, readyTarget, agentBotId, onDone, afterBot]);

  const back = useCallback(() => {
    if (step === 1) modelStep.current?.back();
    else if (step !== 2 || !hasPiModel || !botStep.current?.back())
      setStep(steps[Math.max(0, steps.indexOf(step) - 1)] ?? 0);
  }, [step, steps, hasPiModel]);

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

  const activeHelper = hasPiModel ? (step === 2 ? botStatus.helper : createdHelper) : undefined;
  const activeHelperSkipped = hasPiModel ? (step === 2 ? botStatus.skipped : !createdHelper) : true;

  const primaryLabel =
    step === 0
      ? t("welcome.start")
      : step === 2 && hasPiModel && botStatus.helper && !botStatus.skipped
        ? t("builtin.firstBot.invite", { name: botStatus.helper.name })
        : step === LAST
          ? readyCase === "both"
            ? t("welcome.both.startChat")
            : readyCase === "external"
              ? externalAgent
                ? t("welcome.external.chatNamed", { name: externalAgent.name })
                : t("welcome.external.chat")
              : t("welcome.pi.chat")
          : t("common.continue");

  const disabledReason =
    step === 1 && !modelStatus.ready && modelStatus.reasonKey
      ? t(modelStatus.reasonKey)
      : step === 2 && !hasPiModel && !agentBotId
        ? t("welcome.external.needOneToContinue")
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
            ? t("welcome.eyebrow.permissionsStep", { step: activeIndex + 1 })
            : t("welcome.eyebrow.chat", { step: steps.length });

  const heading =
    step === 0
      ? t("welcome.title")
      : step === 1
        ? t("welcome.model.title")
        : step === 2
          ? hasPiModel
            ? t("builtin.firstBot.title")
            : t("welcome.external.stepTitle")
          : step === 3
            ? t("welcome.computer.title")
            : readyCase === "both" && externalAgent
              ? t("welcome.both.readyTitle", { name: externalAgent.name })
              : readyCase === "external"
                ? externalAgent
                  ? t("welcome.external.readyNamed", { name: externalAgent.name })
                  : t("welcome.external.ready")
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
          ? hasPiModel
            ? t("builtin.firstBot.subtitle")
            : t("welcome.external.stepSubtitle")
          : step === 3
            ? t(
                hostPlatform() === "darwin"
                  ? "welcome.computer.body"
                  : "welcome.computer.bodyOther",
              )
            : readyCase === "both"
              ? t("welcome.both.readySubtitle")
              : readyCase === "external"
                ? externalAgent
                  ? t("welcome.external.readyStarterSubtitle", { name: externalAgent.name })
                  : t("welcome.external.readyNote")
                : createdHelper
                  ? t("welcome.pi.subtitleWithHelper", { name: createdHelper.name })
                  : t("welcome.pi.subtitle");

  const privacyKey = PRIVACY_KEYS[step] ?? "welcome.privacy.intro";

  const activeStarterKeys =
    readyCase === "external" || (readyCase === "both" && readyTarget === "external")
      ? EXTERNAL_STARTER_KEYS
      : STARTER_KEYS;

  const starterTargetBotId =
    readyCase === "external" || (readyCase === "both" && readyTarget === "external")
      ? agentBotId
      : undefined;

  return (
    <main className={styles.root}>
      <WelcomeStage
        step={step}
        model={stageModel}
        hasPiModel={hasPiModel}
        helper={activeHelper}
        helperSkipped={activeHelperSkipped}
        externalAgent={externalAgent}
        readyTarget={readyCase === "both" ? readyTarget : undefined}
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

            {!(step === 2 && hasPiModel && botStatus.stage === "more") && (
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
                onStatus={handleModelStatus}
                onStageChange={handleStageModel}
                onBack={() => setStep(0)}
                onContinue={handleModelContinue}
                hasDetectedExternalAgents={installedExternalAgents.length > 0}
                onSkipForExternalAgent={handleSkipModelForExternal}
              />
            )}

            {step === 2 && hasPiModel && (
              <div className={styles.helperStepStack}>
                <FirstBotStep
                  ref={botStep}
                  initialRole={botRole}
                  initialSkipped={botSkipped}
                  onRole={handleBotRole}
                  onStatus={setBotStatus}
                  onFinish={afterBot}
                />
                {botStatus.stage !== "more" && installedExternalAgents.length > 0 && (
                  <ExternalAgentsSection
                    agents={installedExternalAgents}
                    addedKeys={detectedAddedKeys}
                    showHeading
                    disabled={task.busy || botStatus.busy}
                    onBusyChange={setExternalAgentBusy}
                    onCreated={handleExternalAgentCreated}
                  />
                )}
              </div>
            )}

            {step === 2 && !hasPiModel && (
              <div className={styles.helperStepStack}>
                <ExternalAgentsSection
                  agents={installedExternalAgents}
                  addedKeys={detectedAddedKeys}
                  showHeading={false}
                  disabled={task.busy}
                  onBusyChange={setExternalAgentBusy}
                  onCreated={handleExternalAgentCreated}
                />
                <p className={styles.inlineSubNote}>
                  {t("welcome.external.backToModelNote")}{" "}
                  <button
                    type="button"
                    className={styles.textButton}
                    disabled={task.busy || externalAgentBusy}
                    onClick={() => setStep(1)}
                  >
                    {t("welcome.external.backToModelLink")}
                  </button>
                </p>
              </div>
            )}

            {step === 3 && (
              <SystemPermissionsStep
                onReady={setPermissionsReady}
                onItemsChange={handlePermissionItems}
              />
            )}

            {step === LAST && (
              <div className={styles.readyBody}>
                {readyCase === "both" && externalAgent && (
                  <div className={styles.readySwitchRow}>
                    <SegmentedControl
                      label={t("welcome.both.pickFirstLabel")}
                      disabled={task.busy || !peer}
                      value={readyTarget}
                      options={[
                        { value: "pi", label: t("welcome.both.chatPiFirst") },
                        {
                          value: "external",
                          label: t("welcome.both.chatAgentFirst", { name: externalAgent.name }),
                        },
                      ]}
                      onValueChange={setReadyTarget}
                    />
                  </div>
                )}

                <div className={styles.starterGrid}>
                  {activeStarterKeys.map((key) => {
                    const text = t(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        className={styles.starterCard}
                        onClick={() =>
                          onDone(
                            starterTargetBotId
                              ? { botId: starterTargetBotId, initialPrompt: text }
                              : { initialPrompt: text },
                          )
                        }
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
                    {readyCase === "external"
                      ? t("welcome.external.piLaterFootnote")
                      : readyCase === "both" && externalAgent
                        ? createdHelper
                          ? t("welcome.both.footerTipWithHelper", {
                              agent: externalAgent.name,
                              helper: createdHelper.name,
                            })
                          : t("welcome.both.footerTip", { agent: externalAgent.name })
                        : createdHelper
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
              {step === 1 && !modelStatus.ready && (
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

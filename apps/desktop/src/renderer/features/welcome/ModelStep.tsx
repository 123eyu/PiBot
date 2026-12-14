import { ExternalAgentsCategory, useAgents } from "@pibot/external-agents/ui";
import {
  agentDescriptor,
  type DetectedAgent,
  isAgentVersionOld,
  type KnownAgentId,
} from "@pibot/external-agents-contract";
import {
  configuredTextModels,
  groupedProviderCatalog,
  ProviderForm,
  providerCatalog,
  providerGroups,
} from "@pibot/models/ui";
import {
  ARK_AGENT_PLAN_AUTO_MODEL,
  ARK_AGENT_PLAN_ID,
  CHATGPT_PLAN_PROVIDER,
  isSponsorProvider,
  MAGPIE_PROVIDER,
  magpiePort,
  providerFamily,
} from "@pibot/protocol";
import {
  modelDisplayName,
  Overlay,
  TaskStatus,
  useComboboxText,
  useModelOptions,
  useRpc,
  useSettings,
  useT,
  useTask,
} from "@pibot/renderer-kit";
import {
  Button,
  Chip,
  Combobox,
  Icon,
  type IconName,
  IconTile,
  OneLineText,
  type Tone,
} from "@pibot/ui";
import {
  type Ref,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { NetworkProxySettings } from "../settings/network-proxy.tsx";
import {
  choosePiModel,
  configureOllama,
  providerIdentity,
  requirePeer,
  SetupError,
  writeCredential,
} from "../settings/operations.ts";
import { ChatGPTInline } from "./ChatGPTInline.tsx";
import { looksLikeApiKey } from "./key-detect.ts";
import { OllamaSetup } from "./OllamaSetup.tsx";
import { OpenRouterInline } from "./OpenRouterInline.tsx";
import { QuickKeySetup } from "./QuickKeySetup.tsx";
import { OPENROUTER_START_MODEL, RECOMMENDED_ROUTE } from "./RecommendedSetup.tsx";
import { useModelDirectory } from "./useModelDirectory.ts";
import type { StageModelState } from "./WelcomeStage.tsx";
import styles from "./welcome.module.css";

type Mode = "recommended" | "chatgpt" | "local" | "provider" | "magpie" | "sponsor";
const OPENROUTER = "openrouter";

function formatDetectedLabel(entry: DetectedAgent & { agentId: KnownAgentId }) {
  const name = agentDescriptor(entry.agentId).name;
  const match = entry.version ? /\b[vV]?(\d+\.\d+)(?:\.\d+)?/.exec(entry.version) : null;
  return match?.[1] ? `${name} ${match[1]}` : name;
}

const OTHER_ROUTES = [
  {
    id: "chatgpt",
    label: "chatgpt.title",
    note: "welcome.model.chatgptNote",
    icon: "message",
    tone: "green",
  },
  {
    id: "local",
    label: "welcome.model.local",
    note: "welcome.model.localNote",
    icon: "box",
    tone: "teal",
  },
  {
    id: "provider",
    label: "welcome.model.apiKey",
    note: "welcome.model.apiKeyShort",
    icon: "key",
    tone: "blue",
  },
] as const satisfies readonly {
  id: Exclude<Mode, "recommended">;
  label: string;
  note: string;
  icon: IconName;
  tone: Tone;
}[];

export interface ModelStepHandle {
  back(): void;
  next(): void;
}
export interface ModelStepStatus {
  busy: boolean;
  ready: boolean;
  reasonKey?:
    | "welcome.model.continueNeedModel"
    | "welcome.model.continueWaitingBrowser"
    | "welcome.model.continueWaitingOllama";
}

export function ModelStep({
  ref,
  onStatus,
  onStageChange,
  onBack,
  onContinue,
  onAgentCreated,
}: {
  ref: Ref<ModelStepHandle>;
  onStatus(status: ModelStepStatus): void;
  onStageChange?(stage: StageModelState): void;
  onBack(): void;
  onContinue(): void;
  onAgentCreated?(botId: string): void;
}) {
  const { peer } = useRpc();
  const { language, network } = useSettings();
  const t = useT();
  const route = RECOMMENDED_ROUTE;
  const externalAgents = useAgents();
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  // OpenRouter is expanded by default so the user sees one immediate decision on arrival.
  const [mode, setMode] = useState<Mode>("recommended");
  const [selection, setSelection] = useState<{ epoch: number; identity: string }>();
  const [model, setModel] = useState("");
  const [waitingBrowser, setWaitingBrowser] = useState(false);
  const [proxyOpen, setProxyOpen] = useState(false);
  const [systemProxy, setSystemProxy] = useState<string>();
  const [incomingKey, setIncomingKey] = useState<{ seq: number; value: string }>();
  const pasteSeq = useRef(0);

  const taskScope = JSON.stringify([route.provider, mode, selection?.identity, model]);
  const task = useTask(taskScope);
  const confirmation = useTask(taskScope);
  const directory = useModelDirectory();
  const {
    epoch,
    data: current,
    loading,
    failed,
    ollama,
    magpie,
    detecting,
    refresh,
    detect,
  } = directory;
  const busy = task.busy || confirmation.busy;
  const isBusy = useCallback(() => task.isBusy() || confirmation.isBusy(), [task, confirmation]);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<{ action(): void }>();
  const [localModel, setLocalModel] = useState("");
  const providers = current?.providers ?? [];
  const magpieDetected = magpie?.running === true;
  const allCatalog = providerCatalog(providers, t("setup.customLabel"), t("models.payAsYouGo"), t);
  const magpieProvider = allCatalog.find(
    (entry) => entry.id === MAGPIE_PROVIDER.id && entry.available,
  );
  const magpieSelected =
    mode === "magpie" ||
    (selection?.epoch === epoch &&
      !!magpieProvider &&
      selection.identity === providerIdentity(magpieProvider));
  const catalog = allCatalog.filter(
    (entry) => entry.id !== MAGPIE_PROVIDER.id || magpieDetected || magpieSelected,
  );
  const sponsors = catalog.filter((entry) => isSponsorProvider(entry.id) && entry.available);
  const recommended = catalog.find(
    (entry) => entry.id === route.provider && entry.auth === "apiKey" && entry.available,
  );
  const plan = catalog.find((entry) => entry.id === CHATGPT_PLAN_PROVIDER && entry.available);
  const chatgptOffered = !current || !!plan?.chatgpt?.available;
  const onPlan = plan?.chatgpt?.state === "connected";

  useEffect(() => {
    let live = true;
    void window.pibot
      ?.systemProxy?.()
      .then((value) => {
        if (live && value) setSystemProxy(value);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const routes = [
    ...(magpieDetected && magpieProvider
      ? [
          {
            id: "magpie" as const,
            label: "models.magpie.welcomeTitle" as const,
            note: "models.magpie.welcomeNote" as const,
            mark: { icon: "laptop" as const },
            tone: "violet" as const,
          },
        ]
      : []),
    {
      id: "recommended" as const,
      label: route.label,
      note: route.note,
      mark: route.mark,
      tone: route.tone,
    },
    ...OTHER_ROUTES.filter((item) => item.id !== "chatgpt" || chatgptOffered).map((item) => ({
      ...item,
      mark: { icon: item.icon },
    })),
  ];

  const chosen =
    mode === "recommended"
      ? recommended
      : mode === "magpie"
        ? magpieProvider
        : selection?.epoch === epoch
          ? catalog.find(
              (entry) => providerIdentity(entry) === selection.identity && entry.available,
            )
          : undefined;

  const models = configuredTextModels(providers, current?.models ?? []).filter(
    (entry) =>
      (entry.provider !== MAGPIE_PROVIDER.id || magpieDetected || magpieSelected) &&
      (mode === "sponsor"
        ? entry.provider === chosen?.id
        : mode === "local"
          ? entry.provider === "ollama"
          : mode === "magpie"
            ? entry.provider === MAGPIE_PROVIDER.id
            : mode === "recommended"
              ? entry.provider === route.provider
              : mode === "chatgpt"
                ? onPlan && entry.provider === CHATGPT_PLAN_PROVIDER
                : chosen
                  ? entry.provider === chosen.id
                  : true),
  );

  const grouped = groupedProviderCatalog(catalog);
  const chosenTile =
    chosen &&
    grouped.find(
      (entry) =>
        providerIdentity(entry) === providerIdentity(chosen) ||
        (providerFamily(entry.id) && providerFamily(entry.id) === providerFamily(chosen.id)),
    );
  const providerOptions = providerGroups
    .filter((group) => group !== "all")
    .flatMap((group) => grouped.filter((entry) => entry.group === group && entry.auth !== "oauth"))
    .map((entry) => ({
      value: providerIdentity(entry),
      label: `${entry.name}${entry.auth === "apiKey" ? "" : ` · ${t(entry.auth === "custom" && ["ollama", "lmstudio", "vllm"].includes(entry.id) ? "models.auth.local" : `models.auth.${entry.auth}`)}`}${entry.available ? "" : ` · ${t("common.comingSoon")}`}`,
      group: t(`models.group.${providerGroups.find((group) => group === entry.group) ?? "other"}`),
      keywords: [entry.id, entry.name, entry.auth, t(`models.auth.${entry.auth}`)],
      disabled: !entry.available,
    }));

  const starting =
    mode === "recommended"
      ? recommended
      : mode === "provider" &&
          ((chosen?.id === OPENROUTER && chosen.auth === "apiKey") ||
            chosen?.id === ARK_AGENT_PLAN_ID)
        ? chosen
        : undefined;
  const startValue =
    starting &&
    JSON.stringify([
      starting.id,
      starting.freeModel?.id ??
        (starting.id === ARK_AGENT_PLAN_ID
          ? ARK_AGENT_PLAN_AUTO_MODEL
          : starting.id === OPENROUTER
            ? OPENROUTER_START_MODEL
            : route.model),
    ]);
  const fallbackFirst =
    !model &&
    models.length > 0 &&
    (mode === "recommended" || mode === "chatgpt" || mode === "provider")
      ? JSON.stringify([models[0]?.provider, models[0]?.id])
      : "";
  const modelValue =
    model ||
    (startValue && models.some((entry) => JSON.stringify([entry.provider, entry.id]) === startValue)
      ? startValue
      : fallbackFirst);
  const selected = models.find(
    (entry) => JSON.stringify([entry.provider, entry.id]) === modelValue,
  );
  const freeStart =
    !model &&
    !!selected &&
    selected.provider === starting?.id &&
    selected.id === starting.freeModel?.id;
  const options = useModelOptions(
    models,
    providers.filter(
      (entry) => entry.selectedAuth === undefined || entry.selectedAuth === entry.auth,
    ),
    true,
  );
  const comboboxText = useComboboxText();

  const refreshForm = useCallback(async () => {
    await refresh();
  }, [refresh]);

  useLayoutEffect(() => {
    if (!directory.current()) return;
    setDirty(false);
    setPending(undefined);
    setSelection(undefined);
    setMode("recommended");
    setModel("");
  }, [directory.current]);

  useLayoutEffect(() => setLocalModel(ollama?.models[0]?.id ?? ""), [ollama]);

  const configureLocalModel = useCallback(
    (targetId?: string) => {
      const pick = targetId ?? localModel;
      if (!ollama?.running || !pick || isBusy() || pending || !directory.current()) return;
      void task.run(async () => {
        const signal = directory.signal();
        await configureOllama(requirePeer(peer), ollama.baseUrl, pick, signal);
        const fresh = await refresh();
        signal.throwIfAborted();
        if (
          !configuredTextModels(fresh.providers, fresh.models).some(
            (entry) => entry.provider === "ollama" && entry.id === pick,
          )
        )
          throw new SetupError("setup.noModels");
        setModel(JSON.stringify(["ollama", pick]));
      });
    },
    [ollama, localModel, pending, directory, task, peer, refresh, isBusy],
  );

  // Poll Ollama quietly while the user is waiting on the Local card so newly installed models appear automatically.
  const waitingForOllama = mode === "local" && (!ollama?.running || !ollama.models.length);
  useEffect(() => {
    if (!waitingForOllama || !peer) return;
    const timer = window.setInterval(() => {
      void detect();
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [waitingForOllama, peer, detect]);

  // Auto-configure the first detected Ollama model when the user is on the Local card.
  const autoConfiguredOllama = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (mode !== "local") {
      autoConfiguredOllama.current = undefined;
      return;
    }
    const first = ollama?.running ? ollama.models[0]?.id : undefined;
    if (!first || selected?.provider === "ollama" || autoConfiguredOllama.current === first) return;
    autoConfiguredOllama.current = first;
    configureLocalModel(first);
  }, [mode, ollama, selected, configureLocalModel]);

  // Global Step 2 paste shortcut: pasting something that looks like an API key selects "I have an API key".
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      const text = event.clipboardData?.getData("text") ?? "";
      if (!looksLikeApiKey(text)) return;
      event.preventDefault();
      pasteSeq.current += 1;
      setDirty(false);
      setPending(undefined);
      setModel("");
      setMode("provider");
      setIncomingKey({ seq: pasteSeq.current, value: text.trim() });
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  const onDirtyChange = useCallback(
    (value: boolean) => {
      if (directory.current()) setDirty(value);
    },
    [directory.current],
  );

  const formTask = {
    ...task,
    busy: busy || !!pending,
    run: (action: () => Promise<void>) =>
      pending || confirmation.isBusy() ? Promise.resolve() : task.run(action),
  };

  const request = (action: () => void) => {
    if (busy || isBusy() || !directory.current()) return;
    if (dirty) setPending({ action });
    else action();
  };

  const changeMode = (next: Mode) => {
    if (mode === next) return;
    request(() => {
      setDirty(false);
      setSelection(undefined);
      setModel("");
      setMode(next);
    });
  };

  const useSystemProxy = useCallback(async () => {
    if (!peer || !systemProxy) return;
    await writeCredential(() =>
      requirePeer(peer).call(
        "network.setConfig",
        { enabled: true, address: systemProxy, clearCredentials: false },
        { timeoutMs: 30_000 },
      ),
    );
  }, [peer, systemProxy]);

  const locked = busy || !!pending;
  const routeName = useId();
  const modelPicker = (
    <div className={styles.inlineStack}>
      <Combobox
        {...comboboxText}
        label={t("models.defaultModel")}
        placeholder={t("setup.chooseModel")}
        options={options}
        value={selected ? modelValue : ""}
        disabled={busy || loading || failed || dirty || !!pending || !models.length}
        onValueChange={setModel}
      />
      {!models.length && <p className={styles.inlineSubNote}>{t("models.noConfigured")}</p>}
    </div>
  );

  const canConfirm =
    !!peer &&
    !!selected &&
    !loading &&
    !failed &&
    !dirty &&
    !pending &&
    !busy &&
    !task.error &&
    (mode !== "local" || selected.id === localModel);
  const ready = canConfirm && !confirmation.error;
  const reasonKey = ready
    ? undefined
    : waitingBrowser
      ? ("welcome.model.continueWaitingBrowser" as const)
      : waitingForOllama
        ? ("welcome.model.continueWaitingOllama" as const)
        : ("welcome.model.continueNeedModel" as const);

  useLayoutEffect(() => onStatus({ busy, ready, reasonKey }), [onStatus, busy, ready, reasonKey]);

  useEffect(() => {
    if (!onStageChange) return;
    if (selected) {
      const prov = catalog.find((entry) => entry.id === selected.provider);
      onStageChange({
        status: "connected",
        modelName: modelDisplayName(selected.name),
        providerName: prov?.name ?? selected.provider,
        via: selected.provider === OPENROUTER,
      });
    } else if (waitingBrowser) {
      onStageChange({
        status: "waiting-browser",
        providerName: mode === "chatgpt" ? t("chatgpt.title") : t("welcome.model.openrouter"),
      });
    } else if (waitingForOllama) {
      onStageChange({ status: "waiting-ollama", providerName: "Ollama" });
    } else {
      onStageChange({ status: "idle" });
    }
  }, [onStageChange, selected, catalog, waitingBrowser, waitingForOllama, mode, t]);

  const confirm = () => {
    if (!canConfirm || !selected || isBusy() || !directory.current()) return;
    const signal = AbortSignal.any([directory.signal(), AbortSignal.timeout(30_000)]);
    void confirmation.run(async () => {
      const fresh = await refresh();
      signal.throwIfAborted();
      if (
        !configuredTextModels(fresh.providers, fresh.models).some(
          (entry) => entry.provider === selected.provider && entry.id === selected.id,
        )
      )
        throw new SetupError("setup.noModels");
      if (selected.provider === MAGPIE_PROVIDER.id) {
        const port = magpiePort(
          fresh.providers.find((entry) => entry.id === MAGPIE_PROVIDER.id)?.baseUrl ?? "",
        );
        if (port === undefined) throw new SetupError("models.magpie.modelsUnavailable");
        const gateway = await requirePeer(peer).call(
          "local.detectMagpie",
          { port },
          { signal, timeoutMs: 3000 },
        );
        if (!gateway.running) throw new SetupError("models.magpie.modelsUnavailable");
      }
      await choosePiModel(requirePeer(peer), selected.provider, selected.id, signal);
      signal.throwIfAborted();
      if (directory.current()) onContinue();
    });
  };

  useImperativeHandle(ref, () => ({
    back: () => request(onBack),
    next: () => {
      if (ready) confirm();
    },
  }));

  const proxyStatusText =
    network?.enabled && network.address
      ? t("welcome.model.proxyStatusCustom", { address: network.address })
      : systemProxy
        ? t("welcome.model.proxyStatusSystem")
        : t("welcome.model.proxyStatusDirect");

  const installedAgents = externalAgents.agents.filter(
    (entry): entry is DetectedAgent & { agentId: KnownAgentId } =>
      entry.agentId !== "custom" &&
      entry.installed &&
      !isAgentVersionOld(entry.version, agentDescriptor(entry.agentId).minimumVersion),
  );
  const detectedAgentCopy = (() => {
    if (!onAgentCreated || !installedAgents.length) return undefined;
    const labels = installedAgents.slice(0, 2).map(formatDetectedLabel);
    const list =
      labels.length === 1
        ? (labels[0] ?? "")
        : language === "zh"
          ? labels.join("、")
          : installedAgents.length === 2
            ? `${labels[0]} and ${labels[1]}`
            : labels.join(", ");
    const lead =
      installedAgents.length === 1
        ? t("welcome.model.detectedAgentsOne", { agents: list })
        : installedAgents.length === 2
          ? t("welcome.model.detectedAgentsMany", { agents: list })
          : t("welcome.model.detectedAgentsMore", { agents: list, count: installedAgents.length });
    const action =
      installedAgents.length === 1
        ? t("welcome.model.detectedAgentsActionOne")
        : t("welcome.model.detectedAgentsActionMany");
    return { lead, action };
  })();

  return (
    <div className={styles.modelStep}>
      <TaskStatus task={task} />
      <TaskStatus task={confirmation} />
      {confirmation.error && (
        <div className={styles.inlineActions}>
          <Button variant="secondary" disabled={!canConfirm} onClick={confirm}>
            <OneLineText>{t("setup.retryModelConfirmation")}</OneLineText>
          </Button>
        </div>
      )}
      {pending && (
        <section role="alert" className={styles.discardCard}>
          <p>{t("setup.discardProvider")}</p>
          <div className={styles.inlineActions}>
            <Button variant="secondary" disabled={busy} onClick={() => setPending(undefined)}>
              <OneLineText>{t("common.cancel")}</OneLineText>
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                if (isBusy() || !directory.current()) return;
                const action = pending.action;
                setPending(undefined);
                setDirty(false);
                action();
              }}
            >
              <OneLineText>{t("setup.discard")}</OneLineText>
            </Button>
          </div>
        </section>
      )}
      {loading && !current && (
        <p role="status" className={styles.inlineNote}>
          {t("setup.loading")}
        </p>
      )}
      {failed && (
        <div role="alert" className={styles.statusBox} data-tone="warn">
          <Icon name="info" size={15} className={styles.statusIcon} />
          <div className={styles.statusContent}>
            <p>{t("setup.failed")}</p>
          </div>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() =>
              void refresh().catch(() => {
                // Retry failure stays visible via failed state.
              })
            }
          >
            <OneLineText>{t("setup.retry")}</OneLineText>
          </Button>
        </div>
      )}

      {/* Detected external agents row: shown above the recommended route only when at least one is installed. */}
      {detectedAgentCopy && (
        <button
          type="button"
          className={styles.detectedAgentsBar}
          data-welcome-agents
          disabled={locked}
          onClick={() => request(() => setAgentPickerOpen(true))}
        >
          <Icon name="terminal" size={15} className={styles.detectedAgentsIcon} />
          <span className={styles.detectedAgentsText}>
            <span>{detectedAgentCopy.lead}</span>
            {language === "zh" ? "" : " "}
            <strong
              className={styles.detectedAgentsAction}
              data-nowrap={language === "zh" || undefined}
            >
              {detectedAgentCopy.action}&nbsp;→
            </strong>
          </span>
        </button>
      )}

      {/* Stacked single-column radio cards: clicking a card expands its controls inline inside it. */}
      <fieldset className={styles.routeList} aria-label={t("welcome.model.route")}>
        {routes.map((card) => {
          const checked = mode === card.id;
          return (
            <div
              key={card.id}
              className={styles.routeCard}
              data-checked={checked || undefined}
              data-disabled={locked || undefined}
            >
              <label className={styles.routeHead}>
                <IconTile {...card.mark} tone={card.tone} size="md" className={styles.routeTile} />
                <span className={styles.routeText}>
                  <strong>
                    <OneLineText>{t(card.label)}</OneLineText>
                    {card.id === "recommended" && (
                      <Chip tone="violet">{t("welcome.model.recommendedTag")}</Chip>
                    )}
                  </strong>
                  <span>{t(card.note)}</span>
                </span>
                <input
                  type="radio"
                  className={styles.radio}
                  name={routeName}
                  value={card.id}
                  checked={checked}
                  disabled={locked}
                  onChange={() => changeMode(card.id)}
                />
              </label>

              {checked && card.id === "recommended" && (
                <OpenRouterInline
                  provider={recommended}
                  task={formTask}
                  refresh={refreshForm}
                  onDirtyChange={onDirtyChange}
                  selected={selected}
                  freeStart={freeStart}
                  value={modelValue}
                  options={options}
                  disabled={busy || loading || failed || !!pending}
                  change={setModel}
                  systemProxy={systemProxy}
                  onUseSystemProxy={useSystemProxy}
                  onOpenManualProxy={() => setProxyOpen(true)}
                  onSwitchOllama={() => changeMode("local")}
                  onWaitingChange={setWaitingBrowser}
                />
              )}

              {checked && card.id === "chatgpt" && plan && (
                <ChatGPTInline
                  provider={plan}
                  refresh={refreshForm}
                  selected={selected}
                  value={modelValue}
                  options={options}
                  disabled={busy || loading || failed || !!pending}
                  change={setModel}
                  onUseOpenRouter={() => changeMode("recommended")}
                  onWaitingChange={setWaitingBrowser}
                />
              )}

              {checked && card.id === "local" && (
                <OllamaSetup
                  result={ollama}
                  selected={localModel}
                  configuredModel={selected?.provider === "ollama" ? selected : undefined}
                  busy={busy || !!pending}
                  detecting={detecting}
                  change={(next) => {
                    setLocalModel(next);
                    setModel("");
                  }}
                  configure={configureLocalModel}
                />
              )}

              {checked && card.id === "provider" && (
                <QuickKeySetup
                  epoch={epoch}
                  catalog={catalog}
                  providerOptions={providerOptions}
                  chosen={chosen}
                  chosenTile={chosenTile}
                  task={formTask}
                  refresh={refresh}
                  onDirtyChange={onDirtyChange}
                  onSelectProvider={(identity) => {
                    if (
                      !catalog.some(
                        (entry) => providerIdentity(entry) === identity && entry.available,
                      )
                    )
                      return;
                    request(() => {
                      setDirty(false);
                      setModel("");
                      setSelection({ epoch, identity });
                    });
                  }}
                  selected={selected}
                  modelValue={modelValue}
                  modelOptions={options}
                  onModelChange={setModel}
                  disabled={busy || loading || failed || !!pending}
                  incomingKey={incomingKey}
                />
              )}

              {checked && card.id === "magpie" && magpieProvider && (
                <div className={styles.inlineBody}>
                  <ProviderForm
                    key={`${epoch}:${providerIdentity(magpieProvider)}`}
                    provider={magpieProvider}
                    task={formTask}
                    refresh={refreshForm}
                    onDirtyChange={onDirtyChange}
                    compact
                    hideTechnical
                  />
                  {modelPicker}
                </div>
              )}
            </div>
          );
        })}
      </fieldset>

      {sponsors.length > 0 && (
        <fieldset className={styles.routeList} data-sponsor-category>
          <legend className={styles.routeCategory}>{t("models.sponsor.section")}</legend>
          {sponsors.map((sponsor) => {
            const checked = mode === "sponsor" && chosen?.id === sponsor.id;
            return (
              <div
                key={sponsor.id}
                className={styles.routeCard}
                data-checked={checked || undefined}
                data-disabled={locked || undefined}
              >
                <label className={styles.routeHead}>
                  <IconTile icon="globe" tone="orange" size="md" className={styles.routeTile} />
                  <span className={styles.routeText}>
                    <strong>
                      <OneLineText>{sponsor.name}</OneLineText>
                      <Chip tone="violet">{t("models.sponsor.label")}</Chip>
                    </strong>
                    <span>{t("welcome.model.sponsorSubtitle")}</span>
                  </span>
                  <input
                    type="radio"
                    className={styles.radio}
                    name={routeName}
                    value={sponsor.id}
                    checked={checked}
                    disabled={locked}
                    onChange={() =>
                      request(() => {
                        setDirty(false);
                        setModel("");
                        setSelection({ epoch, identity: providerIdentity(sponsor) });
                        setMode("sponsor");
                      })
                    }
                  />
                </label>
                {checked && chosen && (
                  <div className={styles.inlineBody}>
                    <ProviderForm
                      key={`${epoch}:${providerIdentity(chosen)}`}
                      provider={chosen}
                      task={formTask}
                      refresh={refreshForm}
                      onDirtyChange={onDirtyChange}
                      compact
                      hideTechnical
                      saved={modelPicker}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </fieldset>
      )}

      {mode !== "local" && !magpieSelected && (
        <div className={styles.proxyBar}>
          <div className={styles.proxyLine}>
            <Icon name="globe" size={14} className={styles.proxyIcon} />
            <span>{proxyStatusText}</span>
            <span>·</span>
            <button
              type="button"
              className={styles.textButton}
              aria-expanded={proxyOpen}
              onClick={() => setProxyOpen((open) => !open)}
            >
              {t("welcome.model.proxyChange")}
            </button>
          </div>
          {proxyOpen && (
            <div className={styles.proxyDrawer}>
              <p className={styles.inlineSubNote}>{t("welcome.model.proxyHint")}</p>
              <NetworkProxySettings />
            </div>
          )}
        </div>
      )}
      {agentPickerOpen && onAgentCreated && (
        <Overlay
          icon="bot"
          tone="violet"
          title={t("externalAgents.category")}
          close={() => setAgentPickerOpen(false)}
        >
          <ExternalAgentsCategory
            onCreated={(botId) => {
              setAgentPickerOpen(false);
              onAgentCreated(botId);
            }}
          />
        </Overlay>
      )}
    </div>
  );
}

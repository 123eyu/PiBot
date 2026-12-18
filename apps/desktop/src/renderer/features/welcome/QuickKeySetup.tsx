import { ProviderForm, ProviderRegion, type Task } from "@pibot/models/ui";
import type { ModelInfo, Provider } from "@pibot/protocol";
import { modelDisplayName, TaskStatus, useComboboxText, useRpc, useT } from "@pibot/renderer-kit";
import { Button, Combobox, type ComboboxOption, Icon, OneLineText } from "@pibot/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { providerIdentity, requirePeer, saveKey, testProvider } from "../settings/operations.ts";
import { detectProviderFromKey, providerConsoleUrl } from "./key-detect.ts";
import styles from "./welcome.module.css";

interface QuickKeyResult {
  kind: "ok";
  providerId: string;
  providerName: string;
  modelCount: number;
  keyHint?: string;
}

interface QuickKeyInvalid {
  kind: "invalid";
  providerId: string;
  providerName: string;
  consoleUrl?: string;
}

interface QuickKeyAmbiguous {
  kind: "ambiguous";
  providerIds: string[];
}

interface QuickKeyUnknown {
  kind: "unknown";
}

type QuickState =
  | { kind: "idle" }
  | { kind: "detecting"; providerName?: string }
  | QuickKeyResult
  | QuickKeyInvalid
  | QuickKeyAmbiguous
  | QuickKeyUnknown;

export interface QuickKeySetupProps {
  epoch: number;
  catalog: Provider[];
  providerOptions: ComboboxOption[];
  chosen?: Provider;
  chosenTile?: Provider;
  task: Task;
  refresh(): Promise<{ providers: Provider[]; models: ModelInfo[] }>;
  onDirtyChange(dirty: boolean): void;
  onSelectProvider(identity: string): void;
  onProviderSaved?(providerId: string): void;
  selected?: ModelInfo;
  modelValue: string;
  modelOptions: ComboboxOption[];
  onModelChange(value: string): void;
  disabled: boolean;
  /** Non-empty when Step 2's global paste handler captured an API key. */
  incomingKey?: { seq: number; value: string };
}

/**
 * Paste-first API key setup for Welcome Step 2:
 * auto-detects the provider from key format, tests it via the main/brain process,
 * clears the raw key immediately, and falls back to the full 48-provider list on demand.
 */
export function QuickKeySetup({
  epoch,
  catalog,
  providerOptions,
  chosen,
  chosenTile,
  task,
  refresh,
  onDirtyChange,
  onSelectProvider,
  onProviderSaved,
  selected,
  modelValue,
  modelOptions,
  onModelChange,
  disabled,
  incomingKey,
}: QuickKeySetupProps) {
  const t = useT();
  const { peer } = useRpc();
  const comboboxText = useComboboxText();
  const [fullList, setFullList] = useState(false);
  const [rawKey, setRawKey] = useState("");
  const [quickState, setQuickState] = useState<QuickState>({ kind: "idle" });
  const [pickingModel, setPickingModel] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastSeq = useRef(0);
  // Temporarily holds an ambiguous key in memory only while the user picks among matching providers.
  const pendingKeyRef = useRef("");

  const clearPendingKey = useCallback(() => {
    pendingKeyRef.current = "";
    setRawKey("");
    onDirtyChange(false);
  }, [onDirtyChange]);

  useEffect(() => {
    return () => {
      pendingKeyRef.current = "";
    };
  }, []);

  const verifyWithProvider = useCallback(
    async (providerId: string, secret: string) => {
      if (!peer || task.blocked) return;
      const entry = catalog.find((item) => item.id === providerId && item.auth === "apiKey");
      if (!entry) {
        setQuickState({ kind: "unknown" });
        return;
      }
      setQuickState({ kind: "detecting", providerName: entry.name });
      onSelectProvider(providerIdentity(entry));
      await task.run(async () => {
        const rpc = requirePeer(peer);
        let saved: Awaited<ReturnType<typeof saveKey>>;
        try {
          saved = await saveKey(rpc, entry.id, secret);
        } finally {
          pendingKeyRef.current = "";
          setRawKey("");
          onDirtyChange(false);
        }
        try {
          const tested = await testProvider(rpc, entry.id, saved.freeModel);
          const fresh = await refresh();
          const freshProvider = fresh.providers.find(
            (p) => p.id === entry.id && p.auth === "apiKey",
          );
          const providerModels = fresh.models.filter(
            (m) => m.provider === entry.id && m.input.includes("text"),
          );
          if (providerModels[0]) {
            onModelChange(JSON.stringify([providerModels[0].provider, providerModels[0].id]));
          }
          setQuickState({
            kind: "ok",
            providerId: entry.id,
            providerName: entry.name,
            modelCount: tested.modelCount ?? providerModels.length,
            keyHint: freshProvider?.keyHint,
          });
        } catch {
          // Invalid keys are never kept stored on disk.
          await rpc.call("providers.remove", { providerId: entry.id, auth: "apiKey" }).catch(() => {
            // Best-effort cleanup if removal itself fails.
          });
          await refresh();
          setQuickState({
            kind: "invalid",
            providerId: entry.id,
            providerName: entry.name,
            consoleUrl: providerConsoleUrl(entry.id),
          });
        }
      });
    },
    [catalog, onDirtyChange, onModelChange, onSelectProvider, peer, refresh, task],
  );

  const handleKeyInput = useCallback(
    (candidate: string) => {
      const trimmed = candidate.trim();
      if (!trimmed) {
        setQuickState({ kind: "idle" });
        pendingKeyRef.current = "";
        return;
      }
      const detected = detectProviderFromKey(trimmed, catalog);
      if (detected.kind === "exact") {
        void verifyWithProvider(detected.providerId, trimmed);
        return;
      }
      if (detected.kind === "ambiguous") {
        pendingKeyRef.current = trimmed;
        onDirtyChange(true);
        setQuickState({ kind: "ambiguous", providerIds: detected.providerIds });
        return;
      }
      pendingKeyRef.current = "";
      setQuickState({ kind: "unknown" });
    },
    [catalog, onDirtyChange, verifyWithProvider],
  );

  useEffect(() => {
    if (!incomingKey || incomingKey.seq === lastSeq.current) return;
    lastSeq.current = incomingKey.seq;
    setFullList(false);
    setRawKey(incomingKey.value);
    handleKeyInput(incomingKey.value);
  }, [incomingKey, handleKeyInput]);

  if (fullList) {
    const modelPicker = (
      <div className={styles.inlineStack}>
        <Combobox
          {...comboboxText}
          label={t("models.defaultModel")}
          placeholder={t("setup.chooseModel")}
          options={modelOptions}
          value={selected ? modelValue : ""}
          disabled={disabled || !modelOptions.length}
          onValueChange={onModelChange}
        />
        {!modelOptions.length && <p className={styles.inlineSubNote}>{t("models.noConfigured")}</p>}
      </div>
    );
    return (
      <div className={styles.inlineBody}>
        <div className={styles.inlineStack}>
          <div>
            <button
              type="button"
              className={styles.backTextButton}
              disabled={disabled}
              onClick={() => setFullList(false)}
            >
              <Icon name="back" size={14} />
              <span>{t("welcome.model.keyBackToPaste")}</span>
            </button>
          </div>
          <Combobox
            {...comboboxText}
            label={t("models.provider")}
            placeholder={t("setup.chooseProvider")}
            options={providerOptions}
            value={chosenTile ? providerIdentity(chosenTile) : ""}
            disabled={disabled}
            onValueChange={onSelectProvider}
          />
          {chosen && (
            <ProviderRegion
              provider={chosen}
              providers={catalog}
              disabled={disabled}
              change={(region) => onSelectProvider(providerIdentity(region))}
            />
          )}
          {chosen && (
            <>
              <ProviderForm
                key={`${epoch}:${providerIdentity(chosen)}`}
                provider={chosen}
                task={task}
                refresh={async () => {
                  await refresh();
                }}
                onDirtyChange={onDirtyChange}
                onSaved={onProviderSaved}
                compact
                hideTechnical={chosen.auth === "apiKey"}
                saved={chosen.auth === "apiKey" ? modelPicker : undefined}
              />
              {chosen.auth !== "oauth" && <TaskStatus task={task} />}
            </>
          )}
          {chosen && chosen.auth !== "apiKey" && (
            <>
              <p className={styles.inlineSubNote}>{t("setup.onboardingProviderNote")}</p>
              {modelPicker}
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.inlineBody}>
      <form
        className={styles.inlineStack}
        onSubmit={(event) => {
          event.preventDefault();
          handleKeyInput(rawKey);
        }}
      >
        <input
          ref={inputRef}
          type="password"
          autoComplete="new-password"
          className={styles.quickKeyInput}
          aria-label={t("models.apiKey")}
          placeholder={
            quickState.kind === "ok" && quickState.keyHint
              ? `••••••••••••${quickState.keyHint}`
              : t("welcome.model.keyPlaceholder")
          }
          value={rawKey}
          disabled={disabled || task.blocked}
          data-invalid={quickState.kind === "invalid" || undefined}
          onChange={(event) => {
            setRawKey(event.target.value);
            if (quickState.kind === "invalid" || quickState.kind === "unknown") {
              setQuickState({ kind: "idle" });
            }
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text");
            if (pasted.trim()) {
              event.preventDefault();
              setRawKey(pasted.trim());
              handleKeyInput(pasted.trim());
            }
          }}
        />

        {quickState.kind === "detecting" && (
          <p className={styles.waitingLine} role="status" aria-live="polite">
            <span className={styles.spinner} aria-hidden="true" />
            <span>{t("welcome.model.keyDetecting")}</span>
          </p>
        )}

        {quickState.kind === "ok" && (
          <div className={styles.statusBox} data-tone="ok" role="status" aria-live="polite">
            <Icon name="check" size={15} className={styles.statusIcon} />
            <div className={styles.statusContent}>
              <strong>
                {t("welcome.model.keyDetectedTitle", { provider: quickState.providerName })}
              </strong>
              <p>
                {selected
                  ? t(
                      quickState.modelCount === 1
                        ? "welcome.model.keyDetectedModels.one"
                        : "welcome.model.keyDetectedModels",
                      {
                        count: quickState.modelCount,
                        name: modelDisplayName(selected.name),
                      },
                    )
                  : t("models.testSuccess", { count: quickState.modelCount })}
                {modelOptions.length > 1 && (
                  <>
                    {" · "}
                    <button
                      type="button"
                      className={styles.textButton}
                      disabled={disabled}
                      onClick={() => setPickingModel((v) => !v)}
                    >
                      {t("welcome.model.changeModel")}
                    </button>
                  </>
                )}
              </p>
            </div>
          </div>
        )}

        {quickState.kind === "ok" && pickingModel && modelOptions.length > 0 && (
          <Combobox
            {...comboboxText}
            label={t("models.defaultModel")}
            placeholder={t("setup.chooseModel")}
            options={modelOptions}
            value={selected ? modelValue : ""}
            disabled={disabled}
            onValueChange={(next) => {
              onModelChange(next);
              setPickingModel(false);
            }}
          />
        )}

        {quickState.kind === "invalid" && (
          <>
            <div className={styles.statusBox} data-tone="warn" role="alert">
              <Icon name="info" size={15} className={styles.statusIcon} />
              <div className={styles.statusContent}>
                <strong>
                  {t("welcome.model.keyInvalidTitle", { provider: quickState.providerName })}
                </strong>
                <p>{t("welcome.model.keyInvalidBody", { provider: quickState.providerName })}</p>
              </div>
            </div>
            <div className={styles.inlineActions}>
              <Button
                className={styles.brandButton}
                onClick={() => {
                  clearPendingKey();
                  setQuickState({ kind: "idle" });
                  inputRef.current?.focus();
                }}
              >
                <OneLineText>{t("welcome.model.keyRepaste")}</OneLineText>
              </Button>
              {quickState.consoleUrl && (
                <a
                  className={styles.secondaryLinkButton}
                  href={quickState.consoleUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Icon name="globe" size={14} />
                  <OneLineText>
                    {t("welcome.model.keyOpenConsole", { provider: quickState.providerName })}
                  </OneLineText>
                </a>
              )}
            </div>
          </>
        )}

        {quickState.kind === "ambiguous" && (
          <div className={styles.statusBox} data-tone="neutral" role="status">
            <Icon name="info" size={15} className={styles.statusIcon} />
            <div className={styles.statusContent}>
              <p>{t("welcome.model.keyAmbiguous")}</p>
              <div className={styles.inlineActions}>
                {quickState.providerIds.map((pid) => {
                  const provider = catalog.find((item) => item.id === pid);
                  if (!provider) return null;
                  return (
                    <Button
                      key={pid}
                      variant="secondary"
                      disabled={disabled}
                      onClick={() => {
                        const secret = pendingKeyRef.current || rawKey.trim();
                        if (secret) void verifyWithProvider(pid, secret);
                      }}
                    >
                      <OneLineText>{provider.name}</OneLineText>
                    </Button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {quickState.kind === "unknown" && (
          <div className={styles.statusBox} data-tone="warn" role="status">
            <Icon name="info" size={15} className={styles.statusIcon} />
            <div className={styles.statusContent}>
              <p>{t("welcome.model.keyUnknown")}</p>
            </div>
          </div>
        )}

        <TaskStatus task={task} />

        {quickState.kind !== "invalid" && (
          <p className={styles.inlineSubNote}>
            {t("welcome.model.keyFullListHint")}{" "}
            <button
              type="button"
              className={styles.textButton}
              disabled={disabled}
              onClick={() => setFullList(true)}
            >
              {t("welcome.model.keyFullList")}
            </button>
          </p>
        )}
      </form>
    </div>
  );
}

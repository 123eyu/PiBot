import { type Task, useChatGPTLogin } from "@pibot/models/ui";
import type { ModelInfo, Provider } from "@pibot/protocol";
import {
  KeychainErrorCard,
  modelDisplayName,
  useComboboxText,
  useRpc,
  useT,
  useTask,
} from "@pibot/renderer-kit";
import { Button, Combobox, type ComboboxOption, Icon, OneLineText, TextField } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import { requirePeer, saveKey, testProvider, writeCredential } from "../settings/operations.ts";
import { OPENROUTER_START_MODEL } from "./RecommendedSetup.tsx";
import styles from "./welcome.module.css";

const OPENROUTER_PROVIDER = "openrouter";

export interface OpenRouterInlineProps {
  provider?: Provider;
  task: Task;
  refresh(): Promise<void>;
  onDirtyChange(dirty: boolean): void;
  selected?: ModelInfo;
  freeStart: boolean;
  value: string;
  options: ComboboxOption[];
  disabled: boolean;
  change(value: string): void;
  systemProxy?: string;
  onUseSystemProxy(): Promise<void>;
  onOpenManualProxy(): void;
  onSwitchOllama(): void;
  onWaitingChange(waiting: boolean): void;
}

/**
 * Inline body of the recommended OpenRouter card on Welcome Step 2.
 * Technical fields (Base URL, env var names) stay out of onboarding; Settings retains them.
 */
export function OpenRouterInline({
  provider,
  task,
  refresh,
  onDirtyChange,
  selected,
  freeStart,
  value,
  options,
  disabled,
  change,
  systemProxy,
  onUseSystemProxy,
  onOpenManualProxy,
  onSwitchOllama,
  onWaitingChange,
}: OpenRouterInlineProps) {
  const t = useT();
  const { peer } = useRpc();
  const comboboxText = useComboboxText();
  const oauthTask = useTask("welcome-openrouter-pkce");
  const login = useChatGPTLogin(OPENROUTER_PROVIDER, true, "disconnected");
  const [manualKeyMode, setManualKeyMode] = useState(false);
  const [rawKey, setRawKey] = useState("");
  const [manualCode, setManualCode] = useState("");
  const [showManualCode, setShowManualCode] = useState(false);
  const [pickingModel, setPickingModel] = useState(false);
  const prevState = useRef(login.state.state);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  const { state, error } = login.state;
  const configured = Boolean(provider?.configured);
  const busy = disabled || task.busy || oauthTask.busy;

  useEffect(() => {
    onDirtyChange(Boolean(rawKey));
  }, [rawKey, onDirtyChange]);

  useEffect(() => {
    onWaitingChange(state === "connecting");
    return () => onWaitingChange(false);
  }, [state, onWaitingChange]);

  useEffect(() => {
    const previous = prevState.current;
    prevState.current = state;
    if (previous === "connecting" && state === "connected") {
      setManualKeyMode(false);
      void refreshRef.current();
    }
  }, [state]);

  const startOAuth = () => {
    setManualKeyMode(false);
    void oauthTask.run(async () => {
      await login.apply(() =>
        writeCredential(() =>
          requirePeer(peer).call("providers.login", { providerId: OPENROUTER_PROVIDER }),
        ),
      );
    });
  };

  const cancelOAuth = () => {
    void oauthTask.run(async () => {
      await requirePeer(peer).call("providers.cancelLogin", { providerId: OPENROUTER_PROVIDER });
    });
  };

  const disconnect = () => {
    void task.run(async () => {
      await requirePeer(peer).call("providers.remove", {
        providerId: OPENROUTER_PROVIDER,
        auth: "apiKey",
      });
      setPickingModel(false);
      await refresh();
    });
  };

  const submitManualKey = () => {
    const trimmed = rawKey.trim();
    if (!trimmed || !peer || task.blocked) return;
    void task.run(async () => {
      const rpc = requirePeer(peer);
      let saved: Awaited<ReturnType<typeof saveKey>>;
      try {
        saved = await saveKey(rpc, OPENROUTER_PROVIDER, trimmed);
      } finally {
        // Clear secret text immediately from renderer state.
        setRawKey("");
      }
      await refresh();
      try {
        await testProvider(rpc, OPENROUTER_PROVIDER, saved.freeModel ?? OPENROUTER_START_MODEL);
        setManualKeyMode(false);
      } catch (err) {
        await rpc
          .call("providers.remove", { providerId: OPENROUTER_PROVIDER, auth: "apiKey" })
          .catch(() => {
            // Removing an invalid key is best-effort; refresh restores true state.
          });
        await refresh();
        throw err;
      }
    });
  };

  if (configured && selected && !manualKeyMode) {
    return (
      <div className={styles.inlineBody}>
        <div className={styles.statusBox} data-tone="ok" role="status" aria-live="polite">
          <Icon name="check" size={15} className={styles.statusIcon} />
          <div className={styles.statusContent}>
            <strong>
              {t("welcome.model.connectedTitle", { provider: t("welcome.model.openrouter") })}
            </strong>
            <p>
              {t("welcome.model.usingModel", { name: modelDisplayName(selected.name) })}
              {" · "}
              <button
                type="button"
                className={styles.textButton}
                disabled={busy}
                onClick={() => setPickingModel((v) => !v)}
              >
                {t("welcome.model.changeModel")}
              </button>
              {" · "}
              <button
                type="button"
                className={styles.textButton}
                disabled={busy}
                onClick={disconnect}
              >
                {t("welcome.model.disconnect")}
              </button>
            </p>
            {freeStart && (
              <p className={styles.inlineSubNote}>
                {t("openrouter.freeAccount", { name: modelDisplayName(selected.name) })}
              </p>
            )}
          </div>
        </div>
        {pickingModel && options.length > 0 && (
          <Combobox
            {...comboboxText}
            label={t("models.defaultModel")}
            placeholder={t("setup.chooseModel")}
            options={options}
            value={value}
            disabled={busy}
            onValueChange={(next) => {
              change(next);
              setPickingModel(false);
            }}
          />
        )}
      </div>
    );
  }

  if (state === "connecting") {
    return (
      <div className={styles.inlineBody}>
        <div className={styles.waitingPanel} role="status" aria-live="polite">
          <span className={styles.spinner} aria-hidden="true" />
          <div className={styles.statusContent}>
            <strong>{t("welcome.model.openrouterWaitingTitle")}</strong>
            <p>{t("welcome.model.openrouterWaitingBody")}</p>
          </div>
        </div>
        <p className={styles.waitingFooter}>
          <span>{t("welcome.model.waitingHint")} </span>
          {login.step?.kind === "manual_code" && (
            <>
              <button
                type="button"
                className={styles.textButton}
                onClick={() => setShowManualCode((v) => !v)}
              >
                {t("welcome.model.waitingManual")}
              </button>
              {" · "}
            </>
          )}
          <button
            type="button"
            className={styles.textButton}
            disabled={!peer}
            onClick={cancelOAuth}
          >
            {t("common.cancel")}
          </button>
          {" · "}
          <span>{t("welcome.model.waitingTimeout")}</span>
        </p>
        {showManualCode && login.step?.kind === "manual_code" && (
          <form
            className={styles.inlineStack}
            onSubmit={(event) => {
              event.preventDefault();
              const submitted = manualCode;
              setManualCode("");
              void oauthTask.run(() => login.input(submitted));
            }}
          >
            <p className={styles.inlineSubNote}>{t("openrouter.connect.manualHint")}</p>
            <div className={styles.inlineRow}>
              <TextField
                label={t("openrouter.connect.manualField")}
                hideLabel
                type="password"
                autoComplete="off"
                placeholder={t("openrouter.connect.manualField")}
                value={manualCode}
                disabled={busy}
                onChange={(event) => setManualCode(event.target.value)}
                containerClassName={styles.growField}
              />
              <Button type="submit" variant="secondary" disabled={busy || !manualCode.trim()}>
                <OneLineText>{t("openrouter.connect.manualSubmit")}</OneLineText>
              </Button>
            </div>
          </form>
        )}
      </div>
    );
  }

  if (state === "error" && error === "secrets_unavailable") {
    return (
      <div className={styles.inlineBody}>
        <KeychainErrorCard onRetry={startOAuth} busy={oauthTask.busy} />
      </div>
    );
  }

  if (state === "error" && error === "network") {
    return (
      <div className={styles.inlineBody}>
        <div className={styles.statusBox} data-tone="warn" role="alert">
          <Icon name="info" size={15} className={styles.statusIcon} />
          <div className={styles.statusContent}>
            <strong>{t("welcome.model.networkFailTitle", { host: "openrouter.ai" })}</strong>
            <p>
              {systemProxy
                ? t("welcome.model.networkFailProxy", { proxy: systemProxy })
                : t("welcome.model.networkFailNoProxy")}
            </p>
          </div>
        </div>
        <div className={styles.inlineActions}>
          {systemProxy ? (
            <Button
              loading={oauthTask.busy}
              disabled={busy}
              onClick={() => {
                void oauthTask.run(async () => {
                  await onUseSystemProxy();
                  await login.apply(() =>
                    writeCredential(() =>
                      requirePeer(peer).call("providers.login", {
                        providerId: OPENROUTER_PROVIDER,
                      }),
                    ),
                  );
                });
              }}
            >
              <OneLineText>{t("welcome.model.useSystemProxy")}</OneLineText>
            </Button>
          ) : (
            <Button loading={oauthTask.busy} disabled={busy} onClick={startOAuth}>
              <Icon name="refresh" size={14} />
              <OneLineText>{t("common.retry")}</OneLineText>
            </Button>
          )}
          <Button variant="secondary" onClick={onOpenManualProxy}>
            <OneLineText>{t("welcome.model.manualProxy")}</OneLineText>
          </Button>
          <Button variant="secondary" onClick={onSwitchOllama}>
            <OneLineText>{t("welcome.model.switchOllama")}</OneLineText>
          </Button>
        </div>
      </div>
    );
  }

  if (
    (state === "disconnected" && error === "cancelled") ||
    (state === "error" && error && error !== "network" && error !== "secrets_unavailable")
  ) {
    const cancelled = error === "cancelled";
    return (
      <div className={styles.inlineBody}>
        <div className={styles.statusBox} data-tone="warn" role="alert">
          <Icon name="info" size={15} className={styles.statusIcon} />
          <div className={styles.statusContent}>
            <strong>
              {cancelled
                ? t("welcome.model.cancelledTitle")
                : t(
                    error === "timeout"
                      ? "openrouter.connect.error.timeout"
                      : error === "auth_failed"
                        ? "openrouter.connect.error.auth_failed"
                        : "openrouter.connect.error.internal",
                  )}
            </strong>
            <p>{t("welcome.model.cancelledBody")}</p>
          </div>
        </div>
        <div className={styles.inlineActions}>
          <Button loading={oauthTask.busy} disabled={busy} onClick={startOAuth}>
            <Icon name="refresh" size={14} />
            <OneLineText>{t("common.retry")}</OneLineText>
          </Button>
          <Button variant="secondary" onClick={() => setManualKeyMode(true)}>
            <OneLineText>{t("welcome.model.pasteKeyButton")}</OneLineText>
          </Button>
        </div>
      </div>
    );
  }

  if (manualKeyMode) {
    return (
      <div className={styles.inlineBody}>
        <form
          className={styles.inlineStack}
          onSubmit={(event) => {
            event.preventDefault();
            submitManualKey();
          }}
        >
          <div className={styles.inlineRow}>
            <TextField
              label={t("models.apiKey")}
              hideLabel
              type="password"
              autoComplete="new-password"
              placeholder="sk-or-v1-..."
              value={rawKey}
              disabled={busy || task.blocked}
              onChange={(event) => setRawKey(event.target.value)}
              containerClassName={styles.growField}
            />
            <Button
              type="submit"
              loading={task.busy}
              disabled={busy || !rawKey.trim() || task.blocked}
            >
              <OneLineText>{t("models.saveAndTest")}</OneLineText>
            </Button>
          </div>
          <p className={styles.inlineSubNote}>
            <button
              type="button"
              className={styles.textButton}
              onClick={() => {
                setRawKey("");
                setManualKeyMode(false);
              }}
            >
              {t("welcome.model.openrouterSignIn")}
            </button>
          </p>
        </form>
      </div>
    );
  }

  return (
    <div className={styles.inlineBody}>
      <div className={styles.inlineActions}>
        <Button
          loading={oauthTask.busy}
          disabled={busy || !peer}
          className={styles.brandButton}
          onClick={startOAuth}
        >
          <Icon name="globe" size={15} />
          <OneLineText>{t("welcome.model.openrouterSignIn")}</OneLineText>
        </Button>
      </div>
      <p className={styles.inlineNote}>
        {t("welcome.model.recommendedPrivacy")} {t("welcome.model.openrouterHaveKey")}{" "}
        <button
          type="button"
          className={styles.textButton}
          disabled={busy}
          onClick={() => setManualKeyMode(true)}
        >
          {t("welcome.model.openrouterPasteKey")}
        </button>
      </p>
    </div>
  );
}

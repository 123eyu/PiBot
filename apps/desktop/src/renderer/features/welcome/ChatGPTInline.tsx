import { useChatGPTLogin } from "@pibot/models/ui";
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
import { requirePeer, writeCredential } from "../settings/operations.ts";
import styles from "./welcome.module.css";

const USAGE_URL = "https://chatgpt.com/settings/usage";

export interface ChatGPTInlineProps {
  provider: Provider;
  refresh(): Promise<void>;
  selected?: ModelInfo;
  value: string;
  options: ComboboxOption[];
  disabled: boolean;
  change(value: string): void;
  onUseOpenRouter(): void;
  onWaitingChange(waiting: boolean): void;
}

/** Inline body of the ChatGPT plan card on Welcome Step 2. */
export function ChatGPTInline({
  provider,
  refresh,
  selected,
  value,
  options,
  disabled,
  change,
  onUseOpenRouter,
  onWaitingChange,
}: ChatGPTInlineProps) {
  const t = useT();
  const { peer } = useRpc();
  const comboboxText = useComboboxText();
  const task = useTask("welcome-chatgpt");
  const info = provider.chatgpt;
  const login = useChatGPTLogin(
    provider.id,
    Boolean(info?.available),
    info?.state ?? "disconnected",
  );
  const [explaining, setExplaining] = useState(false);
  const [pasted, setPasted] = useState("");
  const [showManual, setShowManual] = useState(false);
  const [pickingModel, setPickingModel] = useState(false);
  const prevState = useRef(login.state.state);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  const { state, error } = login.state;
  const connected = state === "connected";
  const busy = disabled || task.busy || task.blocked || !peer;

  useEffect(() => {
    onWaitingChange(state === "connecting");
    return () => onWaitingChange(false);
  }, [state, onWaitingChange]);

  useEffect(() => {
    const previous = prevState.current;
    prevState.current = state;
    if (previous === "connecting" && state === "connected") {
      void refreshRef.current();
    }
  }, [state]);

  if (!info) return null;

  const start = () => {
    setExplaining(false);
    void task.run(async () => {
      await login.apply(() =>
        writeCredential(() =>
          requirePeer(peer).call("providers.login", { providerId: provider.id }),
        ),
      );
    });
  };

  const disconnect = () => {
    void task.run(async () => {
      await requirePeer(peer).call("providers.logout", { providerId: provider.id });
      setPickingModel(false);
      await refresh();
    });
  };

  if (!info.available) {
    return (
      <div className={styles.inlineBody}>
        <p className={styles.inlineNote}>{t("chatgpt.openSourceNote")}</p>
      </div>
    );
  }

  if (connected) {
    return (
      <div className={styles.inlineBody}>
        <div className={styles.statusBox} data-tone="ok" role="status" aria-live="polite">
          <Icon name="check" size={15} className={styles.statusIcon} />
          <div className={styles.statusContent}>
            <strong>
              {info.account
                ? t("chatgpt.signedIn", { account: info.account })
                : t("welcome.model.connectedTitle", { provider: t("chatgpt.title") })}
            </strong>
            <p>
              {selected && (
                <>
                  {t("welcome.model.usingModel", { name: modelDisplayName(selected.name) })}
                  {" · "}
                </>
              )}
              {options.length > 0 && (
                <>
                  <button
                    type="button"
                    className={styles.textButton}
                    disabled={busy}
                    onClick={() => setPickingModel((v) => !v)}
                  >
                    {t("welcome.model.changeModel")}
                  </button>
                  {" · "}
                </>
              )}
              <a className={styles.link} href={USAGE_URL} target="_blank" rel="noreferrer">
                {t("chatgpt.manageUsage")}
              </a>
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
          </div>
        </div>
        {(pickingModel || !selected) && options.length > 0 && (
          <Combobox
            {...comboboxText}
            label={t("models.defaultModel")}
            placeholder={t("setup.chooseModel")}
            options={options}
            value={selected ? value : ""}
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
            <strong>{t("chatgpt.browser")}</strong>
            <p>{t("welcome.model.chatgptBody")}</p>
          </div>
        </div>
        <p className={styles.waitingFooter}>
          <span>{t("welcome.model.waitingHint")} </span>
          {login.step?.kind === "manual_code" && (
            <>
              <button
                type="button"
                className={styles.textButton}
                onClick={() => setShowManual((v) => !v)}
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
            onClick={() =>
              void task.run(async () => {
                await requirePeer(peer).call("providers.cancelLogin", { providerId: provider.id });
              })
            }
          >
            {t("common.cancel")}
          </button>
        </p>
        {showManual && login.step?.kind === "manual_code" && (
          <form
            className={styles.inlineStack}
            onSubmit={(event) => {
              event.preventDefault();
              const submitted = pasted;
              setPasted("");
              void task.run(() => login.input(submitted));
            }}
          >
            <p className={styles.inlineSubNote}>{t("chatgpt.manualHint")}</p>
            <div className={styles.inlineRow}>
              <TextField
                label={t("chatgpt.manualField")}
                hideLabel
                type="password"
                autoComplete="off"
                placeholder={t("chatgpt.manualField")}
                value={pasted}
                disabled={busy}
                onChange={(event) => setPasted(event.target.value)}
                containerClassName={styles.growField}
              />
              <Button type="submit" variant="secondary" disabled={busy || !pasted.trim()}>
                <OneLineText>{t("chatgpt.manualSubmit")}</OneLineText>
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
        <KeychainErrorCard onRetry={start} busy={task.busy} />
      </div>
    );
  }

  if (state === "error" || task.error) {
    const planIneligible =
      error === "auth_failed" ||
      error === "account_mismatch" ||
      task.errorKey === "errors.subscription_unsupported";
    return (
      <div className={styles.inlineBody}>
        <div className={styles.statusBox} data-tone="warn" role="alert">
          <Icon name="info" size={15} className={styles.statusIcon} />
          <div className={styles.statusContent}>
            <strong>
              {planIneligible
                ? t("welcome.model.chatgptNoPlanTitle")
                : (task.error ?? t(`chatgpt.error.${error ?? "internal"}`))}
            </strong>
            <p>
              {planIneligible
                ? t("welcome.model.chatgptNoPlanBody")
                : t("welcome.model.chatgptBody")}
            </p>
          </div>
        </div>
        <div className={styles.inlineActions}>
          <Button
            className={styles.brandButton}
            loading={task.busy}
            disabled={busy}
            onClick={start}
          >
            <OneLineText>
              {planIneligible ? t("welcome.model.chatgptSwitchAccount") : t("common.retry")}
            </OneLineText>
          </Button>
          <Button variant="secondary" onClick={onUseOpenRouter}>
            <OneLineText>{t("welcome.model.useOpenRouter")}</OneLineText>
          </Button>
        </div>
      </div>
    );
  }

  if (explaining) {
    return (
      <div className={styles.inlineBody}>
        <section
          className={styles.statusBox}
          data-tone="neutral"
          aria-label={t("chatgpt.firstUse.title")}
        >
          <Icon name="info" size={15} className={styles.statusIcon} />
          <div className={styles.statusContent}>
            <strong>{t("chatgpt.firstUse.title")}</strong>
            <p>{t("chatgpt.firstUse.body")}</p>
          </div>
        </section>
        <div className={styles.inlineActions}>
          <Button variant="ghost" onClick={() => setExplaining(false)}>
            <OneLineText>{t("common.cancel")}</OneLineText>
          </Button>
          <Button className={styles.brandButton} disabled={busy} onClick={start}>
            <OneLineText>{t("chatgpt.firstUse.confirm")}</OneLineText>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.inlineBody}>
      <div className={styles.inlineActions}>
        <Button
          className={styles.brandButton}
          loading={task.busy}
          disabled={busy}
          onClick={() => setExplaining(true)}
        >
          <Icon name="globe" size={15} />
          <OneLineText>{t("welcome.model.chatgptSignIn")}</OneLineText>
        </Button>
      </div>
      <p className={styles.inlineNote}>{t("welcome.model.chatgptBody")}</p>
    </div>
  );
}

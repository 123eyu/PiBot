import type { MethodResults, ModelInfo } from "@pibot/protocol";
import { AppSelect, modelDisplayName, useT } from "@pibot/renderer-kit";
import { Button, Icon, OneLineText } from "@pibot/ui";
import { useState } from "react";
import styles from "./welcome.module.css";

/** Inline body of the Local · Ollama card on Welcome Step 2. */
export function OllamaSetup({
  result,
  selected,
  configuredModel,
  busy,
  detecting,
  change,
  configure,
}: {
  result?: MethodResults["local.detectOllama"];
  selected: string;
  configuredModel?: ModelInfo;
  busy: boolean;
  detecting: boolean;
  change(value: string): void;
  configure(modelId?: string): void;
}) {
  const t = useT();
  const [guideOpen, setGuideOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const runningWithModels = Boolean(result?.running && result.models.length > 0);

  if (runningWithModels && result) {
    const activeName = configuredModel ? modelDisplayName(configuredModel.name) : selected;
    return (
      <div className={styles.inlineBody}>
        {configuredModel && !picking ? (
          <div className={styles.statusBox} data-tone="ok" role="status">
            <Icon name="check" size={15} className={styles.statusIcon} />
            <div className={styles.statusContent}>
              <strong>
                {t(
                  result.models.length === 1
                    ? "welcome.model.detected.one"
                    : "welcome.model.detected",
                  { count: result.models.length },
                )}
              </strong>
              <p>
                {t("welcome.model.usingModel", { name: activeName })}
                {" · "}
                <button
                  type="button"
                  className={styles.textButton}
                  disabled={busy}
                  onClick={() => setPicking(true)}
                >
                  {t("welcome.model.changeModel")}
                </button>
              </p>
            </div>
          </div>
        ) : (
          <div className={styles.inlineStack}>
            <AppSelect
              label={t("models.model")}
              value={selected}
              disabled={busy}
              change={(next) => {
                change(next);
                configure(next);
                setPicking(false);
              }}
              options={result.models.map((entry) => ({ value: entry.id, label: entry.id }))}
            />
            {!configuredModel && (
              <div>
                <Button
                  variant="secondary"
                  disabled={busy || !selected}
                  onClick={() => configure(selected)}
                >
                  <OneLineText>{t("setup.useLocal")}</OneLineText>
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={styles.inlineBody}>
      <div className={styles.statusBox} data-tone="warn" role="status">
        <Icon name="info" size={15} className={styles.statusIcon} />
        <div className={styles.statusContent}>
          <strong>
            {result?.running ? t("welcome.model.noLocalModels") : t("welcome.model.notDetected")}
          </strong>
          <p>{t("welcome.model.ollamaNotInstalledBody")}</p>
        </div>
      </div>
      <div className={styles.inlineActions}>
        <a
          className={styles.primaryLinkButton}
          href="https://ollama.com/download"
          target="_blank"
          rel="noreferrer"
        >
          <Icon name="globe" size={14} />
          <OneLineText>{t("welcome.model.installOllama")}</OneLineText>
        </a>
        <Button
          variant="secondary"
          aria-expanded={guideOpen}
          onClick={() => setGuideOpen((open) => !open)}
        >
          <OneLineText>{t("welcome.model.ollamaGuide")}</OneLineText>
        </Button>
      </div>
      {guideOpen && <p className={styles.guideBox}>{t("welcome.model.ollamaGuideBody")}</p>}
      <p className={styles.waitingLine} role="status" aria-live="polite">
        <span className={styles.breatheDot} aria-hidden="true" />
        <span>{detecting ? t("welcome.model.detecting") : t("welcome.model.ollamaWaiting")}</span>
      </p>
    </div>
  );
}

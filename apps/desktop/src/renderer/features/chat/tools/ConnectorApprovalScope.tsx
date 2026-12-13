import { pickLocalized } from "@pibot/i18n";
import type { Approval } from "@pibot/protocol";
import { approvalStyles as styles, useSettings } from "@pibot/renderer-kit";
import { useId } from "react";

type Choice = "once" | "bot" | "all";
export function ConnectorApprovalScope({
  request,
  choice,
  setChoice,
  disabled,
}: {
  request: NonNullable<Approval["connectorConsent"]>;
  choice: Choice;
  setChoice(value: Choice): void;
  disabled: boolean;
}) {
  const { t, language } = useSettings(),
    hint = useId();
  const display = request.display;
  return (
    <div className={styles.connectorScope}>
      {display && (
        <dl className={styles.connectorFacts}>
          <div>
            <dt>{t("approval.connection")}</dt>
            <dd>{pickLocalized(display.name, language)}</dd>
          </div>
          <div>
            <dt>{t("approval.connectedTool")}</dt>
            <dd>{display.description || display.tool}</dd>
          </div>
        </dl>
      )}
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={choice !== "once"}
          disabled={disabled}
          onChange={(event) => setChoice(event.currentTarget.checked ? "bot" : "once")}
        />
        {t("approval.dontAskAgain")}
      </label>
      {choice !== "once" && (
        <select
          aria-describedby={hint}
          aria-label={t("approval.rememberScope")}
          value={choice}
          disabled={disabled}
          onChange={(event) => setChoice(event.currentTarget.value === "all" ? "all" : "bot")}
        >
          <option value="bot">{t("approval.connectorBot")}</option>
          <option value="all">{t("approval.connectorAll")}</option>
        </select>
      )}
      <p id={hint} className={styles.note} role="status">
        {t(`approval.connectorHint.${choice}`)}
      </p>
      <details className={styles.connectorTechnical}>
        <summary>{t("approval.connectorDetails")}</summary>
        <dl className={styles.connectorFacts}>
          <div>
            <dt>{t("approval.connectionId")}</dt>
            <dd>
              <code>{request.connectorId}</code>
            </dd>
          </div>
          {display && (
            <div>
              <dt>{t("approval.toolId")}</dt>
              <dd>
                <code>{display.tool}</code>
              </dd>
            </div>
          )}
        </dl>
      </details>
    </div>
  );
}

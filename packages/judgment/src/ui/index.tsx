import {
  type JudgmentSettings,
  type JudgmentView,
  listedScenario,
  modules,
  type Outcome,
  scenarios,
  screenshotsUsed,
} from "@pibot/judgment-contract";
import {
  layoutStyles,
  SettingsLine,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  useRpc,
  useSettings,
} from "@pibot/renderer-kit";
import { Button, Switch } from "@pibot/ui";
import { Fragment, useEffect, useState } from "react";
import styles from "./judgment-settings.module.css";
import { PhoneShares } from "./PhoneShares.tsx";

type Consent = "enabled" | "autoAllow" | "screenshots";
const confirmTitle = {
  enabled: "judgment.master",
  autoAllow: "judgment.autoAllow",
  screenshots: "judgment.screenshots",
} as const;
const confirmNote = {
  enabled: "judgment.disclosure",
  autoAllow: "judgment.autoDisclosure",
  screenshots: "judgment.screenshotDisclosure",
} as const;
const consentLine = {
  enabled: "judgment.consentEnabled",
  autoAllow: "judgment.consentAutoAllow",
  screenshots: "judgment.consentScreenshots",
} as const;
const confirmField = {
  enabled: "confirmEnabled",
  autoAllow: "confirmAutoAllow",
  screenshots: "confirmScreenshots",
} as const;
const recoveryKey = {
  authentication: "judgment.outcome.recovery.authentication",
  rate_limit: "judgment.outcome.recovery.rate_limit",
  network: "judgment.outcome.recovery.network",
  provider_error: "judgment.outcome.recovery.provider_error",
  timeout: "judgment.outcome.recovery.timeout",
} as const;
const autoAllowCategoryKey = {
  read_file: "permissions.category.read_file",
  list_dir: "permissions.category.list_dir",
  write_file: "permissions.category.write_file",
  web: "permissions.category.web",
  run_command: "permissions.category.run_command",
} as const;
export function JudgmentSettingsPage() {
  const { peer } = useRpc();
  const { t, language } = useSettings();
  const lang = language.startsWith("zh") ? "zh" : "en";
  const [view, setView] = useState<JudgmentView>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [key, setKey] = useState("");
  const [outcome, setOutcome] = useState<Outcome>();
  const [consent, setConsent] = useState<Consent>();
  useEffect(() => {
    setView(undefined);
    setKey("");
    setConsent(undefined);
    setOutcome(undefined);
    setFailed(false);
    if (!peer) return;
    let current = true;
    void peer.call("judgment.get", undefined).then(
      (value) => {
        if (current) setView(value);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [peer]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    try {
      await action();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const update = (settings: JudgmentSettings, confirm?: Consent) =>
    void run(async () => {
      if (peer)
        setView(
          await peer.call("judgment.set", {
            settings,
            ...(confirm ? { [confirmField[confirm]]: true } : {}),
          }),
        );
    });
  const setSecret = (value: string) => {
    setKey("");
    void run(async () => {
      if (peer) setView(await peer.call("judgment.setKey", { apiKey: value }));
    });
  };
  if (!view)
    return (
      <SettingsPage
        lead={t(failed ? "judgment.failed" : peer ? "judgment.loading" : "judgment.unavailable")}
      >
        <span />
      </SettingsPage>
    );
  const settings = view.settings;
  const recovery =
    outcome && outcome in recoveryKey
      ? recoveryKey[outcome as keyof typeof recoveryKey]
      : undefined;
  const mutedCategories = settings.autoAllowMuted ?? [];
  return (
    <SettingsPage lead={t("judgment.intro")}>
      {failed && <p role="alert">{t("judgment.failed")}</p>}
      <div className={styles.about}>
        <ul className={styles.aboutList}>
          <li>{t("judgment.aboutSafety")}</li>
          <li>{t("judgment.aboutQuiet")}</li>
          <li>{t("judgment.aboutOptional")}</li>
        </ul>
      </div>
      <SettingsSection title={t("settings.judgment")}>
        {(["enabled", "autoAllow", "screenshots"] as const).map((field) => {
          if (field === "screenshots" && !screenshotsUsed) return null;
          const locked = field !== "enabled" && !settings.enabled;
          const pending = consent === field;
          return (
            <Fragment key={field}>
              {field === "autoAllow" && locked && (
                <SettingsLine>{t("judgment.enableFirst")}</SettingsLine>
              )}
              <div className={styles.switchRow} data-disabled={locked || undefined}>
                <SettingsRow label={t(confirmTitle[field])} note={t(confirmNote[field])}>
                  <Switch
                    label={t(confirmTitle[field])}
                    checked={!locked && settings[field]}
                    disabled={busy || !peer || locked || !!consent}
                    aria-busy={pending || undefined}
                    className={pending ? styles.pending : undefined}
                    onCheckedChange={(enabled) => {
                      if (enabled) setConsent(field);
                      else update({ ...settings, [field]: false });
                    }}
                  />
                </SettingsRow>
              </div>
              {pending && (
                <div className={styles.consent}>
                  <p role="status">{t(consentLine[field])}</p>
                  <div className={layoutStyles.labelled}>
                    <Button variant="secondary" onClick={() => setConsent(undefined)}>
                      {t("judgment.cancel")}
                    </Button>
                    <Button
                      disabled={busy}
                      onClick={() => {
                        setConsent(undefined);
                        update({ ...settings, [field]: true }, field);
                      }}
                    >
                      {t("judgment.confirm")}
                    </Button>
                  </div>
                </div>
              )}
            </Fragment>
          );
        })}
        {mutedCategories.length > 0 && (
          <SettingsLine
            action={
              <Button
                variant="secondary"
                disabled={busy || !peer}
                onClick={() => update({ ...settings, autoAllowMuted: [] })}
              >
                {t("panel.restore")}
              </Button>
            }
          >
            {`${t("judgment.receipt.askNextTimeDone")}: ${mutedCategories
              .map((cat) =>
                cat in autoAllowCategoryKey
                  ? t(autoAllowCategoryKey[cat as keyof typeof autoAllowCategoryKey])
                  : cat,
              )
              .join(" · ")}`}
          </SettingsLine>
        )}
        <SettingsRow
          label={t("judgment.key")}
          note={t(view.hasKey ? "judgment.keySaved" : "judgment.keyMissing")}
          stacked
        >
          <form
            className={layoutStyles.labelled}
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && peer && key.trim()) setSecret(key);
            }}
          >
            <input
              type="password"
              autoComplete="new-password"
              aria-label={t("judgment.key")}
              placeholder={t(view.hasKey ? "judgment.keySaved" : "judgment.key")}
              className={layoutStyles.input}
              value={key}
              onChange={(event) => setKey(event.target.value)}
              disabled={busy || !peer}
            />
            <Button type="submit" disabled={busy || !key.trim() || !peer}>
              {t("judgment.saveKey")}
            </Button>
            {view.hasKey && (
              <Button variant="secondary" disabled={busy || !peer} onClick={() => setSecret("")}>
                {t("judgment.clearKey")}
              </Button>
            )}
          </form>
        </SettingsRow>
        {view.hasKey && <PhoneShares disabled={busy} />}
        <SettingsRow
          label={t("judgment.test")}
          note={outcome ? t(`judgment.outcome.${outcome}`) : t("judgment.testNote")}
        >
          <Button
            variant="secondary"
            disabled={busy || !peer || !settings.enabled || !view.hasKey}
            onClick={() =>
              void run(async () => {
                if (!peer) return;
                const result = await peer.call("judgment.test", undefined);
                setOutcome(result.outcome);
                setView(await peer.call("judgment.get", undefined));
              })
            }
          >
            {t("judgment.test")}
          </Button>
        </SettingsRow>
        {recovery && (
          <SettingsLine role="alert" tone="warn">
            {t(recovery)}
          </SettingsLine>
        )}
      </SettingsSection>
      {Object.entries(modules).map(([module, title]) => {
        const rows = scenarios.filter(
          (row) => row.module === module && listedScenario(row) && row.evalStatus === "passed",
        );
        return rows.length ? (
          <SettingsSection key={module} title={title[lang]}>
            {rows.map((row) => (
              <SettingsRow
                key={row.id}
                label={row.label[lang]}
                note={`${t(`judgment.level.${row.outbound}`)} · ${row.wrongAnswer[lang]}${row.id === "phone.fallback" ? ` · ${t("judgment.phoneFallbackNote")}` : ""}`}
              >
                <Switch
                  label={row.label[lang]}
                  checked={settings.enabled && (settings.scenarios[row.id] ?? false)}
                  disabled={
                    busy || !peer || !settings.enabled || (row.screenshot && !settings.screenshots)
                  }
                  onCheckedChange={(enabled) =>
                    update({ ...settings, scenarios: { ...settings.scenarios, [row.id]: enabled } })
                  }
                />
              </SettingsRow>
            ))}
          </SettingsSection>
        ) : null;
      })}
      {(() => {
        const pendingRows = scenarios.filter(
          (row) => listedScenario(row) && row.evalStatus === "pending",
        );
        if (!pendingRows.length) return null;
        return (
          <details className={styles.pendingFold}>
            <summary className={styles.pendingSummary}>
              <span>{t("judgment.pendingSection")}</span>
              <span className={styles.pendingCount}>
                {t(
                  pendingRows.length === 1
                    ? "judgment.pendingSummary.one"
                    : "judgment.pendingSummary",
                  { count: pendingRows.length },
                )}
              </span>
            </summary>
            <div className={styles.pendingList}>
              {pendingRows.map((row) => {
                const mod = modules[row.module as keyof typeof modules];
                return (
                  <SettingsRow
                    key={row.id}
                    label={row.label[lang]}
                    note={`${mod ? `${mod[lang]} · ` : ""}${t(`judgment.level.${row.outbound}`)} · ${row.wrongAnswer[lang]} · ${t("judgment.pending")}`}
                  >
                    <Switch
                      label={row.label[lang]}
                      checked={false}
                      disabled
                      onCheckedChange={() => {}}
                    />
                  </SettingsRow>
                );
              })}
            </div>
          </details>
        );
      })()}
      <SettingsSection title={t("judgment.usage")}>
        {view.usage.map((day) => (
          <SettingsRow
            key={day.day}
            label={day.day}
            note={t("judgment.usageRow", { calls: day.calls, characters: day.characters })}
          />
        ))}
      </SettingsSection>
    </SettingsPage>
  );
}

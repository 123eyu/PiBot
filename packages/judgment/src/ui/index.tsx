import {
  type JudgmentSettings,
  type JudgmentView,
  modules,
  type Outcome,
  scenarios,
} from "@pibot/judgment-contract";
import {
  SettingsPage,
  SettingsRow,
  SettingsSection,
  setupStyles,
  useRpc,
  useSettings,
} from "@pibot/renderer-kit";
import { Button, Switch } from "@pibot/ui";
import { useEffect, useState } from "react";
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
const confirmField = {
  enabled: "confirmEnabled",
  autoAllow: "confirmAutoAllow",
  screenshots: "confirmScreenshots",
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
  return (
    <SettingsPage>
      {failed && <p role="alert">{t("judgment.failed")}</p>}
      <SettingsSection title={t("settings.judgment")}>
        {(["enabled", "autoAllow", "screenshots"] as const).map((field) => (
          <SettingsRow key={field} label={t(confirmTitle[field])} note={t(confirmNote[field])}>
            <Switch
              label={t(confirmTitle[field])}
              checked={settings[field]}
              disabled={busy || !peer}
              onCheckedChange={(enabled) => {
                if (enabled) setConsent(field);
                else update({ ...settings, [field]: false });
              }}
            />
          </SettingsRow>
        ))}
        {consent && (
          <SettingsRow label={t(confirmTitle[consent])} note={t(confirmNote[consent])} stacked>
            <Button variant="secondary" onClick={() => setConsent(undefined)}>
              {t("judgment.cancel")}
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                const field = consent;
                setConsent(undefined);
                update({ ...settings, [field]: true }, field);
              }}
            >
              {t("judgment.confirm")}
            </Button>
          </SettingsRow>
        )}
        <SettingsRow
          label={t("judgment.key")}
          note={t(view.hasKey ? "judgment.keySaved" : "judgment.keyMissing")}
          stacked
        >
          <input
            type="password"
            autoComplete="new-password"
            aria-label={t("judgment.key")}
            className={setupStyles.input}
            value={key}
            onChange={(event) => setKey(event.target.value)}
            disabled={busy || !peer}
          />
          <Button disabled={busy || !key.trim() || !peer} onClick={() => setSecret(key)}>
            {t("judgment.saveKey")}
          </Button>
          {view.hasKey && (
            <Button variant="secondary" disabled={busy || !peer} onClick={() => setSecret("")}>
              {t("judgment.clearKey")}
            </Button>
          )}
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
      </SettingsSection>
      {Object.entries(modules).map(([module, title]) => {
        const rows = scenarios.filter(
          (row) => row.product && row.module === module && row.evalStatus !== "blocked",
        );
        return rows.length ? (
          <SettingsSection key={module} title={title[lang]}>
            {rows.map((row) => (
              <SettingsRow
                key={row.id}
                label={row.label[lang]}
                note={
                  row.id === "phone.fallback"
                    ? `${t(`judgment.level.${row.outbound}`)} · ${row.wrongAnswer[lang]} · ${t("judgment.phoneFallbackNote")}`
                    : `${t(`judgment.level.${row.outbound}`)} · ${row.wrongAnswer[lang]}${row.evalStatus === "pending" ? ` · ${t("judgment.pending")}` : ""}`
                }
              >
                <Switch
                  label={row.label[lang]}
                  checked={settings.scenarios[row.id] ?? false}
                  disabled={
                    busy ||
                    !peer ||
                    !settings.enabled ||
                    (row.evalStatus !== "passed" && row.id !== "phone.fallback") ||
                    (row.screenshot && !settings.screenshots)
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

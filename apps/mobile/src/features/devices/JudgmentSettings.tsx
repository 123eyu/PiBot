import {
  type JudgmentSettings as JudgmentConfig,
  type JudgmentView,
  listedScenario,
  modules,
  type Outcome,
  scenarios,
  screenshotsUsed,
} from "@pibot/judgment-contract";
import { useEffect, useState } from "react";
import { Alert, TextInput, View } from "react-native";
import { useLanguage, useMobile, useRuntime, useSharedText } from "../../runtime/context.tsx";
import { useAction } from "../../runtime/use-action.ts";
import { useColors } from "../../theme/use-theme.ts";
import {
  Button,
  ErrorLine,
  FootNote,
  ListCard,
  SectionTitle,
  Separator,
  Switch,
} from "../../ui/controls.tsx";
import { SettingRow } from "../../ui/rows.tsx";

const consentRows = [
  ["enabled", "confirmEnabled", "judgment.master", "judgment.disclosure"],
  ["autoAllow", "confirmAutoAllow", "judgment.autoAllow", "judgment.autoDisclosure"],
  ["screenshots", "confirmScreenshots", "judgment.screenshots", "judgment.screenshotDisclosure"],
] as const;
const shownConsentRows = consentRows.filter(
  ([field]) => field !== "screenshots" || screenshotsUsed,
);

const recoveryKeys = {
  authentication: "judgment.outcome.recovery.authentication",
  rate_limit: "judgment.outcome.recovery.rate_limit",
  network: "judgment.outcome.recovery.network",
  provider_error: "judgment.outcome.recovery.provider_error",
  timeout: "judgment.outcome.recovery.timeout",
} as const;

export function JudgmentSettings() {
  const t = useSharedText(),
    lang = useLanguage().startsWith("zh") ? "zh" : "en",
    colors = useColors();
  const runtime = useRuntime(),
    { peer, status } = useMobile();
  const action = useAction("judgment", peer);
  const [view, setView] = useState<JudgmentView>();
  const [key, setKey] = useState("");
  const [outcome, setOutcome] = useState<Outcome>();
  useEffect(() => {
    setView(undefined);
    setKey("");
    setOutcome(undefined);
    if (!peer || status !== "online") return;
    const controller = new AbortController();
    void runtime.call("judgment.get", undefined, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setView(value);
      },
      () => {
        /* Older or disconnected hosts have no judgment settings. */
      },
    );
    return () => controller.abort();
  }, [peer, runtime, status]);
  const disabled = action.busy || !peer || status !== "online";
  const update = (settings: JudgmentConfig, field?: (typeof consentRows)[number][1]) =>
    void action.run(async (signal) => {
      if (runtime.getSnapshot().peer !== peer) return;
      const result = await runtime.call(
        "judgment.set",
        { settings, ...(field ? { [field]: true } : {}) },
        signal,
      );
      if (!signal.aborted) setView(result);
    });
  const setSecret = (value: string) => {
    setKey("");
    void action.run(async (signal) => {
      if (runtime.getSnapshot().peer !== peer) return;
      const result = await runtime.call("judgment.setKey", { apiKey: value }, signal);
      if (!signal.aborted) setView(result);
    });
  };
  if (!view)
    return (
      <>
        <SectionTitle title={t("settings.judgment")} />
        <FootNote text={t("judgment.unavailable")} />
      </>
    );
  const settings = view.settings;
  const recoveryKey =
    outcome && Object.hasOwn(recoveryKeys, outcome)
      ? recoveryKeys[outcome as keyof typeof recoveryKeys]
      : undefined;
  return (
    <>
      <SectionTitle title={t("settings.judgment")} />
      <ListCard>
        {shownConsentRows.map(([field, confirm, label, note]) => (
          <View key={field}>
            <SettingRow
              title={t(label)}
              hint={t(note)}
              right={
                <Switch
                  label={t(label)}
                  // Nothing below the master switch works while it is off, so nothing looks on.
                  value={settings[field] && (field === "enabled" || settings.enabled)}
                  disabled={disabled || (field !== "enabled" && !settings.enabled)}
                  onValueChange={(value) => {
                    if (!value) {
                      update({ ...settings, [field]: false });
                      return;
                    }
                    Alert.alert(t(label), t(note), [
                      { text: t("judgment.cancel"), style: "cancel" },
                      {
                        text: t("judgment.confirm"),
                        onPress: () => update({ ...settings, [field]: true }, confirm),
                      },
                    ]);
                  }}
                />
              }
            />
            <Separator />
          </View>
        ))}
        <SettingRow
          title={t("judgment.key")}
          hint={t(view.hasKey ? "judgment.keySaved" : "judgment.keyMissing")}
        />
        <View style={{ paddingHorizontal: 14, paddingBottom: 12, gap: 8 }}>
          <TextInput
            accessibilityLabel={t("judgment.key")}
            placeholder={t("judgment.key")}
            placeholderTextColor={colors.text2}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            value={key}
            onChangeText={setKey}
            editable={!disabled}
            style={{
              color: colors.text,
              backgroundColor: colors.bg,
              padding: 10,
              borderWidth: 1,
              borderColor: colors.b2,
              borderRadius: 8,
            }}
          />
          <Button
            title={t("judgment.saveKey")}
            disabled={disabled || !key.trim()}
            onPress={() => setSecret(key)}
          />
          {view.hasKey && (
            <Button
              title={t("judgment.clearKey")}
              disabled={disabled}
              onPress={() => setSecret("")}
            />
          )}
        </View>
        <Separator />
        <SettingRow
          title={t("judgment.test")}
          hint={
            outcome
              ? recoveryKey
                ? `${t(`judgment.outcome.${outcome}`)}\n${t(recoveryKey)}`
                : t(`judgment.outcome.${outcome}`)
              : t("judgment.testNote")
          }
          hintTone={recoveryKey ? (outcome === "authentication" ? "danger" : "warn") : undefined}
          right={
            <Button
              title={t("judgment.test")}
              disabled={disabled || !settings.enabled || !view.hasKey}
              onPress={() =>
                void action.run(async (signal) => {
                  if (runtime.getSnapshot().peer !== peer) return;
                  const result = await runtime.call("judgment.test", undefined, signal);
                  if (!signal.aborted) setOutcome(result.outcome);
                  const latest = await runtime.call("judgment.get", undefined, signal);
                  if (!signal.aborted) setView(latest);
                })
              }
            />
          }
        />
      </ListCard>
      {action.error && <ErrorLine text={t("judgment.failed")} />}
      {Object.entries(modules).map(([module, title]) => {
        const rows = scenarios.filter((row) => row.module === module && listedScenario(row));
        return rows.length ? (
          <View key={module}>
            <SectionTitle title={title[lang]} />
            <ListCard>
              {rows.map((row, i) => (
                <View key={row.id}>
                  {i !== 0 && <Separator />}
                  <SettingRow
                    title={row.label[lang]}
                    hint={`${t(`judgment.level.${row.outbound}`)} · ${row.wrongAnswer[lang]}${row.id === "phone.fallback" ? ` · ${t("judgment.phoneFallbackNote")}` : ""}${row.evalStatus === "pending" ? ` · ${t("judgment.pending")}` : ""}`}
                    right={
                      <Switch
                        label={row.label[lang]}
                        value={settings.enabled && (settings.scenarios[row.id] ?? false)}
                        disabled={
                          disabled ||
                          !settings.enabled ||
                          row.evalStatus !== "passed" ||
                          (row.screenshot && !settings.screenshots)
                        }
                        onValueChange={(enabled) =>
                          update({
                            ...settings,
                            scenarios: { ...settings.scenarios, [row.id]: enabled },
                          })
                        }
                      />
                    }
                  />
                </View>
              ))}
            </ListCard>
          </View>
        ) : null;
      })}
      <SectionTitle title={t("judgment.usage")} />
      <ListCard>
        {view.usage.map((day) => (
          <SettingRow
            key={day.day}
            title={day.day}
            hint={t("judgment.usageRow", { calls: day.calls, characters: day.characters })}
          />
        ))}
      </ListCard>
    </>
  );
}

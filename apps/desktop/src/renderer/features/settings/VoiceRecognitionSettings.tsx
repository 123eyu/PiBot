import type { Settings } from "@pibot/protocol";
import { SettingsLine, useSettings } from "@pibot/renderer-kit";
import { Button, Chip } from "@pibot/ui";
import { useId } from "react";
import type { VoiceModelView, VoiceStatus } from "../../../shared/voice.ts";
import { chosenRecognition, type VoiceRecognition } from "../voice/use-voice-status.ts";
import { megabytes, VoiceModelRow } from "./VoiceSettings.tsx";
import styles from "./voice-settings.module.css";

type RecognitionRole = "live" | "asr";
/** What each way needs, in the order it is downloaded: the small one is usable within a minute. */
const NEEDS: Record<VoiceRecognition, readonly RecognitionRole[]> = {
  both: ["live", "asr"],
  accurate: ["asr"],
  live: ["live"],
};
const OPTIONS = ["both", "accurate", "live"] as const;

const size = (bytes: number) =>
  bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(1)} GB` : megabytes(bytes);

/**
 * How speech becomes text, chosen by what the person gets rather than by model names. Choosing
 * never downloads or deletes anything; one button fetches only what the choice still lacks.
 */
export function VoiceRecognitionSettings({
  status,
  on,
  deleted,
  change,
}: {
  status: VoiceStatus | null;
  /** With the switch off only a running download is shown. */
  on: boolean;
  deleted(model: VoiceModelView): void;
  change(patch: Partial<Settings>): void;
}) {
  const { t, settings } = useSettings();
  const group = useId();
  const api = window.pibotVoice;
  if (!status) return null;
  const unavailable = status.engine === "unavailable";
  const model = (role: RecognitionRole) => status.models.find((entry) => entry.role === role);
  const ready = (role: RecognitionRole) => model(role)?.download.state === "ready";
  const chosen = chosenRecognition(status, settings?.voiceRecognition);
  const needs = NEEDS[chosen].flatMap((role) => model(role) ?? []);
  const absent = needs.filter((entry) => entry.download.state === "absent");
  const bytes = (models: readonly VoiceModelView[]) =>
    models.reduce((sum, entry) => sum + entry.bytes, 0);
  const download = (models: readonly VoiceModelView[]) => {
    for (const entry of models) void api?.download(entry.id);
  };
  // Usable already, with what is there, while the rest is missing or on its way.
  const pending = needs.find((entry) => entry.download.state !== "ready");
  const meanwhile = pending && (ready("live") ? "live" : ready("asr") ? "accurate" : undefined);
  const live = model("live");
  const suggest =
    on &&
    !unavailable &&
    settings?.voiceRecognition === undefined &&
    chosen === "accurate" &&
    ready("asr") &&
    live;
  const rows = status.models.filter(
    (entry) => (entry.role === "live" || entry.role === "asr") && entry.download.state !== "absent",
  );
  return (
    <>
      {unavailable && (
        <SettingsLine tone="warn" dot="warn" role="status">
          {t("voice.unavailable")}
        </SettingsLine>
      )}
      {on && (
        <fieldset className={styles.options} aria-label={t("voice.recognition")}>
          {OPTIONS.map((option) => (
            <label key={option} className={styles.option} data-checked={option === chosen}>
              <input
                type="radio"
                name={group}
                value={option}
                checked={option === chosen}
                disabled={!settings}
                onChange={() => change({ voiceRecognition: option })}
              />
              <span className={styles.optionText}>
                <span className={styles.optionTitle}>
                  <strong>{t(`voice.recognition.${option}`)}</strong>
                  {option === "both" && <Chip tone="ok">{t("voice.highlight.recommended")}</Chip>}
                </span>
                <span>{t(`voice.recognition.${option}.good`)}</span>
                <span className={styles.optionWeak}>{t(`voice.recognition.${option}.weak`)}</span>
              </span>
              <span className={styles.optionSize}>
                {size(bytes(NEEDS[option].flatMap((role) => model(role) ?? [])))}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {suggest && (
        <SettingsLine
          dot="none"
          action={
            <span className={styles.actions}>
              <Button
                variant="pill"
                onClick={() => {
                  change({ voiceRecognition: "both" });
                  download([suggest]);
                }}
              >
                {t("voice.downloadSize", { size: size(suggest.bytes) })}
              </Button>
              {/* Keeping the choice as it is also ends the suggestion. */}
              <Button variant="ghost" onClick={() => change({ voiceRecognition: "accurate" })}>
                {t("voice.recognition.notNow")}
              </Button>
            </span>
          }
        >
          {t("voice.recognition.suggest")}
        </SettingsLine>
      )}
      {on && absent.length > 0 && (
        <SettingsLine
          dot="none"
          action={
            <Button variant="primary" disabled={unavailable} onClick={() => download(absent)}>
              {t("voice.downloadSize", { size: size(bytes(absent)) })}
            </Button>
          }
        >
          {t(meanwhile ? `voice.recognition.missing.${meanwhile}` : "voice.recognition.missing")}
        </SettingsLine>
      )}
      {on && absent.length === 0 && meanwhile && pending?.download.state === "downloading" && (
        <SettingsLine dot="none" role="status">
          {t(`voice.recognition.meanwhile.${meanwhile}`)}
        </SettingsLine>
      )}
      {rows.map((entry) => {
        const used = NEEDS[chosen].some((role) => role === entry.role);
        const what = t(entry.role === "live" ? "voice.role.live" : "voice.role.accurate");
        return (
          <VoiceModelRow
            key={entry.id}
            model={entry}
            unavailable={unavailable}
            label={what}
            note={
              used || entry.download.state !== "ready" ? undefined : t("voice.recognition.unused")
            }
            deleted={() => deleted(entry)}
          />
        );
      })}
      {on && (
        <details className={styles.about}>
          <summary>{t("voice.recognition.about")}</summary>
          <p>{t("voice.modelsNote")}</p>
          <ul>
            {(["live", "asr"] as const).flatMap((role) => {
              const entry = model(role);
              return entry
                ? [
                    <li key={role}>
                      {t(role === "live" ? "voice.role.live" : "voice.role.accurate")}: {entry.name}{" "}
                      · {entry.author} · {megabytes(entry.bytes)} ·{" "}
                      <a href={entry.licenseUrl} target="_blank" rel="noreferrer">
                        {t("voice.license")}
                      </a>
                    </li>,
                  ]
                : [];
            })}
          </ul>
        </details>
      )}
    </>
  );
}

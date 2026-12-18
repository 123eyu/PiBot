import {
  SettingsRow,
  SettingsSection,
  TaskStatus,
  useRpc,
  useSettings,
  useTask,
} from "@pibot/renderer-kit";
import { TextField } from "@pibot/ui";
import { useEffect, useState } from "react";
import styles from "./BackgroundLimit.module.css";

const choices = [30, 60, 120, 240, 480, 1440];

export function BackgroundLimit() {
  const { settings, update, t } = useSettings();
  const { peer } = useRpc();
  const task = useTask();
  const saved = settings?.backgroundCommandLimitMinutes ?? 120;
  const [minutes, setMinutes] = useState(String(saved));
  const [custom, setCustom] = useState(!choices.includes(saved));
  useEffect(() => setMinutes(String(saved)), [saved]);
  const value = Number(minutes);
  const valid = minutes.trim() !== "" && Number.isInteger(value) && value >= 30 && value <= 1440;
  const save = (next: number) => {
    if (peer && next !== saved)
      void task.run(async () => {
        await update({ backgroundCommandLimitMinutes: next });
        task.setSuccess(t("settings.saved"));
      });
  };
  return (
    <SettingsSection>
      <SettingsRow
        id="settings-background-limit"
        icon="terminal"
        tone="neutral"
        label={t("settings.backgroundLimit")}
        note={t("settings.backgroundLimitNote")}
      >
        <div className={styles.row}>
          <select
            aria-label={t("settings.backgroundMinutes")}
            value={custom || !choices.includes(saved) ? "custom" : String(saved)}
            disabled={!peer || task.busy}
            onChange={(event) => {
              const next = event.currentTarget.value;
              setCustom(next === "custom");
              if (next !== "custom") save(Number(next));
            }}
          >
            {choices.map((choice) => (
              <option key={choice} value={choice}>
                {choice} {t("settings.backgroundMinutes")}
              </option>
            ))}
            <option value="custom">{t("settings.backgroundCustom")}</option>
          </select>
          {custom && (
            <TextField
              label={t("settings.backgroundCustom")}
              type="number"
              min={30}
              max={1440}
              step={1}
              value={minutes}
              disabled={!peer || task.busy}
              onChange={(event) => setMinutes(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              onBlur={() => {
                if (valid) save(value);
              }}
              error={!valid ? t("settings.backgroundLimitInvalid") : undefined}
            />
          )}
        </div>
      </SettingsRow>
      <TaskStatus task={task} />
    </SettingsSection>
  );
}

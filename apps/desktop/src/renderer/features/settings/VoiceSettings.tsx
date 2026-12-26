import type { Settings } from "@pibot/protocol";
import {
  hostPlatform,
  SettingsLine,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  useRpc,
  useSettings,
  useTask,
} from "@pibot/renderer-kit";
import { Button, Chip, formatShortcut, type IconName, Switch, type Tone } from "@pibot/ui";
import { useState } from "react";
import type { VoiceModelView } from "../../../shared/voice.ts";
import { MicrophonePermission } from "../voice/MicrophonePermission.tsx";
import { endConversation, useConversationReady, useVoiceInput } from "../voice/use-voice-status.ts";
import { VOICE_SHORTCUT } from "../voice/VoiceButton.tsx";
import { requirePeer } from "./operations.ts";
import { VoiceRecognitionSettings } from "./VoiceRecognitionSettings.tsx";
import styles from "./voice-settings.module.css";

export function megabytes(bytes: number) {
  return `${Math.round(bytes / 1_000_000).toLocaleString()} MB`;
}

/**
 * Settings › Voice: the switch and the microphone's permission, then how speech is recognized,
 * then conversation mode. Off until the person turns it on; only then is the rest shown. Models
 * are downloaded only when the person asks; deleting one frees its space at once.
 */
export function VoiceSettings() {
  const { peer } = useRpc();
  const { t, settings, update } = useSettings();
  const task = useTask();
  const change = (patch: Partial<Settings>) => {
    if (patch.voiceConversation === false) endConversation();
    void task.run(async () => {
      requirePeer(peer);
      await update(patch);
    });
  };
  const { status, recognition } = useVoiceInput();
  const unavailable = status?.engine === "unavailable";
  const on = settings?.voiceInput === true;
  // A running download stays in view with the switch off: cancelling discards what has arrived, so
  // the switch must neither do that silently nor hide a download that goes on.
  const downloading = (conversation: boolean) =>
    status?.models.some(
      (model) =>
        (model.role === "vad" || model.role === "tts") === conversation &&
        model.download.state === "downloading",
    ) === true;
  const showRecognition = on || downloading(false);
  const showConversation = on || downloading(true);
  const shortcut = formatShortcut(VOICE_SHORTCUT, hostPlatform());
  const conversationOn = settings?.voiceConversation === true;
  const { ready: conversationReady, speechReady } = useConversationReady();
  /**
   * Settings that relied on a deleted model go with it. Conversation mode turns off rather than
   * waiting: downloading the model again some day must not open the microphone by itself.
   */
  const forget = (model: VoiceModelView) => {
    const lastOfRole = !status?.models.some(
      (other) =>
        other.id !== model.id && other.role === model.role && other.download.state === "ready",
    );
    const patch: Partial<Settings> = {
      ...(settings?.voiceModel === model.id ? { voiceModel: null } : {}),
      ...(conversationOn && model.role !== "tts" && lastOfRole ? { voiceConversation: false } : {}),
    };
    if (Object.keys(patch).length) change(patch);
  };
  return (
    <SettingsPage>
      <SettingsSection title={t("voice.enable")}>
        <SettingsRow
          id="settings-voice-input"
          icon="mic"
          tone="teal"
          label={t("voice.enable")}
          note={t(
            !on ? "voice.enableOff" : recognition ? "voice.enableNote" : "voice.enableNoModel",
            {
              shortcut,
            },
          )}
        >
          <Switch
            label={t("voice.enable")}
            checked={on}
            disabled={!settings || !peer || task.busy}
            onCheckedChange={(voiceInput) =>
              // Turning voice input back on later must not open the microphone by itself.
              change({ voiceInput, ...(voiceInput ? {} : { voiceConversation: false }) })
            }
          />
        </SettingsRow>
        <MicrophonePermission />
        <SettingsLine dot="none">{t("voice.privacy")}</SettingsLine>
      </SettingsSection>
      {showRecognition && (
        <SettingsSection id="settings-voice-recognition" title={t("voice.recognition")}>
          <VoiceRecognitionSettings status={status} on={on} deleted={forget} change={change} />
        </SettingsSection>
      )}
      {showConversation && (
        <SettingsSection id="settings-voice-conversation" title={t("voice.conversation.title")}>
          {on && (
            <>
              <SettingsRow
                id="settings-voice-conversation-mode"
                icon="voice"
                tone="violet"
                label={t("voice.conversation.enable")}
                note={t(
                  conversationReady
                    ? "voice.conversation.enableNote"
                    : "voice.conversation.needsModels",
                  { shortcut },
                )}
              >
                <Switch
                  label={t("voice.conversation.enable")}
                  checked={settings?.voiceConversation === true}
                  disabled={
                    !settings || !peer || task.busy || (!conversationReady && !conversationOn)
                  }
                  onCheckedChange={(voiceConversation) => change({ voiceConversation })}
                />
              </SettingsRow>
              <SettingsRow
                id="settings-voice-speak"
                icon="message"
                tone="blue"
                label={t("voice.conversation.speak")}
                note={t(
                  speechReady ? "voice.conversation.speakNote" : "voice.conversation.speakNoModel",
                )}
              >
                <Switch
                  label={t("voice.conversation.speak")}
                  checked={settings?.voiceSpeak !== false}
                  disabled={!settings || !peer || task.busy}
                  onCheckedChange={(voiceSpeak) => change({ voiceSpeak })}
                />
              </SettingsRow>
              <SettingsRow
                id="settings-voice-name-only"
                icon="user"
                tone="amber"
                label={t("voice.conversation.nameOnly")}
                note={t("voice.conversation.nameOnlyNote")}
              >
                <Switch
                  label={t("voice.conversation.nameOnly")}
                  checked={settings?.voiceNameOnly === true}
                  disabled={!settings || !peer || task.busy}
                  onCheckedChange={(voiceNameOnly) => change({ voiceNameOnly })}
                />
              </SettingsRow>
              <SettingsLine dot="none">{t("voice.conversation.privacy")}</SettingsLine>
            </>
          )}
          {status?.models
            .flatMap((model) =>
              model.role === "vad" || model.role === "tts" ? [{ ...model, role: model.role }] : [],
            )
            .map((model) => (
              <VoiceModelRow
                key={model.id}
                model={model}
                unavailable={unavailable}
                label={t(`voice.role.${model.role}`)}
                note={t(`voice.conversation.role.${model.role}`)}
                deleted={() => forget(model)}
              />
            ))}
        </SettingsSection>
      )}
    </SettingsPage>
  );
}

/** Each model's own mark; grey until it is downloaded. */
const LOOK: Record<VoiceModelView["role"], readonly [IconName, Tone]> = {
  asr: ["check", "teal"],
  live: ["bolt", "amber"],
  vad: ["chart", "pink"],
  tts: ["speaker", "green"],
};

export function VoiceModelRow({
  model,
  unavailable,
  label,
  note: summary,
  deleted,
}: {
  model: VoiceModelView;
  unavailable: boolean;
  /** What the model is for; its own name stands in the small line. */
  label: string;
  note?: string;
  deleted(): void;
}) {
  const { t } = useSettings();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const api = window.pibotVoice;
  const download = model.download;
  const run = (action: () => Promise<unknown> | undefined) => {
    setBusy(true);
    void Promise.resolve(action()).finally(() => setBusy(false));
  };
  const percent =
    download.state === "downloading" || download.state === "failed"
      ? Math.floor((download.received / download.total) * 100)
      : 0;
  const note = (
    <>
      {summary && <>{summary} · </>}
      {model.name} · {model.author} · {megabytes(model.bytes)} ·{" "}
      <a href={model.licenseUrl} target="_blank" rel="noreferrer">
        {t("voice.license")}
      </a>
    </>
  );
  return (
    <>
      <SettingsRow
        icon={LOOK[model.role][0]}
        tone={download.state === "ready" ? LOOK[model.role][1] : "neutral"}
        label={<span className={styles.name}>{label}</span>}
        note={note}
      >
        <div className={styles.actions}>
          {download.state === "absent" && (
            <Button
              variant="pill"
              disabled={unavailable || busy}
              onClick={() => run(() => api?.download(model.id))}
            >
              {t("voice.download")}
            </Button>
          )}
          {download.state === "downloading" && (
            <Button variant="pill" disabled={busy} onClick={() => run(() => api?.cancel(model.id))}>
              {t("common.cancel")}
            </Button>
          )}
          {download.state === "failed" && (
            <>
              <Button
                variant="pill"
                disabled={unavailable || busy}
                onClick={() => run(() => api?.download(model.id))}
              >
                {t("voice.resume")}
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => run(() => api?.remove(model.id))}
              >
                {t("voice.discard")}
              </Button>
            </>
          )}
          {download.state === "ready" && <Chip tone="ok">{t("voice.downloaded")}</Chip>}
          {download.state === "ready" && !confirm && (
            <Button variant="ghost" disabled={busy} onClick={() => setConfirm(true)}>
              {t("voice.delete")}
            </Button>
          )}
        </div>
      </SettingsRow>
      {download.state === "downloading" && (
        <SettingsLine role="status">
          <span className={styles.progressLine}>
            <progress
              className={styles.progress}
              max={download.total}
              value={download.received}
              aria-label={t("voice.downloading")}
            />
            <span>
              {t(download.source ? "voice.progressFrom" : "voice.progress", {
                percent,
                received: megabytes(download.received),
                total: megabytes(download.total),
                source: download.source ? t(`voice.source.${download.source}`) : "",
              })}
            </span>
          </span>
        </SettingsLine>
      )}
      {download.state === "failed" && (
        <SettingsLine tone="warn" dot="warn" role="status">
          {t(`voice.failed.${download.reason}`, { percent })}
        </SettingsLine>
      )}
      {confirm && download.state === "ready" && (
        <SettingsLine
          tone="warn"
          action={
            <span className={styles.actions}>
              <Button variant="pill" disabled={busy} onClick={() => setConfirm(false)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="pill"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    if (await api?.remove(model.id)) deleted();
                    setConfirm(false);
                  })
                }
              >
                {t("voice.delete")}
              </Button>
            </span>
          }
        >
          {t("voice.deleteConfirm", { size: megabytes(model.bytes) })}
        </SettingsLine>
      )}
    </>
  );
}

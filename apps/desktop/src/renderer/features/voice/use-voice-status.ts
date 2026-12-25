import type { Settings } from "@pibot/protocol";
import { useSettings } from "@pibot/renderer-kit";
import { useEffect, useState } from "react";
import type { VoiceModelId, VoiceStatus } from "../../../shared/voice.ts";

/** The voice engine and models as main reports them; null outside the main desktop window. */
export function useVoiceStatus() {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  useEffect(() => {
    const api = window.pibotVoice;
    if (!api) return;
    let live = true;
    const off = api.onChange((value) => {
      if (live) setStatus(value);
    });
    void api.status().then((value) => {
      if (live && value) setStatus((current) => current ?? value);
    });
    return () => {
      live = false;
      off();
    };
  }, []);
  return status;
}

/** The model the microphone uses: the chosen one while it is downloaded, else the first ready. */
export function activeVoiceModel(
  status: VoiceStatus | null,
  chosen: string | null | undefined,
): VoiceModelId | undefined {
  const ready =
    status?.models.filter((model) => model.role === "asr" && model.download.state === "ready") ??
    [];
  return (ready.find((model) => model.id === chosen) ?? ready[0])?.id;
}

export type VoiceRecognition = NonNullable<Settings["voiceRecognition"]>;

/**
 * The way to recognize speech: what the person chose, else live text corrected at each pause.
 * Someone whose accurate model predates live text keeps what they had until they choose.
 */
export function chosenRecognition(
  status: VoiceStatus | null,
  chosen: VoiceRecognition | undefined,
): VoiceRecognition {
  if (chosen) return chosen;
  const has = (role: "asr" | "live") =>
    status?.models.some((model) => model.role === role && model.download.state !== "absent");
  return has("asr") && !has("live") ? "accurate" : "both";
}

/**
 * `recognition`: how dictation works right now with what is downloaded. Whichever model is there
 * is used while the other one is still on its way. `model`: the accurate one.
 */
export function useVoiceInput() {
  const { settings } = useSettings();
  const status = useVoiceStatus();
  const model =
    status?.engine === "ready" && settings?.voiceInput === true
      ? activeVoiceModel(status, settings?.voiceModel)
      : undefined;
  const live =
    status?.engine === "ready" &&
    settings?.voiceInput === true &&
    status.models.some((entry) => entry.role === "live" && entry.download.state === "ready");
  const wanted = chosenRecognition(status, settings?.voiceRecognition);
  const recognition: VoiceRecognition | undefined =
    live && model ? wanted : live ? "live" : model ? "accurate" : undefined;
  return { status, model, recognition };
}

/** Asks conversation mode to stop listening now, before the switched-off setting is saved. */
export const CONVERSATION_END = "pibot-voice-conversation-end";
export const endConversation = () => window.dispatchEvent(new Event(CONVERSATION_END));

/**
 * Conversation mode. `ready`: it can be started, voice input being on and its models downloaded
 * (the speech model too, unless answering out loud is off). `on`: it is switched on and can at
 * least listen; losing the speech model only makes it silent.
 */
export function useConversationReady() {
  const { settings } = useSettings();
  const { status, model } = useVoiceInput();
  const downloaded = (role: "vad" | "tts") =>
    status?.models.some((entry) => entry.role === role && entry.download.state === "ready") ??
    false;
  const listens = !!model && downloaded("vad");
  const speechReady = downloaded("tts");
  const speaks = settings?.voiceSpeak !== false;
  return {
    ready: listens && (speechReady || !speaks),
    on: settings?.voiceConversation === true && listens,
    model,
    speechReady,
    canSpeak: speaks && speechReady,
  };
}

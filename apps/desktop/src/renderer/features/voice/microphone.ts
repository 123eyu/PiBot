import { VOICE_SAMPLE_RATE } from "../../../shared/voice.ts";
import type { VoiceNotice } from "./use-voice-recorder.ts";
import workletUrl from "./voice-capture.worklet.ts?worker&url";

/** 16 kHz audio from whatever rate the device was kept at. */
export function resample(samples: Float32Array, from: number) {
  if (from === VOICE_SAMPLE_RATE) return samples;
  const length = Math.floor((samples.length * VOICE_SAMPLE_RATE) / from);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const at = (i * from) / VOICE_SAMPLE_RATE;
    const left = Math.floor(at);
    const weight = at - left;
    out[i] = (samples[left] ?? 0) * (1 - weight) + (samples[left + 1] ?? 0) * weight;
  }
  return out;
}

/**
 * Asks for the microphone and hands over its sound in small pieces until stopped. `closed`: closes
 * the microphone at once, also while it is still being opened.
 */
export async function openCapture(options: {
  batchMs: number;
  onChunk(chunk: Float32Array, rate: number): void;
  onLost(): void;
  closed: AbortSignal;
}) {
  if ((await window.pibotVoice?.microphone()) !== "granted")
    throw new DOMException("microphone", "NotAllowedError");
  options.closed.throwIfAborted();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  const free = () => {
    for (const track of stream.getTracks()) track.stop();
  };
  if (options.closed.aborted) free();
  options.closed.throwIfAborted();
  options.closed.addEventListener("abort", free, { once: true });
  let context: AudioContext | undefined;
  try {
    try {
      context = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE, latencyHint: "interactive" });
    } catch {
      // Refused: the device's own rate, resampled by the caller.
      context = new AudioContext({ latencyHint: "interactive" });
    }
    await context.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(context, "pibot-voice-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: "explicit",
      processorOptions: { batchMs: options.batchMs },
    });
    const rate = context.sampleRate;
    node.port.onmessage = (event: MessageEvent) => {
      const { chunk } = event.data as { chunk?: Float32Array };
      if (chunk instanceof Float32Array) options.onChunk(chunk, rate);
    };
    context.createMediaStreamSource(stream).connect(node);
    const opened = context;
    let stopped = false;
    stream.getAudioTracks()[0]?.addEventListener("ended", () => {
      if (!stopped) options.onLost();
    });
    return {
      stop() {
        stopped = true;
        free();
        node.port.onmessage = null;
        node.disconnect();
        void opened.close().catch(() => {
          // Already closed.
        });
      },
    };
  } catch (error) {
    free();
    void context?.close().catch(() => {
      // Never started.
    });
    throw error;
  }
}

export function captureFailure(error: unknown): VoiceNotice {
  const name = error instanceof DOMException ? error.name : "";
  return name === "NotAllowedError" || name === "SecurityError"
    ? "denied"
    : name === "NotFoundError" || name === "OverconstrainedError"
      ? "no_device"
      : "failed";
}

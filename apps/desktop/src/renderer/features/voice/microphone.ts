import { VOICE_MAX_SECONDS, VOICE_SAMPLE_RATE } from "../../../shared/voice.ts";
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

/** Silence produces chunks too. Neither deadline can depend on the device delivering samples. */
export function watchRecording(stream: MediaStream, end: (why: VoiceNotice) => void) {
  const owner = new AbortController();
  const { signal } = owner;
  const lost = () => {
    if (!signal.aborted) end("interrupted");
  };
  const limit = setTimeout(() => end("too_long"), VOICE_MAX_SECONDS * 1_000);
  let gap = setTimeout(lost, 5_000);
  const track = stream.getAudioTracks()[0];
  track?.addEventListener("ended", lost, { signal });
  // A headset that switches over mutes the track for a moment, and silence still arrives as chunks.
  let muted: ReturnType<typeof setTimeout> | undefined;
  track?.addEventListener(
    "mute",
    () => {
      clearTimeout(muted);
      muted = setTimeout(lost, 5_000);
    },
    { signal },
  );
  track?.addEventListener("unmute", () => clearTimeout(muted), { signal });
  // Let the caller take ownership before reporting a track already lost during acquisition.
  if (!track || track.readyState === "ended") queueMicrotask(lost);
  void (async () => {
    try {
      const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
      if (signal.aborted) return;
      const check = () => {
        if (status.state === "denied") lost();
      };
      status.addEventListener("change", check, { signal });
      check();
    } catch {
      // Where permission changes are unavailable, track loss and the deadlines still apply.
    }
  })();
  return {
    lost,
    chunk() {
      if (signal.aborted) return;
      clearTimeout(gap);
      gap = setTimeout(lost, 5_000);
    },
    stop() {
      if (signal.aborted) return;
      owner.abort();
      clearTimeout(gap);
      clearTimeout(muted);
      clearTimeout(limit);
      for (const input of stream.getTracks()) input.stop();
    },
  };
}

/**
 * Asks for the microphone and hands over its sound in small pieces until stopped. `closed`: closes
 * the microphone at once, also while it is still being opened.
 */
export async function openCapture(options: {
  batchMs: number;
  onChunk(chunk: Float32Array, rate: number): void;
  onLost(why: VoiceNotice): void;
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
  const watch = watchRecording(stream, options.onLost);
  if (options.closed.aborted) watch.stop();
  options.closed.throwIfAborted();
  options.closed.addEventListener("abort", watch.stop, { once: true });
  let context: AudioContext | undefined;
  try {
    try {
      context = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE, latencyHint: "interactive" });
    } catch {
      // Refused: the device's own rate, resampled by the caller.
      context = new AudioContext({ latencyHint: "interactive" });
    }
    await context.audioWorklet.addModule(workletUrl);
    options.closed.throwIfAborted();
    const node = new AudioWorkletNode(context, "pibot-voice-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: "explicit",
      processorOptions: { batchMs: options.batchMs },
    });
    const rate = context.sampleRate;
    node.onprocessorerror = watch.lost;
    node.port.onmessage = (event: MessageEvent) => {
      const { chunk } = event.data as { chunk?: Float32Array };
      if (!(chunk instanceof Float32Array) || !chunk.length) return;
      watch.chunk();
      options.onChunk(chunk, rate);
    };
    context.createMediaStreamSource(stream).connect(node);
    const opened = context;
    return {
      stop() {
        watch.stop();
        node.port.onmessage = null;
        node.disconnect();
        void opened.close().catch(() => {
          // Already closed.
        });
      },
    };
  } catch (error) {
    watch.stop();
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

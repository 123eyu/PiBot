import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { VOICE_MAX_SECONDS, VOICE_SAMPLE_RATE, type VoiceModelId } from "../../../shared/voice.ts";
import { watchRecording } from "./microphone.ts";
import workletUrl from "./voice-capture.worklet.ts?worker&url";

export type VoicePhase = "idle" | "starting" | "recording" | "transcribing";
export type VoiceNotice =
  | "denied"
  | "no_device"
  | "empty"
  | "interrupted"
  | "failed"
  | "busy"
  | "no_model"
  | "too_long"
  | "slow";

/** Under this much audio a press was a slip, not speech. */
const MIN_SECONDS = 0.4;
/** Peak below this is silence (or a muted input), not worth a decode. */
const SILENCE_PEAK = 0.003;

interface Session {
  watch: ReturnType<typeof watchRecording>;
  context: AudioContext;
  node: AudioWorkletNode;
  chunks: Float32Array[];
  length: number;
  done: Promise<void>;
  finished(): void;
}

function release(session: Session) {
  session.watch.stop();
  session.node.port.onmessage = null;
  session.node.disconnect();
  void session.context.close().catch(() => {
    // Already closed: nothing else holds the device.
  });
}

async function openContext(stream: MediaStream) {
  // Asking for 16 kHz lets Chromium resample the microphone; where that is refused the device
  // rate is kept and the recogniser resamples instead.
  for (const options of [{ sampleRate: VOICE_SAMPLE_RATE }, {}] as AudioContextOptions[]) {
    const context = new AudioContext({ ...options, latencyHint: "interactive" });
    try {
      await context.audioWorklet.addModule(workletUrl);
      const source = context.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(context, "pibot-voice-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 1,
        channelCountMode: "explicit",
      });
      source.connect(node);
      return { context, node };
    } catch (error) {
      await context.close().catch(() => {
        // The context never started; nothing to release.
      });
      if (!options.sampleRate) throw error;
    }
  }
  throw new Error("audio_context");
}

/**
 * Press to record, press again to stop; the recording is decoded on this computer and handed to
 * `onText`. Audio exists only in memory and is dropped as soon as it has been decoded.
 */
export function useVoiceRecorder(model: VoiceModelId | undefined, onText: (text: string) => void) {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [notice, setNotice] = useState<VoiceNotice>();
  const [startedAt, setStartedAt] = useState<number>();
  const session = useRef<Session | undefined>(undefined);
  const generation = useRef(0);
  const text = useRef(onText);
  text.current = onText;

  const finish = useCallback(
    async (decode: boolean) => {
      const current = session.current;
      if (!current) return;
      session.current = undefined;
      const run = generation.current;
      if (!decode) {
        release(current);
        setStartedAt(undefined);
        setPhase("idle");
        return;
      }
      // Only the worklet's partial batch needs draining. No new input belongs to this recording.
      current.watch.stop();
      setStartedAt(undefined);
      const rate = current.context.sampleRate;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        current.node.port.postMessage("flush");
        await Promise.race([
          current.done,
          new Promise<void>((resolve) => {
            timeout = setTimeout(() => {
              if (run === generation.current) setNotice("interrupted");
              resolve();
            }, 500);
          }),
        ]);
      } catch {
        // A broken port cannot return the partial batch. Keep the complete chunks.
        if (run === generation.current) setNotice("interrupted");
      } finally {
        clearTimeout(timeout);
        release(current);
      }
      if (run !== generation.current) return;
      if (!model) {
        setPhase("idle");
        return;
      }
      const samples = new Float32Array(current.length);
      let offset = 0;
      let peak = 0;
      for (const chunk of current.chunks) {
        samples.set(chunk, offset);
        offset += chunk.length;
        for (const value of chunk) peak = Math.max(peak, Math.abs(value));
      }
      if (samples.length < rate * MIN_SECONDS || peak < SILENCE_PEAK) {
        setNotice((now) => (now === "interrupted" ? now : "empty"));
        setPhase("idle");
        return;
      }
      setPhase("transcribing");
      const result = await window.pibotVoice?.transcribe({ model, sampleRate: rate, samples });
      if (run !== generation.current) return;
      setPhase("idle");
      if (!result?.ok) {
        setNotice(
          result?.reason === "busy"
            ? "busy"
            : result?.reason === "no_model"
              ? "no_model"
              : "failed",
        );
        return;
      }
      if (!result.text.trim()) setNotice("empty");
      else text.current(result.text.trim());
    },
    [model],
  );

  /** The microphone while its sound is not taken in yet. */
  const opening = useRef<ReturnType<typeof watchRecording> | undefined>(undefined);
  const closeOpening = useCallback(() => {
    opening.current?.stop();
    opening.current = undefined;
  }, []);
  const start = useCallback(async () => {
    const api = window.pibotVoice;
    if (!api || !model || session.current || opening.current) return;
    const run = ++generation.current;
    setNotice(undefined);
    setPhase("starting");
    const stale = () => run !== generation.current;
    if ((await api.microphone()) !== "granted") {
      if (stale()) return;
      setNotice("denied");
      setPhase("idle");
      return;
    }
    // Cancelled while the system was asking: the microphone is not opened any more.
    if (stale()) return;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (error) {
      if (stale()) return;
      const name = error instanceof DOMException ? error.name : "";
      setNotice(
        name === "NotAllowedError" || name === "SecurityError"
          ? "denied"
          : name === "NotFoundError" || name === "OverconstrainedError"
            ? "no_device"
            : "failed",
      );
      setPhase("idle");
      return;
    }
    if (stale()) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    const watch = watchRecording(stream, (why) => {
      if (stale()) return;
      setNotice(why);
      if (session.current) void finish(true);
      else {
        generation.current++;
        closeOpening();
        setPhase("idle");
      }
    });
    opening.current = watch;
    let opened: Awaited<ReturnType<typeof openContext>>;
    try {
      opened = await openContext(stream);
    } catch {
      if (stale()) return;
      closeOpening();
      setNotice("failed");
      setPhase("idle");
      return;
    }
    let finished = () => {};
    const done = new Promise<void>((resolve) => {
      finished = resolve;
    });
    const current: Session = { watch, ...opened, chunks: [], length: 0, done, finished };
    if (stale()) {
      release(current);
      return;
    }
    const limit = VOICE_MAX_SECONDS * opened.context.sampleRate;
    opened.node.onprocessorerror = watch.lost;
    opened.node.port.onmessage = (event: MessageEvent) => {
      const data = event.data as { chunk?: Float32Array; done?: boolean };
      if (data.done) current.finished();
      if (!(data.chunk instanceof Float32Array) || current.length >= limit) return;
      if (!data.chunk.length) return;
      watch.chunk();
      current.chunks.push(data.chunk);
      current.length += data.chunk.length;
      if (current.length >= limit && session.current === current) {
        setNotice("too_long");
        void finish(true);
      }
    };
    opening.current = undefined;
    session.current = current;
    setStartedAt(Date.now());
    setPhase("recording");
  }, [closeOpening, finish, model]);

  const cancel = useCallback(() => {
    generation.current++;
    closeOpening();
    void finish(false);
    setPhase("idle");
  }, [closeOpening, finish]);

  const stop = useCallback(() => {
    if (session.current) void finish(true);
    else if (phase === "starting" || phase === "idle") cancel();
  }, [cancel, finish, phase]);

  const toggle = useCallback(() => {
    if (phase === "recording") void finish(true);
    else if (phase === "starting") cancel();
    else if (phase === "idle") void start();
  }, [cancel, finish, phase, start]);

  // Leaving the conversation (or turning voice off) drops the recording and frees the device.
  useLayoutEffect(
    () => () => {
      generation.current++;
      closeOpening();
      const current = session.current;
      session.current = undefined;
      if (current) release(current);
    },
    [closeOpening],
  );

  return {
    phase,
    notice,
    startedAt,
    toggle,
    stop,
    cancel,
    dismiss: () => setNotice(undefined),
  };
}

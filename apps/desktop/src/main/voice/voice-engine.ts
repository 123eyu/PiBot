/*
 * Runs recognition in voice-worker.js (Electron utility process). One dictation at a time: a
 * person dictates one message at a time, and a second decode would only double the memory.
 * Conversation mode (live listening and spoken replies) uses the same process and the same
 * recognizer. The worker exits after a few idle minutes, never while listening or speaking, so
 * the model's ~1 GB is not held while nobody talks.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Logger } from "@pibot/observability";
import { utilityProcess } from "electron";
import type {
  VoiceConversationEvent,
  VoiceDictationEvent,
  VoiceTranscribeResult,
} from "../../shared/voice.ts";
import { VoiceWorkerReplySchema } from "./voice-protocol.ts";

const IDLE_MS = 3 * 60_000;
/** Loading the model takes a few seconds; decoding runs well under real time on a laptop. */
const BASE_TIMEOUT_MS = 60_000;

/**
 * The packaged app stages the target's sherpa-onnx addon in Resources/voice-engine
 * (prepare-resources.mjs); development builds use the installed platform package.
 */
export function voiceEngineDir(resourcesDir: string | undefined, packaged: boolean) {
  const addon = (dir: string) => existsSync(join(dir, "sherpa-onnx.node"));
  if (packaged) {
    const dir = resourcesDir ? join(resourcesDir, "voice-engine") : undefined;
    return dir && addon(dir) ? dir : undefined;
  }
  const target = `sherpa-onnx-${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
  try {
    const require = createRequire(import.meta.url);
    const node = createRequire(require.resolve("sherpa-onnx-node/package.json"));
    const dir = dirname(node.resolve(`${target}/package.json`));
    return addon(dir) ? dir : undefined;
  } catch {
    // No engine for this platform in development: voice input reports itself unavailable.
    return undefined;
  }
}

export interface VoiceEngine {
  readonly available: boolean;
  transcribe(input: {
    modelDir: string;
    samples: Float32Array;
    sampleRate: number;
  }): Promise<VoiceTranscribeResult>;
  /** Live dictation; text arrives as dictation events with the returned id. */
  dictate(input: { liveDir: string; modelDir?: string }): number | undefined;
  /** Loads the live model; the usual idle time later frees it again. */
  warmDictation(liveDir: string): void;
  /** ~50 ms of 16 kHz mono audio; ignored unless dictating. */
  dictateAudio(samples: Float32Array): void;
  /** `keep`: settle what was said (ends with an `end` event); otherwise drop it. */
  endDictation(keep: boolean): void;
  onDictation(listener: (event: VoiceDictationEvent) => void): () => void;
  /** Conversation mode: start cutting the microphone stream into utterances and decoding them. */
  listen(input: { modelDir: string; vadModel: string; speechDir?: string }): boolean;
  /** ~50 ms of 16 kHz mono audio from the window; ignored unless listening. */
  hear(samples: Float32Array): void;
  stopListening(): void;
  readonly listening: boolean;
  /** Synthesizes `text`; the audio arrives as conversation events with the returned id. */
  speak(input: { modelDir: string; text: string }): number | undefined;
  cancelSpeech(id: number): void;
  onConversation(listener: (event: VoiceConversationEvent) => void): () => void;
  /** Ends the worker so the model's files are no longer open (before deleting them). */
  release(): void;
  dispose(): void;
}

export function createVoiceEngine(options: {
  outputDir: string;
  engineDir: string | undefined;
  logger: Pick<Logger, "info" | "warn">;
}): VoiceEngine {
  const entry = join(options.outputDir, "voice-worker.js");
  let worker: Electron.UtilityProcess | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let nextId = 1;
  let disposed = false;
  let listening = false;
  let nextSpeech = 1;
  let nextDictation = 1;
  let dictating: number | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  const dictation = new Set<(event: VoiceDictationEvent) => void>();
  const dictated = (event: VoiceDictationEvent) => {
    for (const listener of dictation) listener(event);
  };
  const endDictating = (failed: boolean) => {
    clearTimeout(settleTimer);
    const id = dictating;
    dictating = undefined;
    if (id !== undefined) dictated({ type: "end", id, failed });
    rest();
  };
  /** Replies still being synthesized; the worker stays up until they are spoken. */
  const speeches = new Set<number>();
  const conversation = new Set<(event: VoiceConversationEvent) => void>();
  const tell = (event: VoiceConversationEvent) => {
    for (const listener of conversation) listener(event);
  };
  /** Idle means nothing to decode, nobody listening and nothing left to say. */
  const rest = () => {
    clearTimeout(idle);
    if (!disposed && !busy && !listening && dictating === undefined && speeches.size === 0)
      idle = setTimeout(stop, IDLE_MS);
  };
  let pending:
    | {
        id: number;
        resolve(result: VoiceTranscribeResult): void;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined;

  const finish = (result: VoiceTranscribeResult) => {
    const current = pending;
    if (!current) return;
    pending = undefined;
    clearTimeout(current.timer);
    busy = false;
    current.resolve(result);
    rest();
  };

  function stop() {
    clearTimeout(idle);
    const current = worker;
    worker = undefined;
    current?.kill();
  }

  function start() {
    if (worker || !options.engineDir) return worker;
    const proc = utilityProcess.fork(entry, [`--voice-engine=${options.engineDir}`], {
      serviceName: "Pi Bot Voice",
      stdio: "ignore",
    });
    proc.on("message", (message: unknown) => {
      const parsed = VoiceWorkerReplySchema.safeParse(message);
      if (!parsed.success) return;
      const reply = parsed.data;
      switch (reply.type) {
        case "dictate.text":
          if (reply.id === dictating)
            dictated({
              type: "text",
              id: reply.id,
              stretch: reply.stretch,
              text: reply.text,
              settled: reply.settled,
            });
          return;
        case "dictate.slow":
          options.logger.info(
            JSON.stringify({ module: "voice", event: "voice_dictation_live_only" }),
          );
          if (reply.id === dictating) dictated({ type: "slow", id: reply.id });
          return;
        case "dictate.end":
          if (reply.id === dictating) endDictating(reply.failed);
          return;
        case "listen.onset":
          if (listening) tell({ type: "onset" });
          return;
        case "listen.heard":
          if (listening)
            tell({
              type: "heard",
              text: reply.text,
              speechMs: reply.speechMs,
              decodeMs: reply.decodeMs,
            });
          return;
        case "listen.failed":
          if (!listening) return;
          listening = false;
          tell({ type: "stopped", reason: reply.reason });
          rest();
          return;
        case "speak.audio":
          if (!speeches.has(reply.id)) return;
          if (reply.last) speeches.delete(reply.id);
          tell({
            type: "audio",
            id: reply.id,
            samples: reply.samples,
            sampleRate: reply.sampleRate,
            last: reply.last,
          });
          if (reply.last) rest();
          return;
        case "speak.failed":
          if (!speeches.delete(reply.id)) return;
          tell({ type: "speak_failed", id: reply.id });
          rest();
          return;
      }
      if (reply.id !== pending?.id) return;
      if (reply.type === "result") {
        options.logger.info(
          JSON.stringify({
            module: "voice",
            event: "voice_transcribed",
            loadMs: Math.round(reply.loadMs),
            decodeMs: Math.round(reply.decodeMs),
          }),
        );
        finish({ ok: true, text: reply.text });
      } else finish({ ok: false, reason: reply.reason });
    });
    proc.on("exit", (code) => {
      if (worker === proc) worker = undefined;
      if (listening) {
        listening = false;
        tell({ type: "stopped", reason: "engine_failed" });
      }
      for (const id of speeches) tell({ type: "speak_failed", id });
      speeches.clear();
      if (dictating !== undefined) endDictating(true);
      if (pending) {
        options.logger.warn(JSON.stringify({ module: "voice", event: "voice_worker_exit", code }));
        finish({ ok: false, reason: "engine_failed" });
      }
    });
    worker = proc;
    return proc;
  }

  return {
    get available() {
      return !!options.engineDir;
    },
    transcribe({ modelDir, samples, sampleRate }) {
      if (disposed || !options.engineDir)
        return Promise.resolve({ ok: false, reason: "engine_unavailable" });
      if (busy) return Promise.resolve({ ok: false, reason: "busy" });
      const proc = start();
      if (!proc) return Promise.resolve({ ok: false, reason: "engine_unavailable" });
      busy = true;
      clearTimeout(idle);
      const id = nextId++;
      const seconds = samples.length / sampleRate;
      return new Promise((resolve) => {
        const timer = setTimeout(
          () => {
            // A stuck decode keeps the process and its memory: end it, the next request restarts it.
            finish({ ok: false, reason: "timeout" });
            stop();
          },
          BASE_TIMEOUT_MS + seconds * 2_000,
        );
        pending = { id, resolve, timer };
        proc.postMessage({ type: "transcribe", id, modelDir, sampleRate, samples });
      });
    },
    dictate({ liveDir, modelDir }) {
      if (disposed || !options.engineDir || dictating !== undefined) return undefined;
      const proc = start();
      if (!proc) return undefined;
      clearTimeout(idle);
      dictating = nextDictation++;
      proc.postMessage({ type: "dictate.start", id: dictating, liveDir, modelDir });
      return dictating;
    },
    warmDictation(liveDir) {
      if (disposed || !options.engineDir || dictating !== undefined) return;
      start()?.postMessage({ type: "dictate.warm", liveDir });
      rest();
    },
    dictateAudio(samples) {
      if (dictating !== undefined) worker?.postMessage({ type: "dictate.audio", samples });
    },
    endDictation(keep) {
      if (dictating === undefined) return;
      if (keep) {
        worker?.postMessage({ type: "dictate.stop" });
        // A stuck decode must not leave the composer waiting for its last words.
        settleTimer = setTimeout(() => {
          endDictating(true);
          stop();
        }, BASE_TIMEOUT_MS);
        return;
      }
      worker?.postMessage({ type: "dictate.cancel" });
      dictating = undefined;
      clearTimeout(settleTimer);
      rest();
    },
    onDictation(listener) {
      dictation.add(listener);
      return () => dictation.delete(listener);
    },
    get listening() {
      return listening;
    },
    listen({ modelDir, vadModel, speechDir }) {
      if (disposed || !options.engineDir) return false;
      const proc = start();
      if (!proc) return false;
      clearTimeout(idle);
      listening = true;
      proc.postMessage({ type: "listen.start", modelDir, vadModel, speechDir });
      return true;
    },
    hear(samples) {
      if (listening) worker?.postMessage({ type: "listen.audio", samples });
    },
    stopListening() {
      if (!listening) return;
      listening = false;
      worker?.postMessage({ type: "listen.stop" });
      rest();
    },
    speak({ modelDir, text }) {
      if (disposed || !options.engineDir) return undefined;
      const proc = start();
      if (!proc) return undefined;
      clearTimeout(idle);
      const id = nextSpeech++;
      speeches.add(id);
      proc.postMessage({ type: "speak", id, modelDir, text });
      return id;
    },
    cancelSpeech(id) {
      if (speeches.has(id)) worker?.postMessage({ type: "speak.cancel", id });
    },
    onConversation(listener) {
      conversation.add(listener);
      return () => conversation.delete(listener);
    },
    release() {
      finish({ ok: false, reason: "engine_failed" });
      if (listening) {
        listening = false;
        tell({ type: "stopped", reason: "engine_failed" });
      }
      if (dictating !== undefined) endDictating(true);
      stop();
    },
    dispose() {
      disposed = true;
      listening = false;
      conversation.clear();
      dictation.clear();
      dictating = undefined;
      clearTimeout(settleTimer);
      finish({ ok: false, reason: "engine_unavailable" });
      stop();
    },
  };
}

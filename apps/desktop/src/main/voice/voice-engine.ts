/*
 * Runs recognition in voice-worker.js (Electron utility process). One dictation at a time: a
 * person dictates one message at a time, and a second decode would only double the memory.
 * Conversation mode (live listening and spoken replies) uses the same process and the same
 * recognizer. The worker exits after a few idle minutes, sooner when the computer is short of
 * memory, never while listening or speaking, so the model's ~1 GB is not held while nobody talks.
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
import { type MemoryPressure, memoryPressure } from "./memory-pressure.ts";
import { PreviewText, type VoiceWorkerReply, VoiceWorkerReplySchema } from "./voice-protocol.ts";

const IDLE_MS = 3 * 60_000;
/** How long an idle worker stays when the computer is short of memory; otherwise only IDLE_MS counts. */
const SHORT_MS: Record<MemoryPressure, number> = {
  normal: Number.POSITIVE_INFINITY,
  warning: 90_000,
  critical: 10_000,
};
/** The memory is looked at only while the worker is idle: after the shortest time, then this often. */
const LOOK_MS = 20_000;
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
  listen(input: {
    session: number;
    modelDir: string;
    vadModel: string;
    speechDir?: string;
  }): boolean;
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
  /** The computer has little memory: an idle worker goes sooner. */
  lowMemory?: boolean;
  previewDir?: () => Promise<string | undefined>;
  outputDir: string;
  engineDir: string | undefined;
  logger: Pick<Logger, "info" | "warn">;
}): VoiceEngine {
  const entry = join(options.outputDir, "voice-worker.js");
  let worker: Electron.UtilityProcess | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let early: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let nextId = 1;
  let disposed = false;
  /** The running session and its process: an old one's late failure or exit is not its own. */
  let listening: { session: number; proc: Electron.UtilityProcess } | undefined;
  /** Stopped sessions whose last words are still being recognized. */
  const ending = new Set<number>();
  const endAll = () => {
    for (const session of ending) {
      // What was still to be recognized is lost, and nobody knows whether that was a "stop".
      tell({ type: "heard", session, from: 0, text: "", speechMs: 0, decodeMs: 0 });
      tell({ type: "over", session });
    }
    ending.clear();
  };
  let nextSpeech = 1;
  let nextDictation = 1;
  /** The running dictation; like every other work it ends with its own process, not an older one. */
  let dictating: number | undefined;
  let dictatingIn: Electron.UtilityProcess | undefined;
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
  const speeches = new Map<number, Electron.UtilityProcess>();
  const conversation = new Set<(event: VoiceConversationEvent) => void>();
  const tell = (event: VoiceConversationEvent) => {
    for (const listener of conversation) listener(event);
  };
  const awake = () => {
    clearTimeout(idle);
    clearTimeout(early);
    idle = undefined;
  };
  let preview: ReturnType<typeof openPreview> | undefined;

  function openPreview(session: number, resolveDir: () => Promise<string | undefined>) {
    let child: Electron.UtilityProcess | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let owner: { from: number; cursor: number } | undefined;
    let pending: typeof owner | null = null; // null while loading
    let stopped = false;
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      const proc = child;
      child = owner = pending = undefined;
      proc?.kill();
    };
    const fail = () => {
      if (owner && !stopped) tell({ type: "preview", session, from: owner.from, text: "" });
      stop();
    };
    // One outstanding pull or decode. A slow preview never queues microphone buffers.
    const pull = () => {
      if (!owner || !child || pending !== undefined) return;
      const { from, cursor } = owner;
      try {
        listening?.proc.postMessage({ type: "listen.pull", session, from, cursor });
      } catch {
        fail();
      }
    };
    void resolveDir()
      .then((dir) => {
        if (stopped || !dir || dir.length > 4096) return;
        const proc = utilityProcess.fork(
          entry,
          [`--voice-engine=${options.engineDir}`, `--preview=${dir}`],
          { serviceName: "Pi Bot Preview", stdio: "ignore" },
        );
        child = proc;
        timer = setTimeout(fail, 15_000);
        proc.once("exit", () => {
          if (!stopped) fail();
        });
        proc.on("message", (raw: unknown) => {
          if (stopped || listening?.session !== session) return;
          clearTimeout(timer);
          const text = raw === null ? null : PreviewText.safeParse(raw).data;
          if (text === undefined || pending === undefined) return fail();
          if (owner && pending === owner && text !== null) {
            tell({ type: "preview", session, from: owner.from, text });
          }
          pending = undefined;
          pull();
        });
      })
      .catch(fail);
    return {
      stop,
      begin(from: number) {
        owner = { from, cursor: from };
        pull();
      },
      end(from: number) {
        if (owner?.from !== from) return;
        owner = undefined;
        try {
          child?.postMessage(null);
        } catch {
          fail();
        }
      },
      push(chunk: Extract<VoiceWorkerReply, { type: "listen.pcm" }>) {
        if (!child || !owner || owner.from !== chunk.from || pending !== undefined) return;
        owner.cursor += chunk.samples.length;
        pending = owner;
        timer = setTimeout(fail, 500);
        try {
          child.postMessage(chunk);
        } catch {
          fail();
        }
      },
    };
  }

  function detach() {
    preview?.stop();
    preview = undefined;
    listening = undefined;
  }

  /** Idle means nothing to decode, nobody listening and nothing left to say. */
  const rest = () => {
    awake();
    if (disposed || busy || listening || ending.size > 0) return;
    if (dictating !== undefined || speeches.size > 0) return;
    idle = setTimeout(stop, options.lowMemory ? SHORT_MS.warning : IDLE_MS);
    if (worker) watchMemory(idle, performance.now());
  };
  /** Beside the idle timer: it can only end this same rest sooner. */
  const watchMemory = (own: typeof idle, since: number, wait = SHORT_MS.critical) => {
    early = setTimeout(async () => {
      const pressure = await memoryPressure();
      // Work or a new idle time began meanwhile, or the worker is gone.
      if (idle !== own || !worker) return;
      const left = SHORT_MS[pressure] - (performance.now() - since);
      if (left > 0) return watchMemory(own, since, Math.min(left, LOOK_MS));
      options.logger.info(JSON.stringify({ module: "voice", event: "voice_released", pressure }));
      stop();
    }, wait);
  };
  let pending:
    | {
        id: number;
        proc: Electron.UtilityProcess;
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
    awake();
    const current = worker;
    worker = undefined;
    current?.kill();
    endAll();
  }

  function start() {
    if (worker || !options.engineDir) return worker;
    const proc = utilityProcess.fork(entry, [`--voice-engine=${options.engineDir}`], {
      serviceName: "Pi Bot Voice",
      stdio: "ignore",
    });
    proc.on("message", (message: unknown) => {
      // Ended already: a newer process may be at work under the same names.
      if (worker !== proc) return;
      const parsed = VoiceWorkerReplySchema.safeParse(message);
      if (!parsed.success) return;
      const reply = parsed.data;
      if ("session" in reply && reply.session !== listening?.session) {
        if (!ending.has(reply.session)) return;
        if (reply.type === "listen.onset") return;
        // One of its utterances failed; the next one may still be a "stop".
        if (reply.type === "listen.failed") {
          tell({
            type: "heard",
            session: reply.session,
            from: 0,
            text: "",
            speechMs: 0,
            decodeMs: 0,
          });
          return;
        }
        if (reply.type === "listen.over") {
          ending.delete(reply.session);
          tell({ type: "over", session: reply.session });
          rest();
          return;
        }
      }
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
          tell({ type: "onset", session: reply.session, from: reply.from });
          preview?.begin(reply.from);
          return;
        case "listen.pcm":
          preview?.push(reply);
          return;
        case "listen.over":
          return;
        case "listen.heard":
          preview?.end(reply.from);
          tell({
            type: "heard",
            session: reply.session,
            from: reply.from,
            text: reply.text,
            ...(reply.again ? { again: reply.again } : {}),
            speechMs: reply.speechMs,
            decodeMs: reply.decodeMs,
          });
          return;
        case "listen.failed":
          // With more to come the window ends the session itself and still gets the rest.
          if (!reply.more) detach();
          tell({
            type: "stopped",
            session: reply.session,
            reason: reply.reason,
            ...(reply.more ? { more: true } : {}),
          });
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
      if (worker === proc) {
        worker = undefined;
        endAll();
      }
      if (listening?.proc === proc) {
        const { session } = listening;
        detach();
        tell({ type: "stopped", session, reason: "engine_failed" });
      }
      for (const [id, own] of speeches)
        if (own === proc) {
          speeches.delete(id);
          tell({ type: "speak_failed", id });
        }
      if (dictating !== undefined && dictatingIn === proc) endDictating(true);
      if (pending?.proc === proc) {
        options.logger.warn(JSON.stringify({ module: "voice", event: "voice_worker_exit", code }));
        finish({ ok: false, reason: "engine_failed" });
      }
      rest();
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
      awake();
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
        pending = { id, proc, resolve, timer };
        proc.postMessage({ type: "transcribe", id, modelDir, sampleRate, samples });
      });
    },
    dictate({ liveDir, modelDir }) {
      if (disposed || !options.engineDir || dictating !== undefined) return undefined;
      const proc = start();
      if (!proc) return undefined;
      awake();
      dictating = nextDictation++;
      dictatingIn = proc;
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
      return !!listening;
    },
    listen({ session, modelDir, vadModel, speechDir }) {
      if (disposed || !options.engineDir) return false;
      const proc = start();
      if (!proc) return false;
      awake();
      listening = { session, proc };
      proc.postMessage({ type: "listen.start", session, modelDir, vadModel, speechDir });
      preview?.stop();
      preview = options.previewDir && openPreview(session, options.previewDir);
      return true;
    },
    hear(samples) {
      if (listening) worker?.postMessage({ type: "listen.audio", samples });
    },
    stopListening() {
      if (!listening) return;
      ending.add(listening.session);
      detach();
      worker?.postMessage({ type: "listen.stop" });
      rest();
    },
    speak({ modelDir, text }) {
      if (disposed || !options.engineDir) return undefined;
      const proc = start();
      if (!proc) return undefined;
      awake();
      const id = nextSpeech++;
      speeches.set(id, proc);
      proc.postMessage({ type: "speak", id, modelDir, text });
      return id;
    },
    cancelSpeech(id) {
      if (!speeches.delete(id)) return;
      worker?.postMessage({ type: "speak.cancel", id });
      // Nobody waits for it any more, whether or not the process still brings it to an end.
      rest();
    },
    onConversation(listener) {
      conversation.add(listener);
      return () => conversation.delete(listener);
    },
    release() {
      finish({ ok: false, reason: "engine_failed" });
      if (listening) {
        const { session } = listening;
        detach();
        tell({ type: "stopped", session, reason: "engine_failed" });
      }
      if (dictating !== undefined) endDictating(true);
      stop();
    },
    dispose() {
      disposed = true;
      ending.clear();
      detach();
      conversation.clear();
      dictation.clear();
      dictating = undefined;
      clearTimeout(settleTimer);
      finish({ ok: false, reason: "engine_unavailable" });
      stop();
    },
  };
}

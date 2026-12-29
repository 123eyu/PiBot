/*
 * Utility process for on-device speech recognition. The sherpa-onnx addon and ONNX Runtime are
 * native code that loads a gigabyte of weights; keeping them here means a crash or an
 * out-of-memory kill takes down only this process, and the host reclaims the memory by ending
 * it when voice input has been idle for a while.
 *
 * The engine folder comes from the host (argv): the packaged app's Resources/voice-engine, or
 * the sherpa-onnx platform package in development.
 */
import { constants, cpus, setPriority } from "node:os";
import { join } from "node:path";
import { implausibleShortTranscript, isFiller } from "../../shared/voice-fillers.ts";
import {
  PreviewChunk,
  PreviewText,
  type VoiceWorkerReply,
  VoiceWorkerRequestSchema,
} from "./voice-protocol.ts";

interface Addon {
  createOfflineRecognizerAsync(config: unknown): Promise<unknown>;
  createOfflineStream(recognizer: unknown): unknown;
  acceptWaveformOffline(stream: unknown, wave: { samples: Float32Array; sampleRate: number }): void;
  decodeOfflineStreamAsync(recognizer: unknown, stream: unknown): Promise<string>;
  createOnlineRecognizer(config: unknown): unknown;
  createOnlineStream(recognizer: unknown): unknown;
  acceptWaveformOnline(stream: unknown, wave: { samples: Float32Array; sampleRate: number }): void;
  isOnlineStreamReady(recognizer: unknown, stream: unknown): boolean;
  decodeOnlineStream(recognizer: unknown, stream: unknown): void;
  getOnlineStreamResultAsJson(recognizer: unknown, stream: unknown): string;
  isEndpoint(recognizer: unknown, stream: unknown): boolean;
  reset(recognizer: unknown, stream: unknown): void;
  createVoiceActivityDetector(config: unknown, bufferSeconds: number): unknown;
  voiceActivityDetectorAcceptWaveform(vad: unknown, samples: Float32Array): void;
  voiceActivityDetectorIsDetected(vad: unknown): boolean;
  voiceActivityDetectorIsEmpty(vad: unknown): boolean;
  voiceActivityDetectorFront(
    vad: unknown,
    external: boolean,
  ): { samples: Float32Array; start: number };
  voiceActivityDetectorPop(vad: unknown): void;
  voiceActivityDetectorReset(vad: unknown): void;
  voiceActivityDetectorFlush(vad: unknown): void;
  createOfflineTtsAsync(config: unknown): Promise<unknown>;
  offlineTtsGenerateAsync(
    tts: unknown,
    request: {
      text: string;
      sid: number;
      speed: number;
      enableExternalBuffer?: boolean;
      callback?: (info: { samples: Float32Array; progress: number }) => number;
    },
  ): Promise<{ samples: Float32Array<ArrayBuffer>; sampleRate: number }>;
}

const engineDir = process.argv.find((arg) => arg.startsWith("--voice-engine="))?.slice(15);
let addon: Addon | undefined;
let loaded: { modelDir: string; recognizer: Promise<unknown> } | undefined;

function loadAddon(): Addon | undefined {
  if (addon || !engineDir) return addon;
  try {
    // A plain require of an absolute path: the addon finds ONNX Runtime beside itself
    // (@loader_path / $ORIGIN / the DLL's own folder).
    const module = { exports: {} as Addon };
    process.dlopen(module, join(engineDir, "sherpa-onnx.node"));
    addon = module.exports;
  } catch {
    addon = undefined;
  }
  return addon;
}

function recognizerFor(engine: Addon, modelDir: string) {
  if (loaded?.modelDir !== modelDir) {
    loaded = {
      modelDir,
      recognizer: engine.createOfflineRecognizerAsync({
        featConfig: { sampleRate: 16_000, featureDim: 80 },
        modelConfig: {
          qwen3Asr: {
            convFrontend: join(modelDir, "conv_frontend.onnx"),
            encoder: join(modelDir, "encoder.int8.onnx"),
            decoder: join(modelDir, "decoder.int8.onnx"),
            tokenizer: join(modelDir, "tokenizer"),
            hotwords: "",
          },
          tokens: "",
          // Half the cores: recognition finishes in a fraction of real time and the Bot keeps
          // the rest while it works.
          numThreads: Math.max(1, Math.min(4, Math.floor(cpus().length / 2))),
          provider: "cpu",
          debug: 0,
        },
      }),
    };
    // A failed load must not stay cached; the next request tries again.
    loaded.recognizer.catch(() => {
      if (loaded?.modelDir === modelDir) loaded = undefined;
    });
  }
  return loaded.recognizer;
}

/** Longer audio is decoded in pieces: past ~30 s the model stops early or the process aborts. */
const SEGMENT_SECONDS = 20;
/** Each cut falls on the quietest 100 ms of the segment's last few seconds, between words. */
const CUT_WINDOW_SECONDS = 5;

function segments(samples: Float32Array, rate: number) {
  const parts: Float32Array[] = [];
  const longest = SEGMENT_SECONDS * rate;
  const frame = Math.max(1, Math.round(rate / 10));
  let start = 0;
  while (samples.length - start > longest) {
    let cut = start + longest;
    let quietest = Number.POSITIVE_INFINITY;
    for (
      let at = start + longest - CUT_WINDOW_SECONDS * rate;
      at + frame <= start + longest;
      at += frame
    ) {
      let energy = 0;
      for (let i = at; i < at + frame; i++) energy += (samples[i] ?? 0) ** 2;
      if (energy < quietest) {
        quietest = energy;
        cut = at + Math.floor(frame / 2);
      }
    }
    parts.push(samples.subarray(start, cut));
    start = cut;
  }
  parts.push(samples.subarray(start));
  return parts;
}

/** Pieces of one sentence join without a gap in CJK text and with a space between words. */
function joinText(left: string, right: string) {
  if (!left || !right) return left || right;
  return /[A-Za-z0-9.,!?;:]$/.test(left) && /^[A-Za-z0-9]/.test(right)
    ? `${left} ${right}`
    : `${left}${right}`;
}

/** Qwen3-ASR may prefix the text with a language tag such as "language Chinese<asr_text>". */
function clean(text: string) {
  const marker = text.lastIndexOf("<asr_text>");
  return (marker >= 0 ? text.slice(marker + "<asr_text>".length) : text).trim();
}

const send = (reply: VoiceWorkerReply) => process.parentPort.postMessage(reply);

/** One recording's worth of audio, decoded piece by piece with the accurate recognizer. */
async function decode(engine: Addon, handle: unknown, samples: Float32Array, rate: number) {
  let text = "";
  for (const part of segments(samples, rate)) {
    const stream = engine.createOfflineStream(handle);
    engine.acceptWaveformOffline(stream, { samples: part, sampleRate: rate });
    const result = JSON.parse(await engine.decodeOfflineStreamAsync(handle, stream)) as {
      text?: unknown;
    };
    text = joinText(text, clean(typeof result.text === "string" ? result.text : ""));
  }
  return text;
}

/*
 * Live dictation. A small streaming recognizer shows text as the person speaks. Pauses are heard
 * in the sound itself: the recognizer reports one only after the next words have begun, and the
 * cut would fall inside them. At each pause that stretch of audio goes through the accurate recognizer, whose text
 * replaces the stretch: it is better at English names inside Chinese. Without the accurate model
 * the live text is final.
 */
const LIVE_RATE = 16_000;
/**
 * How long a pause ends a stretch. Someone who talks without stopping gets their text corrected
 * too: the longer the stretch, the shorter the breath that will do, but always a breath.
 */
const pauseSeconds = (stretchSeconds: number) =>
  stretchSeconds < 10 ? 0.6 : stretchSeconds < 16 ? 0.3 : 0.15;
/**
 * A stretch cut at one of those short breaths, with speech going on within this long, was cut
 * mid-sentence: the full stop the accurate model closes it with becomes a comma. After an
 * ordinary pause nothing tells a finished sentence from an unfinished one, so its stop stays.
 */
const BREATH_SECONDS = 0.6;
/** After stopping, the live text stands if the last correction takes longer than this. */
const LAST_WORDS_MS = 8_000;
/** Where noise hides pauses the recognizer still finds them, late; the cut then goes back. */
const NOISY_PAUSE_SECONDS = 1.2;
const NOISY_LOOKBACK_SECONDS = 2.5;
/** Below this level it is quiet in any room; above it, quiet is relative to the background. */
const QUIET_LEVEL = 0.004;
/** Silence fed after the last word; the recognizer looks ahead and would otherwise keep it back. */
const FLUSH_SECONDS = 0.7;
/** The next stretch starts a little before the pause ended, so its first sound is not clipped. */
const LEAD_SECONDS = 0.3;
/** Past this the second pass costs more than it gives: text would keep changing long after. */
const BEHIND_MS = 8_000;

let live: { dir: string; recognizer: unknown } | undefined;

function liveRecognizer(engine: Addon, dir: string, threads = 2) {
  if (live?.dir !== dir)
    live = {
      dir,
      recognizer: engine.createOnlineRecognizer({
        featConfig: { sampleRate: LIVE_RATE, featureDim: 80 },
        modelConfig: {
          transducer: {
            encoder: join(dir, "encoder.int8.onnx"),
            decoder: join(dir, "decoder.onnx"),
            joiner: join(dir, "joiner.int8.onnx"),
          },
          tokens: join(dir, "tokens.txt"),
          numThreads: Math.max(1, Math.min(threads, Math.floor(cpus().length / 2))),
          provider: "cpu",
          debug: 0,
        },
        decodingMethod: "greedy_search",
        enableEndpoint: true,
        // Silence with nothing said is heard in the sound itself.
        rule1MinTrailingSilence: 1e6,
        rule2MinTrailingSilence: NOISY_PAUSE_SECONDS,
        // Never by length alone: that would cut a word in half.
        rule3MinUtteranceLength: 1e6,
      }),
    };
  return live.recognizer;
}

/** The live model writes a space after Chinese punctuation and around some characters. */
function tidy(text: string) {
  return text
    .trim()
    .replace(/([\u3000-\u303f\uff00-\uffef])\s+/g, "$1")
    .replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff\u3000-\u303f\uff00-\uffef])/g, "$1");
}

interface Dictation {
  id: number;
  recognizer: unknown;
  stream: unknown;
  /** The accurate model, until this computer turns out too slow for it. */
  modelDir: string | undefined;
  stretch: number;
  shown: string;
  /** The stretch's own sound, exactly what `stream` has been given since its last reset. */
  audio: Float32Array[];
  /** The room's background level, and how long it has been that quiet (seconds). */
  background: number;
  quiet: number;
  /** A pause ended the last stretch and nothing has been said since. */
  resting: boolean;
  /** The stretch that pause ended: how short the pause could be, and how soon speech went on. */
  ended: { breath: boolean; resumedAfter?: number } | undefined;
  /** Live text of the stretches still waiting for their correction. */
  uncorrected: Map<number, string>;
  settling: Promise<void>;
}
let dictation: Dictation | undefined;

function dictateStart(engine: Addon, id: number, liveDir: string, modelDir?: string) {
  const recognizer = liveRecognizer(engine, liveDir);
  dictation = {
    id,
    recognizer,
    stream: engine.createOnlineStream(recognizer),
    modelDir,
    stretch: 0,
    shown: "",
    audio: [],
    background: QUIET_LEVEL,
    quiet: 0,
    resting: false,
    ended: undefined,
    uncorrected: new Map(),
    settling: Promise.resolve(),
  };
  // Loads beside the first words; a failure leaves the live text standing.
  if (modelDir) void recognizerFor(engine, modelDir).catch(() => {});
}

function dictateAudio(engine: Addon, current: Dictation, samples: Float32Array) {
  let energy = 0;
  for (const value of samples) energy += value * value;
  const level = Math.sqrt(energy / samples.length);
  // Falls to a quieter room at once and rises slowly, so speech does not count as background.
  current.background =
    level < current.background ? level : current.background + (level - current.background) * 0.005;
  const quietBefore = current.quiet;
  current.quiet =
    level < Math.max(QUIET_LEVEL, current.background * 2.5)
      ? current.quiet + samples.length / LIVE_RATE
      : 0;
  current.audio.push(samples);
  const resting = current.resting;
  if (resting) {
    // Nobody is speaking: the recognizer rests, and only the latest moment is kept for it.
    const latest = concat(current.audio);
    current.audio = [latest.slice(-LEAD_SECONDS * LIVE_RATE - samples.length)];
    if (current.quiet > 0) return;
    current.resting = false;
    if (current.ended) current.ended.resumedAfter = quietBefore;
  }
  const heard = listenLive(engine, current, resting ? concat(current.audio) : samples);
  const length = current.audio.reduce((sum, part) => sum + part.length, 0) / LIVE_RATE;
  if (current.quiet >= pauseSeconds(length)) {
    listenLive(engine, current, new Float32Array(FLUSH_SECONDS * LIVE_RATE));
    const audio = concat(current.audio);
    current.ended = { breath: pauseSeconds(length) < BREATH_SECONDS };
    endStretch(engine, current, audio, current.shown, audio.length, current.ended);
    // Only the quiet is carried over: the last word belongs to the stretch that ended.
    const lead = Math.min(LEAD_SECONDS, current.quiet) * LIVE_RATE;
    current.audio = [audio.slice(audio.length - Math.floor(lead))];
    current.resting = true;
  } else if (
    current.quiet === 0 &&
    current.shown &&
    engine.isEndpoint(current.recognizer, current.stream)
  ) {
    const audio = concat(current.audio);
    const cut = quietest(audio, audio.length - NOISY_LOOKBACK_SECONDS * LIVE_RATE);
    // Words after the cut belong to the next stretch. A token's time trails its sound a little.
    const count = heard.timestamps.filter((time) => time <= cut / LIVE_RATE + 0.2).length;
    endStretch(engine, current, audio, tidy(heard.tokens.slice(0, count).join("")), cut);
    listenLive(engine, current, concat(current.audio));
  }
}

/** Feeds the live recognizer and shows what it has of this stretch. */
function listenLive(engine: Addon, current: Dictation, samples: Float32Array) {
  const { recognizer, stream } = current;
  engine.acceptWaveformOnline(stream, { samples, sampleRate: LIVE_RATE });
  while (engine.isOnlineStreamReady(recognizer, stream))
    engine.decodeOnlineStream(recognizer, stream);
  const result = JSON.parse(engine.getOnlineStreamResultAsJson(recognizer, stream)) as {
    text?: string;
    tokens?: string[];
    timestamps?: number[];
  };
  const text = tidy(result.text ?? "");
  if (text && text !== current.shown) {
    current.shown = text;
    send({ type: "dictate.text", id: current.id, stretch: current.stretch, text, settled: false });
  }
  return { tokens: result.tokens ?? [], timestamps: result.timestamps ?? [] };
}

/** The middle of the quietest 100 ms at or after `from`. */
function quietest(samples: Float32Array, from: number) {
  const frame = LIVE_RATE / 10;
  let best = Number.POSITIVE_INFINITY;
  let cut = samples.length;
  for (let at = Math.max(0, Math.floor(from)); at + frame <= samples.length; at += frame / 2) {
    let energy = 0;
    for (let i = at; i < at + frame; i++) energy += (samples[i] ?? 0) ** 2;
    if (energy < best) {
      best = energy;
      cut = at + frame / 2;
    }
  }
  return cut;
}

/**
 * The accurate model hears a stretch on its own and closes it with a full stop. Where the live
 * one, which heard the sentence go on, put a comma, or the cut was only a breath, it goes on.
 */
function closing(text: string, heard: string, goesOn: boolean) {
  return goesOn || /[，,、]$/.test(heard)
    ? text.replace(/[。.]$/, (stop) => (stop === "." ? "," : "，"))
    : text;
}

function endStretch(
  engine: Addon,
  current: Dictation,
  audio: Float32Array,
  shown: string,
  cut = audio.length,
  pause?: Dictation["ended"],
) {
  const { id, stretch } = current;
  const samples = audio.slice(0, cut);
  const rest = audio.slice(Math.max(0, cut - LEAD_SECONDS * LIVE_RATE));
  engine.reset(current.recognizer, current.stream);
  current.audio = [rest];
  current.shown = "";
  if (!shown) return;
  current.stretch++;
  const ended = performance.now();
  current.uncorrected.set(stretch, shown);
  const settle = (text: string) => {
    if (dictation !== current) return;
    current.uncorrected.delete(stretch);
    send({ type: "dictate.text", id, stretch, text, settled: true });
  };
  current.settling = current.settling.then(async () => {
    if (current.modelDir && performance.now() - ended > BEHIND_MS) {
      current.modelDir = undefined;
      send({ type: "dictate.slow", id });
    }
    if (!current.modelDir || dictation !== current) return settle(shown);
    try {
      const handle = await recognizerFor(engine, current.modelDir);
      const text = await decode(engine, handle, samples, LIVE_RATE);
      const goesOn =
        !!pause?.breath && pause.resumedAfter !== undefined && pause.resumedAfter < BREATH_SECONDS;
      settle(text ? closing(text, shown, goesOn) : shown);
    } catch {
      settle(shown);
    }
  });
}

async function dictateStop(engine: Addon, current: Dictation) {
  listenLive(engine, current, new Float32Array(FLUSH_SECONDS * LIVE_RATE));
  endStretch(engine, current, concat(current.audio), current.shown);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    current.settling,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LAST_WORDS_MS);
    }),
  ]);
  clearTimeout(timer);
  if (dictation !== current) return;
  dictation = undefined;
  if (current.uncorrected.size > 0) send({ type: "dictate.slow", id: current.id });
  for (const [stretch, text] of current.uncorrected)
    send({ type: "dictate.text", id: current.id, stretch, text, settled: true });
  send({ type: "dictate.end", id: current.id, failed: false });
}

function concat(parts: readonly Float32Array[]) {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/*
 * Conversation mode. The window streams the microphone here in ~50 ms pieces; Silero VAD (512
 * samples a window at 16 kHz) reports the moment speech starts, which the window uses to pause
 * the Bot before any text exists, and hands over each finished utterance, which is decoded with
 * the dictation recognizer. Utterances decode one after another in the order they were spoken.
 */
const LISTEN_RATE = 16_000;
const VAD_WINDOW = 512;
/**
 * Speech shorter than this is a click or a breath; a pause this long ends an utterance. A lone
 * "停" or "stop" lasts about 0.2 s, so the floor sits below it.
 */
const VAD_MIN_SPEECH_S = 0.15;
const VAD_MIN_SILENCE_S = 0.4;
/** One utterance is cut here even if the person keeps talking: the recognizer's sweet spot. */
const VAD_MAX_SPEECH_S = 20;
/**
 * Audio from just before the detector's segment is added back: the detector notices speech a
 * moment late, and a clipped "s" can turn a short "stop" into nothing at all.
 */
const PRE_ROLL = 0.2 * LISTEN_RATE;
/** Enough recent audio to reach back from the end of the longest segment. */
const HISTORY = (VAD_MAX_SPEECH_S + 2) * LISTEN_RATE;

/** What the recognizer made of an utterance; `decodeMs` is the time it took, not the wait. */
interface Decoded {
  text: string;
  decodeMs: number;
}

interface Listener {
  pull?: { from: number; cursor: number };
  session: number;
  vad: unknown;
  modelDir: string;
  pending: Float32Array;
  speaking: boolean;
  decoding: Promise<void>;
  /** The last HISTORY samples the detector was given, as a ring, and how many it was given. */
  history: Float32Array;
  fed: number;
  /** Where the speech being heard began, counted like `fed`. */
  from: number;
}
let listener: Listener | undefined;

function listenStart(
  engine: Addon,
  session: number,
  modelDir: string,
  vadModel: string,
  speechDir?: string,
) {
  listener = {
    session,
    vad: engine.createVoiceActivityDetector(
      {
        sileroVad: {
          model: vadModel,
          threshold: 0.5,
          minSilenceDuration: VAD_MIN_SILENCE_S,
          minSpeechDuration: VAD_MIN_SPEECH_S,
          windowSize: VAD_WINDOW,
          maxSpeechDuration: VAD_MAX_SPEECH_S,
        },
        sampleRate: LISTEN_RATE,
        numThreads: 1,
        provider: "cpu",
        debug: 0,
      },
      VAD_MAX_SPEECH_S + 10,
    ),
    modelDir,
    pending: new Float32Array(0),
    speaking: false,
    decoding: Promise.resolve(),
    history: new Float32Array(HISTORY),
    fed: 0,
    from: 0,
  };
  // Load the recognizer now, so the first utterance does not wait for a gigabyte of weights.
  void recognizerFor(engine, modelDir).catch(() =>
    send({ type: "listen.failed", session, reason: "engine_failed" }),
  );
  // And the voice: a failure here shows up when something is said (speak.failed).
  if (speechDir) void synthesizer(engine, speechDir).catch(() => {});
}

function listenAudio(engine: Addon, samples: Float32Array) {
  const current = listener;
  if (!current) return;
  const joined = new Float32Array(current.pending.length + samples.length);
  joined.set(current.pending);
  joined.set(samples, current.pending.length);
  let at = 0;
  for (; at + VAD_WINDOW <= joined.length; at += VAD_WINDOW) {
    const frame = joined.subarray(at, at + VAD_WINDOW);
    engine.voiceActivityDetectorAcceptWaveform(current.vad, frame);
    remember(current, frame);
    const speaking = engine.voiceActivityDetectorIsDetected(current.vad);
    if (speaking && !current.speaking) {
      current.from = Math.max(0, current.fed - PRE_ROLL - VAD_MIN_SPEECH_S * LISTEN_RATE);
      send({ type: "listen.onset", session: current.session, from: current.from });
    }
    current.speaking = speaking;
    takeUtterances(engine, current);
  }
  current.pending = joined.slice(at);
  if (current.pull) previewAudio(current);
}

// Only copy on demand, after both detectors and the accurate pass have had first call.
function previewAudio(current: Listener) {
  const pull = current.pull;
  if (!pull || pull.from !== current.from || !current.speaking) return;
  // One second at most: whoever spoke while the preview was still loading is caught up with.
  const length = Math.min(current.fed - pull.cursor, LISTEN_RATE);
  if (length <= 0) return;
  current.pull = undefined;
  send({
    type: "listen.pcm",
    session: current.session,
    from: current.from,
    samples: recall(current, pull.cursor + length, length),
  });
}

/** Decodes what the detector has cut out so far, one after another. */
function takeUtterances(engine: Addon, current: Listener) {
  while (!engine.voiceActivityDetectorIsEmpty(current.vad)) {
    // Copied out: the detector reuses its buffer once the segment is popped.
    const front = engine.voiceActivityDetectorFront(current.vad, false);
    const lead = recall(current, front.start);
    const segment = new Float32Array(lead.length + front.samples.length);
    segment.set(lead);
    segment.set(front.samples, lead.length);
    engine.voiceActivityDetectorPop(current.vad);
    const { from } = current;
    current.decoding = current.decoding.then(() => decodeUtterance(engine, current, segment, from));
  }
}

/** Takes nothing in any more; what was said until now is still recognized, for that session. */
function listenStop(engine: Addon) {
  const current = listener;
  if (!current) return;
  if (current.pending.length > 0)
    listenAudio(engine, new Float32Array(VAD_WINDOW - current.pending.length));
  listener = undefined;
  engine.voiceActivityDetectorFlush(current.vad);
  takeUtterances(engine, current);
  void current.decoding.then(() => send({ type: "listen.over", session: current.session }));
}

function remember(current: Listener, frame: Float32Array) {
  const at = current.fed % HISTORY;
  const room = HISTORY - at;
  current.history.set(frame.subarray(0, room), at);
  if (frame.length > room) current.history.set(frame.subarray(room), 0);
  current.fed += frame.length;
}

/** Up to PRE_ROLL samples that came right before `start` (counted from the first sample fed). */
function recall(current: Listener, start: number, most = PRE_ROLL) {
  const from = Math.max(0, start - most, current.fed - HISTORY);
  const lead = new Float32Array(Math.max(0, start - from));
  for (let i = 0; i < lead.length; i++) lead[i] = current.history[(from + i) % HISTORY] ?? 0;
  return lead;
}

async function recognize(engine: Addon, modelDir: string, samples: Float32Array): Promise<Decoded> {
  const handle = await recognizerFor(engine, modelDir);
  const started = performance.now();
  const stream = engine.createOfflineStream(handle);
  engine.acceptWaveformOffline(stream, { samples, sampleRate: LISTEN_RATE });
  const result = JSON.parse(await engine.decodeOfflineStreamAsync(handle, stream)) as {
    text?: unknown;
  };
  return {
    text: clean(typeof result.text === "string" ? result.text : ""),
    decodeMs: performance.now() - started,
  };
}

/** The same sound at the level the recognizer knows, with a little silence around it. */
function levelled(samples: Float32Array, silence: number) {
  let peak = 0;
  for (const value of samples) peak = Math.max(peak, Math.abs(value));
  const gain = Math.min(12, 0.6 / (peak || 1));
  const out = new Float32Array(samples.length + silence * 2);
  for (const [i, value] of samples.entries()) out[silence + i] = value * gain;
  return out;
}

async function decodeUtterance(
  engine: Addon,
  current: Listener,
  samples: Float32Array,
  from: number,
) {
  try {
    let heard = await recognize(engine, current.modelDir, samples);
    const speechMs = (samples.length / LISTEN_RATE) * 1000;
    const suspect = implausibleShortTranscript(heard.text, speechMs);
    // Re-decode once. An implausible first pass must never be sent as a request.
    // The renderer only uses an alternate reading for a protective stop.
    let again: string | undefined;
    if (suspect || !heard.text || isFiller(heard.text)) {
      const louder = await recognize(engine, current.modelDir, levelled(samples, LISTEN_RATE / 2));
      const text = implausibleShortTranscript(louder.text, speechMs) ? "" : louder.text;
      if (heard.text) again = text;
      heard = {
        text: suspect ? "" : heard.text || text,
        decodeMs: heard.decodeMs + louder.decodeMs,
      };
    }
    send({
      type: "listen.heard",
      session: current.session,
      from,
      text: heard.text,
      ...(again ? { again } : {}),
      speechMs,
      decodeMs: heard.decodeMs,
    });
  } catch {
    send({
      type: "listen.failed",
      session: current.session,
      reason: "engine_failed",
      more: true,
    });
  }
}

/*
 * Spoken replies with MeloTTS (Chinese + English, one voice). The text is cut into clauses and
 * each clause is sent as soon as it is synthesized, so the first words play while the rest is
 * still being made; a cancel (the person started talking) stops between clauses.
 */
let tts: { modelDir: string; engine: Promise<unknown> } | undefined;
const cancelled = new Set<number>();
let speaking: Promise<void> = Promise.resolve();

function synthesizer(engine: Addon, modelDir: string) {
  if (tts?.modelDir !== modelDir) {
    tts = {
      modelDir,
      engine: engine.createOfflineTtsAsync({
        model: {
          vits: {
            model: join(modelDir, "model.onnx"),
            lexicon: join(modelDir, "lexicon.txt"),
            tokens: join(modelDir, "tokens.txt"),
          },
          numThreads: Math.max(1, Math.min(4, Math.floor(cpus().length / 2))),
          provider: "cpu",
          debug: 0,
        },
        ruleFsts: ["date.fst", "phone.fst", "number.fst", "new_heteronym.fst"]
          .map((name) => join(modelDir, name))
          .join(","),
        maxNumSentences: 1,
      }),
    };
    tts.engine.catch(() => {
      if (tts?.modelDir === modelDir) tts = undefined;
    });
  }
  return tts.engine;
}

/** Clauses of at least a few characters, cut after sentence and clause punctuation. */
export function clauses(text: string) {
  const parts = text.match(/[^。！？；，、,.!?;:：\n]+[。！？；，、,.!?;:：\n]*/g) ?? [text];
  const merged: string[] = [];
  for (const part of parts) {
    const piece = part.trim();
    if (!piece) continue;
    const last = merged.at(-1);
    // A clause of a word or two sounds clipped on its own; it rides with the next one.
    if (last !== undefined && last.replace(/[\p{P}\s]/gu, "").length < 6)
      merged[merged.length - 1] = `${last}${piece}`;
    else merged.push(piece);
  }
  return merged;
}

/** Words that join two halves of a clause: a speaker may take a breath before them. */
const BREATH_BEFORE = new Set(
  "以及 或者 并 并且 而且 但 但是 然后 and or but so then because which".split(" "),
);
/** "没有，把文件删掉" says the opposite of "没有把文件删掉": after a negation there is no breath. */
const NEGATION = /[不没别未勿莫无非甭]|\b(?:not|no|never|none|cannot|without)\b|n['’]t\b/i;
/** A first piece longer than `long` is shortened, by a beginning of `from` to `to`. */
const OPENING = { long: 16, from: 5, to: 18 };
/** A shorter beginning is over long before the next piece is made: silence would follow it. */
const SHORTEST = 4;

/** Roughly how long `text` takes to say, in Chinese characters. */
function spokenLength(text: string) {
  let sum = 0;
  for (const char of text) if (!/[\p{P}\s]/u.test(char)) sum += char < "\u2e80" ? 0.4 : 1;
  return sum;
}

/**
 * Nothing is heard until the first piece is made, and a long one takes longer to make. So it
 * gives up its beginning: up to a pause it already has, or else up to a place where a speaker
 * could take a breath. Without such a place it stays whole.
 */
export function shortOpening(piece: string): string[] {
  if (spokenLength(piece) <= OPENING.long) return [piece];
  for (const { index: pause } of piece.matchAll(/[。！？；，：]|[,.!?;:]\s/g))
    if (
      spokenLength(piece.slice(0, pause)) >= SHORTEST &&
      spokenLength(piece.slice(pause)) >= OPENING.from
    )
      return [piece.slice(0, pause + 1), ...shortOpening(piece.slice(pause + 1).trim())];
  let before = "";
  for (const word of new Intl.Segmenter("zh", { granularity: "word" }).segment(piece)) {
    const head = piece.slice(0, word.index).trimEnd();
    const size = spokenLength(head);
    // Never inside something quoted, a path or a number.
    if (size > OPENING.to || NEGATION.test(head) || /["“「『《(（/\\]/.test(head)) break;
    const breath =
      BREATH_BEFORE.has(word.segment.toLowerCase()) ||
      /^[“「『《（]/.test(word.segment) ||
      (before === "了" && !/^[\p{P}\s\d吗呢吧啊]/u.test(word.segment));
    if (breath && size >= OPENING.from && spokenLength(piece.slice(word.index)) >= OPENING.from)
      // The comma keeps the voice up, as in the middle of a sentence.
      return [`${head}${/[\u2e80-\uffef]$/.test(head) ? "，" : ","}`, piece.slice(word.index)];
    if (word.segment.trim()) before = word.segment;
  }
  return [piece];
}

async function speak(engine: Addon, id: number, modelDir: string, text: string) {
  try {
    const handle = await synthesizer(engine, modelDir);
    const [first, ...rest] = clauses(text);
    const pieces = first === undefined ? [] : [...shortOpening(first), ...rest];
    for (const [index, piece] of pieces.entries()) {
      if (cancelled.has(id)) break;
      const audio = await engine.offlineTtsGenerateAsync(handle, {
        text: piece,
        sid: 0,
        speed: 1.05,
        // Electron's memory cage refuses buffers that point into native memory: copy instead.
        enableExternalBuffer: false,
        callback: () => (cancelled.has(id) ? 0 : 1),
      });
      if (cancelled.has(id)) break;
      send({
        type: "speak.audio",
        id,
        samples: audio.samples,
        sampleRate: audio.sampleRate,
        last: index === pieces.length - 1,
      });
    }
    if (cancelled.has(id) || !pieces.length)
      send({
        type: "speak.audio",
        id,
        samples: new Float32Array(0),
        sampleRate: 16_000,
        last: true,
      });
  } catch {
    send({ type: "speak.failed", id });
  } finally {
    cancelled.delete(id);
  }
}

// The online addon loads and decodes synchronously. Only this disposable process runs it.
function previewWorker(dir: string) {
  setPriority(0, constants.priority.PRIORITY_LOW);
  const engine = loadAddon();
  if (!engine) return process.exit(1);
  const model = liveRecognizer(engine, dir, 1);
  let active: { from: number; stream: unknown; last: string } | undefined;
  process.parentPort.on("message", ({ data }) => {
    try {
      if (data === null) {
        active = undefined;
        return;
      }
      const { from, samples } = PreviewChunk.parse(data);
      if (active?.from !== from)
        active = { from, stream: engine.createOnlineStream(model), last: "" };
      const { stream } = active;
      engine.acceptWaveformOnline(stream, { samples, sampleRate: LIVE_RATE });
      let text: string | null = null;
      while (engine.isOnlineStreamReady(model, stream)) {
        engine.decodeOnlineStream(model, stream);
        const result = JSON.parse(engine.getOnlineStreamResultAsJson(model, stream));
        text = tidy(PreviewText.parse(result.text));
      }
      process.parentPort.postMessage(text === active.last ? null : text);
      if (text !== null) active.last = text;
    } catch {
      // Exit is the only error report. Never print a native result.
      process.exit(1);
    }
  });
  process.parentPort.postMessage(null);
}

const previewDir = process.argv.find((arg) => arg.startsWith("--preview="))?.slice(10);
if (previewDir) previewWorker(previewDir);
else process.parentPort.on("message", handleVoice);

async function handleVoice(event: { data: unknown }) {
  const parsed = VoiceWorkerRequestSchema.safeParse(event.data);
  if (!parsed.success) return;
  const request = parsed.data;
  const engine = loadAddon();
  if (request.type === "listen.pull") {
    if (listener?.session === request.session && listener.from === request.from) {
      listener.pull = request;
      previewAudio(listener);
    }
    return;
  }
  if (request.type === "listen.audio") {
    if (engine) listenAudio(engine, request.samples);
    return;
  }
  if (request.type === "dictate.audio" || request.type === "dictate.stop") {
    const current = dictation;
    if (!engine || !current) return;
    try {
      if (request.type === "dictate.audio") dictateAudio(engine, current, request.samples);
      else await dictateStop(engine, current);
    } catch {
      dictation = undefined;
      send({ type: "dictate.end", id: current.id, failed: true });
    }
    return;
  }
  if (request.type === "dictate.cancel") {
    dictation = undefined;
    return;
  }
  if (request.type === "listen.stop") {
    if (engine) listenStop(engine);
    return;
  }
  if (request.type === "speak.cancel") {
    cancelled.add(request.id);
    return;
  }
  if (!engine) {
    if (request.type === "dictate.warm") return;
    if (request.type === "transcribe")
      send({ type: "error", id: request.id, reason: "engine_unavailable" });
    else if (request.type === "speak") send({ type: "speak.failed", id: request.id });
    else if (request.type === "dictate.start")
      send({ type: "dictate.end", id: request.id, failed: true });
    else {
      send({ type: "listen.failed", session: request.session, reason: "engine_unavailable" });
      send({ type: "listen.over", session: request.session });
    }
    return;
  }
  if (request.type === "dictate.warm") {
    try {
      liveRecognizer(engine, request.liveDir);
    } catch {
      // Starting reports the failure, if the person does start.
      live = undefined;
    }
    return;
  }
  if (request.type === "dictate.start") {
    try {
      dictateStart(engine, request.id, request.liveDir, request.modelDir);
    } catch {
      live = undefined;
      dictation = undefined;
      send({ type: "dictate.end", id: request.id, failed: true });
    }
    return;
  }
  if (request.type === "listen.start") {
    try {
      listenStart(engine, request.session, request.modelDir, request.vadModel, request.speechDir);
    } catch {
      listener = undefined;
      send({ type: "listen.failed", session: request.session, reason: "engine_failed" });
      // No listener answers a stop that is already on its way.
      send({ type: "listen.over", session: request.session });
    }
    return;
  }
  if (request.type === "speak") {
    // One reply at a time, in order; a newer one does not talk over an older one.
    speaking = speaking.then(() => speak(engine, request.id, request.modelDir, request.text));
    return;
  }
  try {
    const started = performance.now();
    const handle = await recognizerFor(engine, request.modelDir);
    const ready = performance.now();
    const text = await decode(engine, handle, request.samples, request.sampleRate);
    send({
      type: "result",
      id: request.id,
      text,
      loadMs: ready - started,
      decodeMs: performance.now() - ready,
    });
  } catch {
    send({ type: "error", id: request.id, reason: "engine_failed" });
  }
}

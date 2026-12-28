import { z } from "zod";

/** Messages between the voice host (Electron main) and voice-worker.js (utility process). */
export const VoiceWorkerRequestSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("transcribe"),
    id: z.number().int().positive(),
    /** The verified model folder; the worker keeps one recognizer per folder. */
    modelDir: z.string().min(1).max(4096),
    sampleRate: z.number().int().min(8_000).max(48_000),
    samples: z.instanceof(Float32Array),
  }),
  // Live dictation: text while the person speaks. The streaming recognizer finds the pauses; each
  // stretch between them is decoded again by the accurate one when that is installed.
  z.strictObject({
    type: z.literal("dictate.start"),
    id: z.number().int().positive(),
    liveDir: z.string().min(1).max(4096),
    modelDir: z.string().min(1).max(4096).optional(),
  }),
  z.strictObject({
    type: z.literal("dictate.warm"),
    liveDir: z.string().min(1).max(4096),
  }),
  z.strictObject({ type: z.literal("dictate.audio"), samples: z.instanceof(Float32Array) }),
  z.strictObject({ type: z.literal("dictate.stop") }),
  z.strictObject({ type: z.literal("dictate.cancel") }),
  // Conversation mode: a live microphone stream cut into utterances by the VAD, each decoded
  // with the same recognizer dictation uses (one copy of the model in memory).
  z.strictObject({
    type: z.literal("listen.start"),
    session: z.number().int().positive(),
    modelDir: z.string().min(1).max(4096),
    vadModel: z.string().min(1).max(4096),
    /** When speech is on: its model is loaded too, so the first reply is not kept waiting. */
    speechDir: z.string().min(1).max(4096).optional(),
  }),
  z.strictObject({ type: z.literal("listen.audio"), samples: z.instanceof(Float32Array) }),
  z.strictObject({
    type: z.literal("listen.pull"),
    session: z.number().int().positive(),
    from: z.number().int().nonnegative(),
    cursor: z.number().int().nonnegative(),
  }),
  z.strictObject({ type: z.literal("listen.stop") }),
  z.strictObject({
    type: z.literal("speak"),
    id: z.number().int().positive(),
    modelDir: z.string().min(1).max(4096),
    text: z.string().min(1).max(1_000),
  }),
  z.strictObject({ type: z.literal("speak.cancel"), id: z.number().int().positive() }),
]);
export type VoiceWorkerRequest = z.infer<typeof VoiceWorkerRequestSchema>;

export const PreviewChunk = z.strictObject({
  type: z.literal("listen.pcm"),
  session: z.number().int().positive(),
  from: z.number().int().nonnegative(),
  samples: z.instanceof(Float32Array),
});
export const PreviewText = z.string().max(4096);

export const VoiceWorkerReplySchema = z.discriminatedUnion("type", [
  PreviewChunk,
  z.strictObject({
    type: z.literal("result"),
    id: z.number().int().positive(),
    text: z.string().max(100_000),
    loadMs: z.number().nonnegative(),
    decodeMs: z.number().nonnegative(),
  }),
  z.strictObject({
    type: z.literal("error"),
    id: z.number().int().positive(),
    reason: z.enum(["engine_unavailable", "engine_failed"]),
  }),
  z.strictObject({
    type: z.literal("dictate.text"),
    id: z.number().int().positive(),
    /** Counts the stretches between pauses, from 0. */
    stretch: z.number().int().nonnegative(),
    /** All of that stretch so far. */
    text: z.string().max(100_000),
    settled: z.boolean(),
  }),
  z.strictObject({ type: z.literal("dictate.slow"), id: z.number().int().positive() }),
  z.strictObject({
    type: z.literal("dictate.end"),
    id: z.number().int().positive(),
    failed: z.boolean(),
  }),
  /** `from`: how many samples had come in before the speech, so the window knows when it was said. */
  z.strictObject({
    type: z.literal("listen.onset"),
    session: z.number().int().positive(),
    from: z.number().int().nonnegative(),
  }),
  // After a stop: no more words of that session will come.
  z.strictObject({ type: z.literal("listen.over"), session: z.number().int().positive() }),
  z.strictObject({
    type: z.literal("listen.heard"),
    session: z.number().int().positive(),
    /** The `from` of its own onset. */
    from: z.number().int().nonnegative(),
    text: z.string().max(100_000),
    /** Alternate reading of noise or an implausibly long transcript, for stopping only. */
    again: z.string().max(100_000).optional(),
    speechMs: z.number().nonnegative(),
    decodeMs: z.number().nonnegative(),
  }),
  z.strictObject({
    type: z.literal("listen.failed"),
    session: z.number().int().positive(),
    reason: z.enum(["engine_unavailable", "engine_failed"]),
    /** Only one utterance failed: what was said after it is still recognized. */
    more: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal("speak.audio"),
    id: z.number().int().positive(),
    samples: z.instanceof(Float32Array),
    sampleRate: z.number().int().positive(),
    last: z.boolean(),
  }),
  z.strictObject({ type: z.literal("speak.failed"), id: z.number().int().positive() }),
]);
export type VoiceWorkerReply = z.infer<typeof VoiceWorkerReplySchema>;

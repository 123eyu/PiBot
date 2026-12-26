import { z } from "zod";

/** Voice input runs only in the desktop window: main process + utility process, no brain. */
export const VOICE_STATUS_CHANNEL = "pibot:voice:status";
export const VOICE_CHANGED_CHANNEL = "pibot:voice:changed";
export const VOICE_DOWNLOAD_CHANNEL = "pibot:voice:download";
export const VOICE_CANCEL_CHANNEL = "pibot:voice:cancel";
export const VOICE_REMOVE_CHANNEL = "pibot:voice:remove";
export const VOICE_TRANSCRIBE_CHANNEL = "pibot:voice:transcribe";
export const VOICE_MICROPHONE_CHANNEL = "pibot:voice:microphone";
export const VOICE_MICROPHONE_STATUS_CHANNEL = "pibot:voice:microphone-status";
export const VOICE_MICROPHONE_SETTINGS_CHANNEL = "pibot:voice:microphone-settings";
/** Live dictation: text appears while the person speaks. */
export const VOICE_DICTATE_START_CHANNEL = "pibot:voice:dictate-start";
/** The person is about to dictate: load the live model. */
export const VOICE_DICTATE_WARM_CHANNEL = "pibot:voice:dictate-warm";
export const VOICE_DICTATE_END_CHANNEL = "pibot:voice:dictate-end";
/** Renderer → main, fire and forget: ~50 ms of 16 kHz mono microphone audio. */
export const VOICE_DICTATE_AUDIO_CHANNEL = "pibot:voice:dictate-audio";
export const VOICE_DICTATE_EVENT_CHANNEL = "pibot:voice:dictate-event";
export const VOICE_DICTATE_CLOSE_CHANNEL = "pibot:voice:dictate-close";
/** Conversation mode: always-on listening (VAD → recognition) and spoken replies. */
export const VOICE_LISTEN_START_CHANNEL = "pibot:voice:listen-start";
export const VOICE_LISTEN_STOP_CHANNEL = "pibot:voice:listen-stop";
/** Renderer → main, fire and forget: ~50 ms of 16 kHz mono microphone audio. */
export const VOICE_LISTEN_AUDIO_CHANNEL = "pibot:voice:listen-audio";
export const VOICE_SPEAK_CHANNEL = "pibot:voice:speak";
export const VOICE_SPEAK_CANCEL_CHANNEL = "pibot:voice:speak-cancel";
/** Window → main: what conversation mode is doing (null: off), for the live island. */
export const VOICE_PRESENCE_CHANNEL = "pibot:voice:presence";
/** Whether the sound output of this computer is muted right now. */
export const VOICE_COMPUTER_MUTED_CHANNEL = "pibot:voice:computer-muted";
/** Whether the voice says every character of a text. */
export const VOICE_SAYS_ALL_CHANNEL = "pibot:voice:says-all";
/** Main → window: the live island's mute, unmute and off. */
export const VOICE_ACTION_CHANNEL = "pibot:voice:action";
/** Main → renderer: what the listener heard and the speech it synthesized. */
export const VOICE_CONVERSATION_EVENT_CHANNEL = "pibot:voice:conversation-event";

export const VoiceModelIdSchema = z.enum([
  "qwen3-asr-0.6b",
  "x-asr-zh-en",
  "silero-vad",
  "melo-tts-zh-en",
]);
export type VoiceModelId = z.infer<typeof VoiceModelIdSchema>;

/** Where a download stands; "failed" keeps the verified part so a retry resumes. */
export const VoiceModelStateSchema = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("absent") }),
  z.strictObject({
    state: z.literal("downloading"),
    received: z.number().int().nonnegative(),
    total: z.number().int().positive(),
    source: z.enum(["huggingface", "modelscope"]).optional(),
  }),
  z.strictObject({
    state: z.literal("failed"),
    reason: z.enum(["network", "checksum", "disk_full", "write", "interrupted"]),
    received: z.number().int().nonnegative(),
    total: z.number().int().positive(),
  }),
  z.strictObject({ state: z.literal("ready") }),
]);
export type VoiceModelState = z.infer<typeof VoiceModelStateSchema>;

/** What a model does: accurate recognition, live text, voice activity and speech (conversation). */
export const VoiceModelRoleSchema = z.enum(["asr", "live", "vad", "tts"]);
export type VoiceModelRole = z.infer<typeof VoiceModelRoleSchema>;

export const VoiceModelViewSchema = z.strictObject({
  id: VoiceModelIdSchema,
  role: VoiceModelRoleSchema,
  name: z.string().min(1).max(100),
  author: z.string().min(1).max(100),
  licenseUrl: z.url(),
  /** ISO language codes; the first ones lead the summary line. */
  languages: z.array(z.string().min(2).max(8)).max(64),
  bytes: z.number().int().positive(),
  highlights: z.array(z.enum(["recommended", "accurate", "fast"])).max(3),
  download: VoiceModelStateSchema,
});
export type VoiceModelView = z.infer<typeof VoiceModelViewSchema>;

export const VoiceStatusSchema = z.strictObject({
  /** "unavailable": this build has no speech engine for the platform (dev without it, 32-bit). */
  engine: z.enum(["ready", "unavailable"]),
  models: z.array(VoiceModelViewSchema).max(16),
});
export type VoiceStatus = z.infer<typeof VoiceStatusSchema>;

/** About five minutes of 16 kHz mono audio; longer recordings stop on their own. */
export const VOICE_MAX_SECONDS = 300;
export const VOICE_SAMPLE_RATE = 16_000;

export const VoiceTranscribeRequestSchema = z.strictObject({
  model: VoiceModelIdSchema,
  sampleRate: z.number().int().min(8_000).max(48_000),
  samples: z
    .instanceof(Float32Array)
    .refine((samples) => samples.length > 0 && samples.length <= VOICE_MAX_SECONDS * 48_000),
});
export type VoiceTranscribeRequest = z.infer<typeof VoiceTranscribeRequestSchema>;

export const VoiceTranscribeResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), text: z.string().max(100_000) }),
  z.strictObject({
    ok: z.literal(false),
    reason: z.enum(["no_model", "engine_unavailable", "engine_failed", "busy", "timeout"]),
  }),
]);
export type VoiceTranscribeResult = z.infer<typeof VoiceTranscribeResultSchema>;

export const VoiceMicrophoneSchema = z.enum(["granted", "denied", "unsupported"]);
export type VoiceMicrophone = z.infer<typeof VoiceMicrophoneSchema>;

/** The system's own answer, read without asking; "unsupported" where the OS keeps none (Linux). */
export const VoiceMicrophoneStatusSchema = z.enum([
  "granted",
  "denied",
  "not_determined",
  "unsupported",
]);
export type VoiceMicrophoneStatus = z.infer<typeof VoiceMicrophoneStatusSchema>;

/** Tells one start of conversation mode from the next. */
export const VoiceListenSessionSchema = z.number().int().positive();

/** Why listening could not start (or stopped by itself). */
export const VoiceListenFailureSchema = z.enum([
  "no_model",
  "engine_unavailable",
  "engine_failed",
  "busy",
]);
export type VoiceListenFailure = z.infer<typeof VoiceListenFailureSchema>;

export const VoiceListenStartResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), reason: VoiceListenFailureSchema }),
]);
export type VoiceListenStartResult = z.infer<typeof VoiceListenStartResultSchema>;

/** Longest text one speak request may carry; callers send short status lines, not transcripts. */
export const VOICE_SPEAK_MAX_CHARS = 480;

export const VoiceSpeakRequestSchema = z.strictObject({
  text: z.string().min(1).max(VOICE_SPEAK_MAX_CHARS),
});

export const VoiceSpeakResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), id: z.number().int().positive() }),
  z.strictObject({ ok: z.literal(false), reason: VoiceListenFailureSchema }),
]);
export type VoiceSpeakResult = z.infer<typeof VoiceSpeakResultSchema>;

/**
 * What conversation mode reports to the window. `onset` arrives within a few hundred
 * milliseconds of the person starting to speak (before any text), so the window can pause the
 * Bot and quiet its own voice at once; `heard` follows when the utterance ended and was decoded
 * (empty text: noise or a cough). `audio` is a piece of a spoken reply, `last` ends it.
 * `session` is the number the window gave when it started listening. Words can still come after it
 * was stopped, for that session alone; `over` says that these were all.
 */
export const VoiceConversationEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("preview"),
    session: VoiceListenSessionSchema,
    from: z.number().int().nonnegative(),
    text: z.string().max(4096),
  }),
  /** `from`: how many samples the window had sent before the speech began. */
  z.strictObject({
    type: z.literal("onset"),
    session: VoiceListenSessionSchema,
    from: z.number().int().nonnegative(),
  }),
  z.strictObject({ type: z.literal("over"), session: VoiceListenSessionSchema }),
  z.strictObject({
    type: z.literal("heard"),
    session: VoiceListenSessionSchema,
    /** The `from` of its own onset. */
    from: z.number().int().nonnegative(),
    text: z.string().max(100_000),
    /** What a second, louder try made of a mere "um"; it may have been a quiet "stop". */
    again: z.string().max(100_000).optional(),
    speechMs: z.number().nonnegative(),
    decodeMs: z.number().nonnegative(),
  }),
  z.strictObject({
    type: z.literal("stopped"),
    session: VoiceListenSessionSchema,
    reason: VoiceListenFailureSchema.optional(),
    /** Words said before it stopped are still on their way; `over` ends them. */
    more: z.literal(true).optional(),
  }),
  z.strictObject({
    type: z.literal("audio"),
    id: z.number().int().positive(),
    samples: z.instanceof(Float32Array),
    sampleRate: z.number().int().min(8_000).max(96_000),
    last: z.boolean(),
  }),
  z.strictObject({ type: z.literal("speak_failed"), id: z.number().int().positive() }),
]);
export type VoiceConversationEvent = z.infer<typeof VoiceConversationEventSchema>;

export const VoiceDictateStartResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), id: z.number().int().positive() }),
  z.strictObject({ ok: z.literal(false), reason: VoiceListenFailureSchema }),
]);
export type VoiceDictateStartResult = z.infer<typeof VoiceDictateStartResultSchema>;

/**
 * Live dictation. Speech is cut into stretches at pauses. A stretch's text grows while it is
 * spoken (`settled: false`, always the whole stretch so far) and is replaced once, by its final
 * text. `slow`: this computer cannot keep up with the second pass, live text stays as it is.
 */
export const VoiceDictationEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("text"),
    id: z.number().int().positive(),
    stretch: z.number().int().nonnegative(),
    text: z.string().max(100_000),
    settled: z.boolean(),
  }),
  z.strictObject({ type: z.literal("slow"), id: z.number().int().positive() }),
  z.strictObject({
    type: z.literal("end"),
    id: z.number().int().positive(),
    failed: z.boolean(),
  }),
]);
export type VoiceDictationEvent = z.infer<typeof VoiceDictationEventSchema>;

// Messages between the main process (native-input-guard-host.ts) and the utility process that
// loads the optional native input guard (native-input-guard-worker.ts). Both ends validate.
import { NativeBatchReportSchema, NativeInputActionSchema } from "@pibot/computer";
import { LevelsReplySchema, LevelsRequestSchema } from "@pibot/protocol-base";
import { z } from "zod";

const Id = z.number().int().positive();
const Rect = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().nonnegative(),
  height: z.number().finite().nonnegative(),
});
const ScanWindowSchema = z.strictObject({
  title: z.string().max(1024).optional(),
  bounds: Rect.optional(),
  /** The window server's window id: the module then finds the window on any Space. */
  id: z.number().int().positive().max(0xffff_ffff).optional(),
});
/** The same scan the JXA helper returns (drivers/mac.ts validates it again). */
export const NativeSecureScanSchema = z.strictObject({
  frames: z.array(Rect).max(1500),
  complete: z.boolean(),
  timing: z.strictObject({
    windowMs: z.number().finite().nonnegative(),
    attributesMs: z.number().finite().nonnegative(),
    queueMs: z.number().finite().nonnegative(),
  }),
});

/** One `capture` answer: the JPEG plus what it shows (drivers/mac.ts decides whether to use it). */
export const NativeCaptureImageSchema = z.strictObject({
  bytes: z
    .instanceof(Uint8Array)
    .refine((b) => b.byteLength > 0 && b.byteLength <= 5 * 1024 * 1024),
  mimeType: z.literal("image/jpeg"),
  width: z.number().int().positive().max(4096),
  height: z.number().int().positive().max(4096),
  /** The area shown, global logical points (the request's region clipped to the display). */
  region: Rect,
  /** Share of that area where the app showed something; low when it is not on this Space. */
  coverage: z.number().min(0).max(1),
  /** Every shown pixel had one colour (a blank surface). */
  uniform: z.boolean(),
  /** From the request to the image: waiting for a fresh frame plus encoding. */
  ms: z.number().nonnegative().finite(),
});

const WindowBatch = {
  id: Id,
  pid: z.number().int().positive(),
  windowId: z.number().int().positive(),
  actions: z.array(NativeInputActionSchema).min(1).max(16),
};

export const NativeInputGuardRequestSchema = z.discriminatedUnion("type", [
  /** Load the module and start listening; answered by `started`. */
  z.strictObject({ type: z.literal("start"), id: Id, modulePath: z.string().min(1).max(4096) }),
  /** Run foreground actions that may only act on `pid` (see NativeInputGuard.run); answered by `report`. */
  z.strictObject({
    type: z.literal("batch"),
    id: Id,
    pid: z.number().int().positive(),
    actions: z.array(NativeInputActionSchema).min(1).max(16),
  }),
  /**
   * macOS: run actions on window `windowId` of `pid` without bringing it forward (`background`),
   * or bring it forward for them and give the foreground back (`borrow`); answered by `report`.
   */
  z.strictObject({
    type: z.literal("background"),
    ...WindowBatch,
    /** The element its input is for; an engine that compares it refuses another one. */
    meant: z
      .strictObject({
        frame: z.strictObject({
          x: z.number(),
          y: z.number(),
          width: z.number(),
          height: z.number(),
        }),
        text: z.string().max(4096).optional(),
        replace: z.boolean().optional(),
      })
      .optional(),
  }),
  z.strictObject({ type: z.literal("borrow"), ...WindowBatch }),
  /**
   * Windows: type on in window `windowId`, which has to be in front, after the driver has begun the
   * text; answered by `report`. The person's input counts since the `own_input_begin` with `anew`.
   */
  z.strictObject({ type: z.literal("type_on"), ...WindowBatch }),
  /**
   * The driver now sends input for us (`begin`, answered by `own_input` once the engine knows it,
   * over by itself after `limitMs`), or has sent it (`end`, no answer).
   */
  z.strictObject({
    type: z.literal("own_input_begin"),
    id: Id,
    limitMs: z.number().int().positive().max(10_000),
    /** Forget the person's input so far: a `type_on` follows and asks what came from here on. */
    anew: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal("own_input_end") }),
  /** Time since the last real input; answered by `idle`. */
  z.strictObject({ type: z.literal("idle"), id: Id }),
  z.strictObject({
    type: z.literal("settle"),
    id: Id,
    pid: z.number().int().positive(),
    windowId: z.number().int().positive(),
  }),
  /**
   * Input Monitoring state, without starting the engine; answered by `permission`. `prompt` asks
   * the system (it also lists Pi Bot in System Settings) and is only sent for a user's click.
   */
  z.strictObject({
    type: z.literal("permission"),
    id: Id,
    modulePath: z.string().min(1).max(4096),
    prompt: z.boolean(),
  }),
  /**
   * macOS: password-field frames of one window of `pid`, from the accessibility tree; answered by
   * `scan`. Needs only the module, not a started engine (no Input Monitoring).
   */
  z.strictObject({
    type: z.literal("scan"),
    id: Id,
    modulePath: z.string().min(1).max(4096),
    pid: z.number().int().positive(),
    window: ScanWindowSchema.optional(),
  }),
  /**
   * macOS: a model-ready JPEG of `region` (global logical points) from the module's live capture
   * of `pid`'s windows, newer than this request; answered by `image`. Needs only the module and
   * Screen Recording. The capture starts on the first request, follows the requested app and
   * display, and stops after a quiet minute or with the worker.
   */
  z.strictObject({
    type: z.literal("capture"),
    /** Host wall clock, including the time spent starting this process and waiting in its queue. */
    deadlineMs: z.number().int().positive(),
    id: Id,
    modulePath: z.string().min(1).max(4096),
    pid: z.number().int().positive(),
    /** The window shown; the app's other windows are cut out so they cannot cover it. */
    windowId: z.number().int().positive(),
    region: Rect,
    maxEdge: z.number().int().min(64).max(4096),
    maxBytes: z
      .number()
      .int()
      .min(16 * 1024)
      .max(5 * 1024 * 1024),
  }),
  /** Volume (LevelsRequestSchema); answered by `levels`. Needs only the module. */
  z.strictObject({
    type: z.literal("levels"),
    id: Id,
    modulePath: z.string().min(1).max(4096),
    request: LevelsRequestSchema,
  }),
  /** The user turned live capture off: end a running session; no answer. */
  z.strictObject({ type: z.literal("capture_stop") }),
  /** Stop a running batch now (the caller aborted); no answer, the batch reports `tripped`. */
  z.strictObject({ type: z.literal("stop") }),
  /** Stop listening and exit; answered by `shutdown_ack`. */
  z.strictObject({ type: z.literal("shutdown") }),
]);
export type NativeInputGuardRequest = z.infer<typeof NativeInputGuardRequestSchema>;

/** Why the guard is not usable; the host then keeps the driver's own path. */
export const NativeInputGuardNotReadySchema = z.enum([
  "load_failed",
  "post_events",
  "input_monitoring",
  "start_failed",
]);

export const NativeInputGuardReplySchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("started"),
    id: Id,
    ready: z.boolean(),
    reason: NativeInputGuardNotReadySchema.optional(),
    /** Whether the loaded module can run background and borrowed batches (macOS builds). */
    background: z.boolean().optional(),
    borrow: z.boolean().optional(),
    /** Whether it can be told about input the driver sends for us. */
    ownInput: z.boolean().optional(),
    /** Whether it can type on where the driver has begun a text (Windows). */
    typeOn: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal("own_input"), id: Id }),
  z.strictObject({ type: z.literal("report"), id: Id, report: NativeBatchReportSchema }),
  z.strictObject({ type: z.literal("scan"), id: Id, scan: NativeSecureScanSchema }),
  z.strictObject({ type: z.literal("settled"), id: Id, stable: z.boolean() }),
  z.strictObject({ type: z.literal("image"), id: Id, image: NativeCaptureImageSchema }),
  z.strictObject({
    type: z.literal("idle"),
    id: Id,
    humanIdleMs: z.number().nonnegative().finite().nullable(),
    listening: z.boolean(),
  }),
  /** `inputMonitoring` is null when the module could not be loaded. */
  z.strictObject({
    type: z.literal("permission"),
    id: Id,
    inputMonitoring: z.boolean().nullable(),
    /** The module can answer `capture`. */
    capture: z.boolean().optional(),
  }),
  z.strictObject({ type: z.literal("levels"), id: Id, reply: LevelsReplySchema }),
  /** A request the engine refused (not started, already running a batch, bad input). */
  z.strictObject({ type: z.literal("error"), id: Id, detail: z.string().max(200) }),
  /** `refused`: the engine did not take the stop, as while a batch still runs. */
  z.strictObject({ type: z.literal("shutdown_ack"), refused: z.boolean().optional() }),
]);
export type NativeInputGuardReply = z.infer<typeof NativeInputGuardReplySchema>;

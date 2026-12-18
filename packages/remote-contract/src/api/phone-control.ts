import { z } from "zod";
import { PhoneShortcutWireParamsSchema, PhoneShortcutWireResultSchema } from "./phone-shortcuts.ts";

// Operating a phone: one set of tools (phone_screen / phone_act / phone_run) over interchangeable
// drivers. The paired Pi Bot phone app and a locally running Pinky each implement
// `PhoneControlDriver`; the brain's common layer above them does risk recognition, the finance and
// password-app block, re-reading after approval and the audit, so both drivers behave alike.

export const PHONE_CONTROL_DRIVER_IDS = ["paired_app", "pinky"] as const;
export const PhoneControlDriverIdSchema = z.enum(PHONE_CONTROL_DRIVER_IDS);
export const PhonePlatformSchema = z.enum(["android", "ios"]);
/** `<driver>:<driver's own id>`, e.g. `pinky:Pixel 9` or `paired_app:<device uuid>`. */
export const ControlledPhoneIdSchema = z
  .string()
  .min(3)
  .max(240)
  .regex(/^(?:paired_app|pinky):[^\p{Cc}]{1,200}$/u);

export const ControlledPhoneSchema = z.strictObject({
  id: ControlledPhoneIdSchema,
  name: z.string().min(1).max(200),
  platform: PhonePlatformSchema.optional(),
  driver: PhoneControlDriverIdSchema,
  online: z.boolean(),
  /** A short reason the phone cannot be operated right now (needs a step on the phone, …). */
  note: z.string().max(300).optional(),
  /** The same reason as a fixed code, so settings can show it in the person's language. */
  noteCode: z
    .enum(["offline", "build_unsupported", "switch_off", "accessibility_off", "ios_unsupported"])
    .optional(),
});

export const PhoneElementSchema = z.strictObject({
  /** The element's number on this read; the model targets it with `target`. */
  id: z.number().int().nonnegative().safe(),
  role: z.string().min(1).max(40),
  text: z.string().max(500),
  /** Centre of the element in screen pixels, when the read could place it. */
  at: z.strictObject({ x: z.number().int(), y: z.number().int() }).optional(),
  /** Driver states, lower-case words: focused, checked, disabled, password, scrollable, … */
  states: z.array(z.string().min(1).max(40)).max(16),
});

export const PhoneScreenshotSchema = z.strictObject({
  mimeType: z.enum(["image/jpeg", "image/png"]),
  /** Base64, already downscaled by the driver for the model and the approval card. */
  data: z
    .string()
    .min(1)
    .max(2_800_000)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});

export const PhoneScreenSchema = z.strictObject({
  phone: ControlledPhoneIdSchema,
  /** The app in front; `id` is the package name or bundle id when the driver knows it. */
  app: z.strictObject({ id: z.string().max(200).optional(), name: z.string().max(200).optional() }),
  locked: z.boolean().optional(),
  /** A banking, wallet or password app is in front: its content was withheld. */
  blocked: z.literal(true).optional(),
  size: z
    .strictObject({ width: z.number().int().positive(), height: z.number().int().positive() })
    .optional(),
  elements: z.array(PhoneElementSchema).max(600),
  /** Screen text with no element: toasts, dialogs, notifications, text read from pixels. */
  texts: z.array(z.string().max(500)).max(200),
  screenshot: PhoneScreenshotSchema.optional(),
});

export const PHONE_ACTIONS = [
  "tap",
  "type",
  "swipe",
  "key",
  "open_app",
  "back",
  "home",
  "wait",
] as const;
export const PhoneActionNameSchema = z.enum(PHONE_ACTIONS);
export const PhoneKeySchema = z.enum(["enter", "delete", "recents", "tab", "escape"]);
const targetSchema = z.union([
  z.number().int().nonnegative().safe(),
  z.string().trim().min(1).max(200),
]);

/** One step. Fields an action does not use are refused by `phoneActionProblem`. */
export const PhoneActionSchema = z.strictObject({
  action: PhoneActionNameSchema.describe(
    "Step action: tap, type, swipe, key, open_app, back, home, or wait.",
  ),
  /** The element: its number from the last read, or its visible text. */
  target: targetSchema
    .optional()
    .describe(
      'Required for tap (and optional for type/swipe): element number from phone_screen (e.g. "1") or exact visible text (e.g. "Search").',
    ),
  /** type: the text; wait: the text to wait for. */
  text: z
    .string()
    .max(4000)
    .optional()
    .describe("Required for type (text to enter) and wait (visible text to wait for)."),
  /** type: press Enter afterwards. */
  submit: z.boolean().optional().describe("For type: press Enter/Search after typing."),
  /** type: keep the field's current text. */
  append: z
    .boolean()
    .optional()
    .describe("For type: append to existing field text instead of replacing."),
  /** tap: press and hold. */
  longPress: z.boolean().optional().describe("For tap: long-press instead of normal tap."),
  direction: z
    .enum(["up", "down", "left", "right"])
    .optional()
    .describe("Required for swipe: up, down, left, or right."),
  key: PhoneKeySchema.optional().describe(
    "Required for key: enter, delete, recents, tab, or escape.",
  ),
  /** open_app: an app name, package name / bundle id, or a link. */
  app: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .optional()
    .describe('Required for open_app: app name (e.g. "微信", "淘宝闪购"), package name, or link.'),
  /** wait: how long at most (default 10 s). */
  timeoutMs: z
    .number()
    .int()
    .min(0)
    .max(30_000)
    .optional()
    .describe("For wait: maximum milliseconds to wait (default 10000)."),
  /** One sentence on why; shown to the person and in the activity record. */
  intent: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Short human-readable reason for this step."),
});

/**
 * Model-facing action schema without `anyOf` on `target`: some OpenAI-compatible gateways and
 * models (e.g. DeepSeek on OpenRouter) drop `anyOf` properties during tool-call decoding.
 * Runtime validation still uses `PhoneActionSchema` and accepts both numbers and strings.
 */
export const PhoneActionDeclaredSchema = PhoneActionSchema.extend({
  target: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      'Required for tap (and optional for type/swipe): element number from phone_screen as string (e.g. "1") or exact visible text (e.g. "Search").',
    ),
});

/** Why a step is malformed for its action, or undefined. */
export function phoneActionProblem(step: z.infer<typeof PhoneActionSchema>): string | undefined {
  const needs: Record<PhoneActionName, readonly (keyof PhoneAction)[]> = {
    tap: ["target"],
    type: ["text"],
    swipe: ["direction"],
    key: ["key"],
    open_app: ["app"],
    back: [],
    home: [],
    wait: ["text"],
  };
  const allowed: Record<PhoneActionName, readonly (keyof PhoneAction)[]> = {
    tap: ["target", "longPress"],
    type: ["target", "text", "submit", "append"],
    swipe: ["target", "direction"],
    key: ["key"],
    open_app: ["app"],
    back: [],
    home: [],
    wait: ["text", "timeoutMs"],
  };
  const missing = needs[step.action].find((field) => step[field] === undefined);
  if (missing) return `${step.action} needs ${missing}`;
  const extra = (Object.keys(step) as (keyof PhoneAction)[]).find(
    (field) => field !== "action" && field !== "intent" && !allowed[step.action].includes(field),
  );
  return extra ? `${step.action} does not take ${extra}` : undefined;
}

/**
 * What a driver reports for one step. `message` is driver text for the model (untrusted when it
 * quotes the screen); `screen` is the full screen after the step when the driver has one.
 */
export const PhoneActStatusSchema = z.enum([
  // The step ran.
  "done",
  // It may or may not have happened (the phone dropped mid-step): read the screen first.
  "uncertain",
  // The screen changed before the step, so nothing was done.
  "stale",
  // The driver's own rules refused it (Pinky's gateway, the phone's own block lists).
  "refused",
  // The person said no on the driver's own prompt (Pinky's window).
  "declined",
  // Waiting for the person on the driver's side (Pinky's approval, a locked phone, a setup step).
  "needs_person",
  // The person took over or pressed Stop.
  "stopped",
  "phone_offline",
  "not_found",
  "unsupported",
  "failed",
]);
export const PhoneActResultSchema = z.strictObject({
  status: PhoneActStatusSchema,
  message: z.string().max(20_000),
  screen: PhoneScreenSchema.optional(),
});

/** Results of a native multi-step run, one per step that was attempted, in order. */
export const PhoneRunResultSchema = z.strictObject({
  steps: z.array(PhoneActResultSchema).max(25),
  screen: PhoneScreenSchema.optional(),
});

export type PhoneControlDriverId = z.infer<typeof PhoneControlDriverIdSchema>;
export type ControlledPhone = z.infer<typeof ControlledPhoneSchema>;
export type PhoneElement = z.infer<typeof PhoneElementSchema>;
export type PhoneScreen = z.infer<typeof PhoneScreenSchema>;
export type PhoneScreenshot = z.infer<typeof PhoneScreenshotSchema>;
export type PhoneActionName = z.infer<typeof PhoneActionNameSchema>;
export type PhoneAction = z.infer<typeof PhoneActionSchema>;
export type PhoneActStatus = z.infer<typeof PhoneActStatusSchema>;
export type PhoneActResult = z.infer<typeof PhoneActResultSchema>;
export type PhoneRunResult = z.infer<typeof PhoneRunResultSchema>;

/**
 * Which piece of work a call belongs to: an opaque token, the same for every call of one Bot run.
 * A person's Stop holds for the run it interrupted; a new run (a new message) starts afresh.
 */
export interface PhoneCallOptions {
  run?: string;
}

/**
 * One way of operating phones (strategy). Phone ids are the full `ControlledPhone.id`. Drivers
 * act exactly as told: the common layer has already judged, asked and re-read; a driver's own
 * safety rules (a phone-side block list, Pinky's gateway) are an extra layer, never the only one.
 * Every method takes the caller's signal and must stop waiting when it aborts.
 */
export interface PhoneControlDriver {
  readonly id: PhoneControlDriverId;
  /** Phones this driver can reach now (online or not); never starts work on a phone. */
  list(signal: AbortSignal): Promise<ControlledPhone[]>;
  /** The whole current screen. `screenshot` asks for a picture as well, when the phone has one. */
  screen(
    phone: string,
    options: { screenshot?: boolean } & PhoneCallOptions,
    signal: AbortSignal,
  ): Promise<PhoneScreen>;
  /** One step, with `target` already resolved to an element number of the latest read. */
  act(
    phone: string,
    step: PhoneAction,
    signal: AbortSignal,
    options?: PhoneCallOptions,
  ): Promise<PhoneActResult>;
  /**
   * Several steps in one round trip. Optional: the common layer uses it only for steps that need
   * no judgement of the screen between them (swipe, back, home, wait); others go through `act`.
   */
  run?(
    phone: string,
    steps: readonly PhoneAction[],
    signal: AbortSignal,
    options?: PhoneCallOptions,
  ): Promise<PhoneRunResult>;
  /**
   * The person stopped Bots on a phone outside any call (Stop on the phone, a touch on its
   * screen): the common layer ends the runs that were operating it. Returns an unsubscribe.
   */
  onStopped?(listener: (phone: string, reason: PhoneControlStopReason) => void): () => void;
  /**
   * Tries to bring back a phone that `list` reports offline and settles within half a minute.
   * The caller lists again afterwards; a phone that stays away is not an error.
   */
  reconnect?(phone: string, signal: AbortSignal): Promise<void>;
  /** Releases processes, leases and connections the driver holds. */
  dispose?(): Promise<void>;
}

/**
 * A driver could not read or act (`status` says why; `detail` is driver text for the model, never
 * shown as Pi Bot's own words). Thrown by `list`/`screen`; `act` reports through its result.
 */
export class PhoneControlError extends Error {
  readonly status: Exclude<PhoneActStatus, "done">;
  readonly detail: string;
  constructor(status: Exclude<PhoneActStatus, "done">, detail: string) {
    super(`phone_control_${status}`);
    this.status = status;
    this.detail = detail;
    this.name = "PhoneControlError";
  }
}

/** Registry port the remote capability provides; drivers register themselves here. */
export const PHONE_CONTROL_DRIVERS_PORT = "phone-control.drivers";
export interface PhoneControlDrivers {
  register(driver: PhoneControlDriver): () => void;
}

// Settings: each phone has its own "let Bots operate this phone" switch (off by default). Pinky's
// phones appear once a Bot has used them; Pinky as a whole has one switch, since its phones are
// only known after it connects to one.
export const PinkyStatusSchema = z.enum(["not_installed", "installed", "unsupported_platform"]);
export const PhoneControlPhoneViewSchema = ControlledPhoneSchema.extend({
  allowed: z.boolean(),
  lastUsedAt: z.iso.datetime().optional(),
});
export const PhoneControlViewSchema = z.strictObject({
  phones: z.array(PhoneControlPhoneViewSchema).max(100),
  pinky: z.strictObject({ status: PinkyStatusSchema, allowed: z.boolean() }),
});
export const PhoneControlSetSchema = z.union([
  z.strictObject({ phone: ControlledPhoneIdSchema, allowed: z.boolean() }),
  z.strictObject({ pinky: z.literal(true), allowed: z.boolean() }),
]);
export type PhoneControlView = z.infer<typeof PhoneControlViewSchema>;
export type PhoneControlSet = z.infer<typeof PhoneControlSetSchema>;

export const PhoneControlStopReasonSchema = z.enum(["user_stop", "user_touch", "disabled"]);
export type PhoneControlStopReason = z.infer<typeof PhoneControlStopReasonSchema>;

/** Screen snapshot sent by a paired phone over the encrypted session (driver adds `phone`). */
export const PhoneControlScreenshotStatusSchema = z.enum([
  "granted",
  "consent_needed",
  "unavailable",
]);
export type PhoneControlScreenshotStatus = z.infer<typeof PhoneControlScreenshotStatusSchema>;

export const PhoneScreenWireSchema = PhoneScreenSchema.omit({ phone: true }).extend({
  screenshotStatus: PhoneControlScreenshotStatusSchema.optional(),
});
export const PhoneActWireResultSchema = z.strictObject({
  status: PhoneActStatusSchema,
  message: z.string().max(20_000),
  screen: PhoneScreenWireSchema.optional(),
});
export const PhoneRunWireResultSchema = z.strictObject({
  steps: z.array(PhoneActWireResultSchema).max(25),
  screen: PhoneScreenWireSchema.optional(),
});
export type PhoneScreenWire = z.infer<typeof PhoneScreenWireSchema>;
export type PhoneActWireResult = z.infer<typeof PhoneActWireResultSchema>;
export type PhoneRunWireResult = z.infer<typeof PhoneRunWireResultSchema>;

/** Desktop → paired phone RPC methods (answered by the phone app, never by a desktop handler). */
/** Opaque per-run token (see `PhoneCallOptions`); the phone keeps a Stop in force for it. */
const RunTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,64}$/)
  .optional();
export const PhoneControlDeviceMethods = {
  "phoneControl.screen": {
    params: z.strictObject({
      screenshot: z.boolean().optional(),
      botName: z.string().max(80).optional(),
      run: RunTokenSchema,
    }),
    result: PhoneScreenWireSchema,
  },
  "phoneControl.act": {
    params: z.strictObject({
      step: PhoneActionSchema,
      botName: z.string().max(80).optional(),
      run: RunTokenSchema,
    }),
    result: PhoneActWireResultSchema,
  },
  "phoneControl.run": {
    params: z.strictObject({
      steps: z.array(PhoneActionSchema).min(1).max(25),
      botName: z.string().max(80).optional(),
      run: RunTokenSchema,
    }),
    result: PhoneRunWireResultSchema,
  },
  "phoneControl.stop": {
    params: z.strictObject({
      reason: z.enum(["done", "aborted", "approval_pending", "disabled"]).optional(),
    }),
    result: z.strictObject({ ok: z.literal(true) }),
  },
  "phoneControl.shortcut": {
    params: PhoneShortcutWireParamsSchema,
    result: PhoneShortcutWireResultSchema,
  },
} as const;
export type PhoneControlDeviceMethod = keyof typeof PhoneControlDeviceMethods;

export const PhoneControlMethods = {
  "remote.phoneControl.get": {
    params: z.union([z.undefined(), z.strictObject({})]),
    result: PhoneControlViewSchema,
  },
  "remote.phoneControl.set": {
    params: PhoneControlSetSchema,
    result: PhoneControlViewSchema,
  },
  // Phone session → desktop: the person tapped Stop or touched the phone screen to take over.
  "remote.phoneControl.stopped": {
    params: z.strictObject({ reason: PhoneControlStopReasonSchema }),
    result: z.strictObject({ ok: z.literal(true) }),
  },
  // Phone session → desktop: the person is using the phone (the run waits), or let it go on.
  "remote.phoneControl.paused": {
    params: z.strictObject({ paused: z.boolean() }),
    result: z.strictObject({ ok: z.literal(true) }),
  },
  // Phone session → desktop: whether a card can stay on the computer instead of taking over the phone.
  "remote.phoneControl.presence": {
    params: z.union([z.undefined(), z.strictObject({})]),
    result: z.strictObject({ atComputer: z.boolean() }),
  },
} as const;

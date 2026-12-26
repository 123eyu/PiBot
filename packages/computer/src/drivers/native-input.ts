// The wire contract of the optional native input guard (see NativeInputGuard in core/types.ts)
// and how its batch reports become ComputerErrors. Pure data and mapping: the desktop host and its
// utility process validate with these schemas; the driver only sees the mapped errors.
import { z } from "zod";
import { ComputerError, deliveryUnknown, notDelivered } from "../core/errors.ts";
import type { KeysStep, NativeInputGuard } from "../core/types.ts";

const Coordinate = z.number().finite();
const PointSchema = z.strictObject({ x: Coordinate, y: Coordinate });

/**
 * One action of a native batch, in the engine's wire form. Scroll is in lines (positive dy scrolls
 * toward the end of the content, positive dx to the right). `key` is a W3C KeyboardEvent.key value
 * ("Enter", "ArrowLeft", "a"), `meta` is Command. Keyboard actions are checked at injection time
 * to go to a frontmost app of the batch's pid with no password field focused.
 */
export const NativeInputActionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("move"), x: Coordinate, y: Coordinate }),
  z.strictObject({
    type: z.literal("click"),
    x: Coordinate,
    y: Coordinate,
    button: z.enum(["left", "right"]),
    count: z.union([z.literal(1), z.literal(2)]),
  }),
  z.strictObject({ type: z.literal("drag"), from: PointSchema, to: PointSchema }),
  z.strictObject({
    type: z.literal("scroll"),
    x: Coordinate,
    y: Coordinate,
    dx: z.number().int().min(-50).max(50),
    dy: z.number().int().min(-50).max(50),
  }),
  z.strictObject({
    type: z.literal("key"),
    key: z.string().min(1).max(20),
    modifiers: z.strictObject({
      shift: z.boolean().optional(),
      control: z.boolean().optional(),
      alt: z.boolean().optional(),
      meta: z.boolean().optional(),
    }),
  }),
  z.strictObject({ type: z.literal("type"), text: z.string().min(1).max(10_000) }),
]);

/**
 * What borrowing the foreground cost (`runBorrowedBatch` only): `front` is the app that was in
 * front before, `restored` whether it and the pointer were given back (not when the person took
 * over, or when the target was already in front).
 */
const NativeBorrowSchema = z.object({
  front: z.number().int().nullable(),
  otherSpace: z.boolean(),
  activateMs: z.number().nonnegative(),
  stepMs: z.number().nonnegative(),
  restoreMs: z.number().nonnegative(),
  restored: z.boolean(),
  /** Windows and Linux: how the window came forward (SetForegroundWindow, _NET_ACTIVE_WINDOW...). */
  how: z.string().max(40).optional(),
  /** macOS: the sheet over the named window that took the keys, when the step named another. */
  sheet: z.number().int().positive().optional(),
});

/**
 * The engine's report for one batch (its `runBatch` JSON). A field a newer engine adds is dropped,
 * here and in `borrow`: when the report comes the input is out, and calling it failed would have
 * it sent again.
 */
export const NativeBatchReportSchema = z.object({
  borrow: NativeBorrowSchema.optional(),
  executed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  outcome: z.enum(["completed", "tripped", "failed"]),
  /** guard_lost: the engine stopped seeing physical input (a removed or disabled hook). */
  reason: z.enum(["user_input", "voice", "host_stop", "guard_lost"]).optional(),
  index: z.number().int().nonnegative().optional(),
  error: z.string().max(500).optional(),
});
export type NativeBatchReport = z.infer<typeof NativeBatchReportSchema>;

/**
 * `step` with the driver's sending marked as ours (see NativeInputGuard.duringOwnInput). The driver
 * types on when the person comes, so the step is told afterwards. Each send has a mark of its own,
 * and what the person does between two of them is in neither. So the guard is asked before the
 * first key after a text, and that key is not sent when the person did something since the text of
 * this step, or since `textSince` when the text went out before it.
 */
export function sentForUs<
  S extends Pick<KeysStep, "text" | "inject" | "personCame" | "cameSinceText">,
>(guard: NativeInputGuard | undefined, step: S, textSince?: number): S {
  if (!guard?.duringOwnInput) return step;
  const mark = guard.duringOwnInput.bind(guard);
  const { inject } = step;
  let came = false;
  let since = textSince;
  let text = step.text !== undefined;
  const noted = () => {
    came = true;
  };
  return {
    ...step,
    inject: (send) =>
      mark(async () => {
        const done = await (inject ? inject(send) : send());
        since = text ? performance.now() : undefined;
        text = false;
        return done;
      }, noted),
    personCame: () => came,
    cameSinceText: async () => {
      if (since === undefined) return false;
      const idle = await guard.humanIdleSeconds().catch(() => undefined);
      return idle !== undefined && idle * 1000 < performance.now() - since;
    },
  };
}

/** The person used mouse or keyboard while the driver was sending; see `KeysStep.personCame`. */
export const PERSON_CAME = "person_came_during_keys";

/** `detail` with how many characters of a text are in for certain; nothing where none is. */
export const partIn = (detail: string, sure: number, whole: number) =>
  sure > 0 ? `${detail}: at least ${sure} of ${whole}` : detail;

/** The engine could not prove that the element it found is the one that was read; nothing was sent. */
export const OTHER_ELEMENT = "other_element_at_point";

/** The engine has no way to type here; the driver's own typing needs no clipboard. */
export const CLIPBOARD_ASKS = "clipboard_would_ask";

/**
 * The engine's errors that surely come before anything went out. With any other text the step may
 * have happened: a busy app carries out a press or an edit it was asked for even when its answer
 * comes too late, and a long text can stop halfway. Taken for "nothing sent", a button would be
 * pressed or a text typed a second time. So every entry here must be a refusal before any input;
 * when in doubt, leave it out. macOS numbers: a wrong argument, an unsupported attribute, action
 * or call, accessibility off. Windows: a disabled element. A slider
 * is moved step by step, so its later steps never count as nothing.
 */
const NOTHING_WENT_OUT = [
  /^(?:permission denied|unsupported on this platform|protocol error): /,
  /^injection failed: window .+ (?:not found|is minimized|did not come forward|has no position)\b/,
  /^injection failed: (?:activating window |pid \d+ could not be brought forward)/,
  /^injection failed: (?:sheet \d+ on window \d+ has closed|window \d+ is in use instead of )/,
  /^injection failed: (?:connect to X|UI Automation|tree walker failed): /,
  /^injection failed: (?:unknown key: |no keycode for modifier |no spare keycode )/,
  /^injection failed: (?:the window is not responding|no application element)$/,
  /^injection failed: (?:the action was refused|the field refused the deletion|the click point is not in the window)$/,
  /^injection failed: (?:AXPress|AXShowMenu|AXConfirm|setting AXValue) failed \(-252(?:01|05|06|08|11)\)$/,
  /^injection failed: (?:Invoke|Toggle|Select|Expand|setting the (?:slider|value)) failed: .*\b0x80040200\b/,
];

/**
 * The error for a batch that did not complete, or undefined when it did. Nothing ran yet and
 * a refusal that comes before any input mean that nothing reached the app (safe to retry); a
 * partial batch, or a step that failed on the way, may already have acted. A user
 * takeover is `cancelled`: the run does not count it as a failure, and its next foreground step
 * waits until the user is idle again. `actions` is the batch the report is about: a refusal
 * means something else for a keyboard action than for a pointer action.
 */
export function nativeInputFailure(
  report: NativeBatchReport,
  actions: readonly { type: string; text?: string }[],
): ComputerError | undefined {
  if (report.outcome === "completed") return undefined;
  const fail = report.executed === 0 ? notDelivered : deliveryUnknown;
  // macOS pastes several lines one by one, with Return in between: the first ones may be out, and
  // sent, when a later one finds no field to go into.
  const failPaste = /[\r\n]/.test(actions[report.index ?? 0]?.text ?? "") ? deliveryUnknown : fail;
  // A background batch trips on the person coming to the target (its app in front, or a click
  // into the window), never on their input elsewhere: that is them taking over too.
  if (report.outcome === "tripped")
    return fail("cancelled", report.reason === "user_input" ? "user_took_over" : "input_stopped");
  // Background only: the engine refuses what accessibility cannot do (hover, double click, free
  // drag, shortcuts) before sending anything, so the caller can borrow the foreground for it.
  // Another text can also be the same one told in another way ("5" for "5.00").
  if (
    report.executed === 0 &&
    /is not the one that was meant|holds another text than when it was read/.test(
      report.error ?? "",
    )
  )
    return new ComputerError("needs_foreground", OTHER_ELEMENT);
  if (report.error?.startsWith("needs foreground"))
    return report.executed === 0
      ? new ComputerError("needs_foreground", "background_unsupported")
      : deliveryUnknown("driver_error", "native_background_partial");
  // Windows: UIPI drops input from a normal process into an administrator's window without a
  // word; the engine refuses it up front instead of reporting keys that went nowhere.
  if (report.error?.includes("elevated (administrator) process"))
    return fail("unsupported", "elevated_window");
  // Linux: AT-SPI could not say what has the keyboard focus. Refused like a password field
  // (fail closed), but the person fixes it by turning accessibility on, so it gets its own text.
  if (report.error?.includes("keyboard focus unreadable"))
    return fail("unsupported", "accessibility_unavailable");
  // macOS pastes text while an input method is on; with no text field focused the engine
  // refuses rather than send Cmd+V, which is a command there (a clipping file in Finder).
  if (report.error?.includes("focused element takes no text"))
    return failPaste("driver_error", "no_focused_text_input");
  // Windows: sent, but the app lost the front or was too busy, so it may not have had the click.
  const unsure = report.index === undefined ? undefined : actions[report.index]?.type;
  if (unsure && unsure !== "type" && unsure !== "key" && report.error?.startsWith("not confirmed"))
    return deliveryUnknown("driver_error", "pointer_step_unconfirmed");
  // The text was sent, and the field does not show it or cannot be read. Never "not delivered",
  // whatever the count says: typed again, it could stand there twice.
  if (report.error?.startsWith("not confirmed"))
    return deliveryUnknown(
      "driver_error",
      report.error.includes("does not show") ? "typed_text_missing" : "typed_text_unread",
    );
  // macOS would ask the person before the clipboard is read, so the engine did not paste.
  if (report.error?.includes("clipboard cannot be read without asking"))
    return fail("driver_error", CLIPBOARD_ASKS);
  if (report.error === "policy denied: password field")
    return fail("secure_field", "password_field_refused");
  const failed = report.index === undefined ? undefined : actions[report.index];
  if (
    report.error?.startsWith("policy denied") &&
    (failed?.type === "key" || failed?.type === "type")
  ) {
    // Checked when the key went out: a password field got the focus, or the app lost it.
    if (report.error.includes("secure input")) return fail("secure_field", "secure_input_active");
    return fail("target_moved", "target_app_not_frontmost");
  }
  // The engine re-checks the window under each point at injection time: another window took
  // the spot after the driver's own check.
  if (report.error?.startsWith("policy denied"))
    return fail("target_moved", "point_not_on_app_window");
  if (report.error === "injection failed: could not write the pasteboard")
    return failPaste("driver_error", "native_input_failed");
  return NOTHING_WENT_OUT.some((refusal) => refusal.test(report.error ?? ""))
    ? fail("driver_error", "native_input_failed")
    : deliveryUnknown("driver_error", "native_input_failed");
}

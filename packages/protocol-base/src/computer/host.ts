import { z } from "zod";
import { ImageContentSchema } from "../chat/attachments.ts";
import { AbsolutePathSchema } from "../core/boundaries.ts";
import { IdSchema } from "../core/ids.ts";
import { ComputerAppIdSchema } from "./apps.ts";

// brain → background process (host) calls for operating the computer.
// Every operating call carries the run's grant token; the host keeps only the token's hash and
// rejects calls whose grant is unknown, expired, revoked or does not cover the app.
// Driver refusals are results, not RPC errors, so the model can be told why and what to do next.

const noParams = z.union([z.undefined(), z.strictObject({})]);
const count = z.number().int().nonnegative().safe();
const coordinate = z.number().finite().min(-100_000).max(100_000);
const label = z.string().trim().min(1).max(200);
/**
 * Steps in one ui_action batch. A whole form (each field, its pop-ups, the submit button) fits,
 * so the model plans it in one turn instead of one turn per field.
 */
export const COMPUTER_BATCH_MAX = 16;

/** 32 random bytes, base64url; issued by brain, registered with the host before use. */
export const ComputerGrantTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, "invalid_grant_token");

/** Bundle id (macOS), executable name (Windows) or desktop/app name (Linux) as the OS reports it. */
// One app identity across layers (blocklist, always-list, grants, driver): the stricter rule.

export const ComputerGrantAppSchema = z.strictObject({ id: ComputerAppIdSchema, name: label });

export const HostComputerGrantSchema = z.strictObject({
  token: ComputerGrantTokenSchema,
  botId: IdSchema,
  runId: IdSchema,
  /** Marks of fields the person changed last as long as this conversation. */
  conversationId: IdSchema.optional(),
  apps: z.array(ComputerGrantAppSchema).min(1).max(50),
  expiresAt: z.iso.datetime(),
  allowCoordinates: z.boolean(),
  foregroundAsk: z.boolean(),
});

export const ComputerFailureCodeSchema = z.enum([
  "grant_invalid",
  "grant_expired",
  "app_not_granted",
  "app_blocked",
  "coordinates_not_allowed",
  "needs_foreground",
  "screen_locked",
  "secure_field",
  // The password-field scan ran out of budget, so a text target cannot be cleared.
  "secure_scan_incomplete",
  "stale_element",
  "stale_screenshot",
  "target_moved",
  "app_not_running",
  "window_not_found",
  "permission_missing",
  "unsupported",
  "timeout",
  "cancelled",
  "driver_error",
]);
/** Stable, non-sensitive window visibility reasons shared by recovery, audit and UI. */
export const ComputerWindowVisibilitySchema = z.enum([
  "window_on_other_space",
  "window_minimized",
  "window_hidden",
]);
export type ComputerWindowVisibility = z.infer<typeof ComputerWindowVisibilitySchema>;

export function windowVisibilityReason(
  detail: string | undefined,
): ComputerWindowVisibility | undefined {
  return ComputerWindowVisibilitySchema.options.find((reason) => detail?.startsWith(reason));
}

export const ComputerFailureSchema = z.strictObject({
  ok: z.literal(false),
  code: ComputerFailureCodeSchema,
  /** Short machine-oriented hint for the model (never contains screen text or secrets). */
  detail: z.string().max(500).optional(),
  /**
   * Whether the input reached the app, and whether repeating the step is safe. A timeout
   * after sending looks exactly like a refusal otherwise, and repeating it can act twice
   * (e.g. pressing Send again). Optional for older hosts: absent means the model has to check.
   */
  disposition: z
    .strictObject({
      delivered: z.enum(["no", "yes", "unknown"]),
      retry: z.enum(["safe", "after_check", "unsafe"]),
    })
    .optional(),
  /**
   * The app's own menu titles at the level where a menu path stopped matching. They are
   * the granted app's UI labels (screen text): the model gets them marked untrusted, the host
   * audit line never logs them. Menus are not in the window tree, so this is how a wrong guess
   * ("Edit" in an app whose menus are in Chinese) finds the real title.
   */
  choices: z.array(z.string().max(100)).max(40).optional(),
  /** What the app's own help text says about a greyed-out menu item; untrusted screen text. */
  why: z.string().max(300).optional(),
  /** Granted, unblocked window labels; untrusted screen text, never host audit fields. */
  windows: z
    .array(z.strictObject({ id: z.string().max(200), title: z.string().max(200) }))
    .max(20)
    .optional(),
  /** Non-secure editable tokens from this window's latest tree; suggestions, not authority. */
  focusTargets: z.array(z.string().min(1).max(512)).max(8).optional(),
  /**
   * The field a write was refused for because it holds a value the person changed: `id` names that
   * value in that field (it goes back as `replace` once the person agreed), `name` is the field's
   * label for their card (untrusted screen text, never audited).
   */
  heldField: z.strictObject({ id: z.string().max(64), name: z.string().max(100) }).optional(),
  /**
   * A buy, send or submit button that already went out for an earlier message of the person's:
   * `id` names that press (it goes back as `again` once the person agreed on a card), `name` is
   * the button's label for the card (untrusted screen text, never audited). `times` counts such
   * presses, `unsure` says that one of them may not have arrived, and `shown` is a message of
   * success that is on the page now and was not when the first of them went out (untrusted too).
   */
  sentBefore: z
    .strictObject({
      id: z.string().max(64),
      name: z.string().max(100),
      times: z.number().int().positive().optional(),
      unsure: z.literal(true).optional(),
      shown: z.string().max(100).optional(),
    })
    .optional(),
  /** Where a slider was at its last read, when the step ended before the value asked for. */
  sliderAt: z.number().finite().optional(),
  /** What the field for a file name holds when that is not the name asked for; never audited. */
  nameNow: z.string().max(300).optional(),
  /**
   * Fields the bot filled in that do not hold it, or cannot be shown to, so the form was not sent.
   * `name` is the field's label (untrusted screen text, never audited).
   */
  unfilled: z
    .array(z.strictObject({ name: z.string().max(100), why: z.enum(["empty", "other", "unread"]) }))
    .max(8)
    .optional(),
  /** A batch is never replayed after partial completion. */
  completed: z.number().int().min(0).max(COMPUTER_BATCH_MAX).optional(),
});
/** What a step that may buy, send or submit is held against. */
const pressGuards = {
  /** The person agreed on a card to send this once more (`sentBefore.id`). */
  again: z.string().min(1).max(64).optional(),
  /** Refuse when the person changed a field of the window within this many milliseconds. */
  personSince: z.number().int().min(0).max(86_400_000).optional(),
};
const outcome = <T extends z.ZodRawShape>(shape: T) =>
  z.discriminatedUnion("ok", [
    z.strictObject({ ok: z.literal(true), ...shape }),
    ComputerFailureSchema,
  ]);

const windowLabel = { id: z.string().max(200), title: z.string().max(200) };
/**
 * Which of the app's windows took a shortcut or menu item; only when it has several. `other`: not
 * the window of the step before. `now`: the app's main window afterwards, when that is another one.
 * Titles are untrusted screen text: redact before sending to the model, never audit.
 */
const CommandWindowSchema = z.strictObject({
  ...windowLabel,
  other: z.literal(true).optional(),
  now: z.strictObject(windowLabel).optional(),
});

/**
 * A name typed in File Explorer, which can leave out the file type. "left_out": the file has the type the
 * name ends in, so that was not typed again. "hidden": the file may have another one, unseen.
 */
const FileTypeSchema = z.enum(["left_out", "hidden"]);

/** An installed app for the user-editable blocklist; id compares case-insensitively. */
export const ComputerInstalledAppSchema = z.strictObject({
  id: ComputerAppIdSchema,
  name: label,
  iconPath: AbsolutePathSchema.optional(),
  /** Suggests a default tick in the blocklist. */
  category: z.enum(["chat", "mail"]).optional(),
});

export const HostComputerAppSchema = z.strictObject({
  id: ComputerAppIdSchema,
  name: label,
  pid: count,
  active: z.boolean(),
  /** Never operable or capturable, regardless of any grant. */
  blocked: z.boolean(),
});

export const ComputerRectSchema = z.strictObject({
  x: coordinate,
  y: coordinate,
  width: z.number().finite().nonnegative().max(100_000),
  height: z.number().finite().nonnegative().max(100_000),
});

export const ComputerElementSchema = z.strictObject({
  /** Opaque element token, valid until the window's next tree read. */
  id: z.string().min(1).max(512),
  role: z.string().max(100),
  name: z.string().max(500).optional(),
  /** Omitted for secure fields: their type is reported, their value never is. */
  value: z.string().max(500).optional(),
  /** The field may hold text: what it holds could not be read. */
  valueUnread: z.literal(true).optional(),
  secure: z.boolean().optional(),
  /** The person changed the value; it is theirs, and a write into it is refused. */
  changedByPerson: z.literal(true).optional(),
  /** Changed to something the bot did not ask for, right after it asked: refused the same way. */
  changeUnexplained: z.literal(true).optional(),
  enabled: z.boolean().optional(),
  selected: z.boolean().optional(),
  actions: z.array(z.string().max(100)).max(30),
  /** Global logical points. */
  bounds: ComputerRectSchema.optional(),
  depth: count,
  parent: z.string().min(1).max(512).optional(),
});

export const ComputerTargetSchema = z.strictObject({
  token: ComputerGrantTokenSchema,
  app: ComputerAppIdSchema,
  /** Window id from a previous result, or a title fragment; default = the app's main window. */
  window: z.string().trim().min(1).max(200).optional(),
  /**
   * When the caller stops waiting (epoch ms); a call not started by then is dropped. Only sent
   * where both sides share one clock, so never to a runner.
   */
  until: z.number().int().positive().optional(),
});

/** Rows one select may name. */
export const COMPUTER_ROWS_MAX = 50;
export const ComputerUiActionSchema = z.enum([
  "press",
  "setValue",
  "focus",
  "select",
  "scrollTo",
  "showMenu",
]);
/**
 * One step of a ui_action batch: an element action, or keys aimed at an element (typing into a
 * field, or a key such as an arrow or Enter pressed on it). A keys step always names its element,
 * so the password check and the field guard see exactly where the text goes, as a keys call with
 * an elementId does.
 */
export const ComputerBatchStepSchema = z.union([
  z.strictObject({
    elementId: z.string().min(1).max(512),
    action: ComputerUiActionSchema,
    value: z.string().max(10_000).optional(),
  }),
  z
    .strictObject({
      elementId: z.string().min(1).max(512),
      action: z.literal("keys"),
      text: z.string().min(1).max(10_000).optional(),
      combo: z.array(z.string().min(1).max(20)).min(1).max(5).optional(),
      repeat: z.number().int().min(1).max(50).optional(),
    })
    .refine((step) => step.text !== undefined || step.combo !== undefined, {
      message: "keys_text_or_combo_required",
    })
    .refine((step) => step.repeat === undefined || step.combo !== undefined, {
      message: "keys_repeat_needs_combo",
    }),
]);
export type ComputerBatchStep = z.infer<typeof ComputerBatchStepSchema>;
/**
 * An app menu item by its titles as the app shows them, top-level menu first, e.g.
 * ["Edit", "Delete"] or ["编辑", "删除"]. At least two: a top-level title alone is a menu, not an
 * item, and pressing it would only open the menu.
 */
export const ComputerMenuPathSchema = z.array(z.string().trim().min(1).max(100)).min(2).max(8);
export const ComputerPointerKindSchema = z.enum([
  "click",
  "doubleClick",
  "rightClick",
  "drag",
  "move",
  "scroll",
]);
/** auto = background when the platform can, else needs_foreground; foreground = caller holds the lock. */
export const ComputerDeliverySchema = z.enum(["auto", "foreground"]);
const point = z.strictObject({ x: coordinate, y: coordinate });

export const ComputerPermissionStateSchema = z.enum([
  "granted",
  "denied",
  "not_determined",
  "ask_per_app",
  "not_needed",
  "unknown",
]);
export const ComputerStatusSchema = z.strictObject({
  platform: z.enum(["darwin", "win32", "linux"]),
  available: z.boolean(),
  /** Why the driver cannot run here (e.g. non-interactive Windows session); absent when available. */
  unavailableReason: z.string().max(200).optional(),
  permissions: z.strictObject({
    accessibility: ComputerPermissionStateSchema,
    screenRecording: ComputerPermissionStateSchema,
    automation: ComputerPermissionStateSchema,
    /**
     * macOS Input Monitoring for the optional native input guard: optional, never required for
     * Computer Use (without it the HID idle poll stays in charge). "not_needed" when the guard
     * module is absent or off macOS.
     */
    /** A runner from before this field sends none, and needs none. */
    inputMonitoring: ComputerPermissionStateSchema.default("not_needed"),
  }),
  /**
   * Which input path drives takeover detection and injection: the bundled native engine, or the
   * built-in fallback (HID idle poll, scripted input). Absent when the build carries no engine, so
   * community builds show nothing about it.
   */
  inputPath: z.enum(["engine", "fallback"]).optional(),
  /** The bundled engine can serve window screenshots from a live capture (macOS); else absent. */
  liveCaptureSupported: z.boolean().optional(),
  features: z.strictObject({
    backgroundClick: z.boolean(),
    backgroundDrag: z.boolean(),
    backgroundKeys: z.boolean(),
    displayScreenshot: z.boolean(),
  }),
});

export const ComputerOpenTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("app"), name: label }),
  z.strictObject({
    kind: z.literal("file"),
    path: AbsolutePathSchema,
    app: label.optional(),
  }),
]);

export const ComputerScreenshotSchema = z.strictObject({
  ok: z.literal(true),
  /** Pass back with pointer calls: coordinates are in this image's pixels. */
  screenshotId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  image: ImageContentSchema,
  width: count.positive(),
  height: count.positive(),
  scope: z.enum(["window", "display"]),
  /** Windows of blocked apps painted over (display screenshots only). */
  masked: count,
  /** A window over the whole display hid granted windows, so they are painted over too. */
  covered: z.literal(true).optional(),
});

export const ComputerResetPermissionErrorSchema = z.enum([
  "unsupported_platform",
  "bundle_id_unavailable",
  "dev_bundle_unsupported",
  "tccutil_failed",
  "timed_out",
]);

export const ComputerResetPermissionsResultSchema = z.strictObject({
  ok: z.boolean(),
  reset: z.array(z.enum(["accessibility", "screen"])).max(2),
  settingsOpened: z.boolean(),
  needsRestart: z.boolean(),
  errorCode: ComputerResetPermissionErrorSchema.optional(),
});

export const HostComputerMethods = {
  "host.computer.status": { params: noParams, result: ComputerStatusSchema },
  "host.computer.openSystemSettings": {
    params: z.strictObject({
      pane: z.enum(["accessibility", "screenRecording", "automation", "inputMonitoring"]),
    }),
    result: z.null(),
  },
  // macOS only: clears Pi Bot's own TCC Accessibility & Screen Recording entries and opens Settings.
  "host.computer.resetPermissions": {
    params: z.strictObject({
      pane: z.enum(["accessibility", "screenRecording"]).optional(),
    }),
    result: ComputerResetPermissionsResultSchema,
  },
  "host.computer.grants.set": { params: HostComputerGrantSchema, result: z.null() },
  "host.computer.grants.revoke": {
    params: z.union([
      z.strictObject({ token: ComputerGrantTokenSchema }),
      z.strictObject({ runId: IdSchema }),
      z.strictObject({ botId: IdSchema }),
    ]),
    result: z.strictObject({ revoked: count }),
  },
  /** Read-only OS alias lookup; this identity carries no grant or launch authority. */
  "host.computer.resolveAppName": {
    params: z.strictObject({ name: label }),
    result: z.strictObject({ id: ComputerAppIdSchema.nullable() }),
  },
  /** Installed apps (not a grant-scoped call: used by settings to build the blocklist). */
  "host.computer.installedApps": {
    params: z.strictObject({ limit: z.number().int().min(1).max(2000).optional() }),
    result: z.discriminatedUnion("supported", [
      z.strictObject({
        supported: z.literal(true),
        apps: z.array(ComputerInstalledAppSchema).max(2000),
        truncated: z.boolean(),
      }),
      z.strictObject({ supported: z.literal(false), reason: z.string().max(200) }),
    ]),
  },
  "host.computer.listApps": {
    params: z.strictObject({ token: ComputerGrantTokenSchema }),
    result: outcome({ apps: z.array(HostComputerAppSchema).max(500) }),
  },
  "host.computer.frontmostApp": {
    params: z.strictObject({ token: ComputerGrantTokenSchema }),
    result: outcome({ app: HostComputerAppSchema.nullable() }),
  },
  "host.computer.screenshot": {
    params: z.strictObject({
      token: ComputerGrantTokenSchema,
      /** Omit for a whole display (requires allowCoordinates). */
      app: ComputerAppIdSchema.optional(),
      window: z.string().trim().min(1).max(200).optional(),
      /** Display index from status order (0 = main) when no app is given. */
      display: count.max(16).optional(),
      /** Crop, in logical points relative to the window or display. */
      region: ComputerRectSchema.optional(),
      maxEdge: z.number().int().min(64).max(4096),
      maxBytes: z
        .number()
        .int()
        .min(16 * 1024)
        .max(5 * 1024 * 1024)
        .optional(),
    }),
    result: z.discriminatedUnion("ok", [ComputerScreenshotSchema, ComputerFailureSchema]),
  },
  "host.computer.bringToFront": {
    // Outlasts the action's own 45 s budget so the host's answer, not the transport, ends it.
    timeoutMs: 60_000,
    params: ComputerTargetSchema.extend({
      /** `asked`: the person wants to see the app, wherever its window is; nothing follows. */
      reason: z.union([ComputerWindowVisibilitySchema, z.enum(["foreground_step", "asked"])]),
      /**
       * The foreground step that follows is a pointer or keys step. A host that can borrow the
       * foreground for just that step (bring the window forward, act, give the person's app and
       * pointer back) answers without raising now, so the window is not left in front for the
       * whole wait between this call and the step.
       */
      borrow: z.boolean().optional(),
      /** A pointer recovery must raise the window of its original screenshot. */
      screenshotId: z
        .string()
        .regex(/^[A-Za-z0-9_-]{8,64}$/)
        .optional(),
    }),
    /** `title`: untrusted screen text, never audited; only for `asked`. */
    result: outcome({ window: label, title: z.string().max(200).optional() }),
  },
  "host.computer.uiTree": {
    params: ComputerTargetSchema.extend({
      depth: z.number().int().min(1).max(64).optional(),
      /** Case-insensitive text filter on role / name / value. */
      filter: z.string().trim().min(1).max(200).optional(),
      maxNodes: z.number().int().min(1).max(2000).optional(),
      /**
       * The view after an action: read again every `intervalMs` until two reads in a row agree,
       * at most `budgetMs` after the first. Only the answered read's element ids are issued.
       */
      settle: z
        .strictObject({
          intervalMs: z.number().int().min(20).max(500),
          budgetMs: z.number().int().min(0).max(3000),
        })
        .optional(),
      /** An element handed out before answers with the id it had then. */
      keepIds: z.literal(true).optional(),
      /** Say whether a text field is open in the selected row, also if the row looks as usual. */
      naming: z.literal(true).optional(),
      /** Say which window came up since the last step in this app. */
      newWindow: z.literal(true).optional(),
      /** `window` is an id, and no other window may answer for it once it is gone. */
      onlyWindow: z.literal(true).optional(),
    }),
    result: outcome({
      /** `document`: where the file it shows is kept, when the app says so; home is `~`. */
      window: z.strictObject({
        id: z.string().max(64),
        title: z.string().max(500),
        document: z.string().min(1).max(1024).optional(),
      }),
      /** With no window named: the app's other windows, which the call can name by id. */
      otherWindows: z
        .array(
          z.strictObject({
            id: z.string().max(64),
            title: z.string().max(200),
            minimized: z.literal(true).optional(),
            otherSpace: z.literal(true).optional(),
          }),
        )
        .max(20)
        .optional(),
      elements: z.array(ComputerElementSchema).max(2000),
      /**
       * Asked for with `newWindow`: the one other window of the app that came up since the last
       * step, no message and no panel. Absent when there are several.
       */
      newWindow: z.strictObject({ id: z.string().max(64), title: z.string().max(200) }).optional(),
      /**
       * What asks for an answer: every sheet or dialog in this window, and, with `window`, each
       * alert or dialog of the app that is a window of its own and came up since this run first
       * looked at the app.
       */
      dialogs: z
        .array(
          z.strictObject({
            window: z.string().max(64).optional(),
            /** A window of its own that the window list does not offer: only a picture of the display shows it. */
            unlisted: z.literal(true).optional(),
            title: z.string().max(200),
            text: z.string().max(400).optional(),
            buttons: z.array(z.string().max(100)).max(8),
            fields: count,
          }),
        )
        .max(5)
        .optional(),
      truncated: z.boolean(),
      /** The window shows a progress bar or a spinner. Absent says nothing: not every app reports one. */
      busy: z.literal(true).optional(),
      /** Ids of the elements whose value the person changed; it is theirs and stays. */
      personFields: z.array(z.string().min(1).max(512)).max(50).optional(),
      /** Ids of the elements that hold what the bot wrote in this conversation, unchanged since. */
      botFields: z.array(z.string().min(1).max(512)).max(200).optional(),
      /** Present when `settle` was asked: whether two reads agreed, and how long it took. */
      settled: z.strictObject({ stable: z.boolean(), reads: count, ms: count }).optional(),
      /** A text field is open in the selected row and has the keyboard; `name` is what it holds. */
      naming: z.strictObject({ name: z.string().max(2000).optional() }).optional(),
      /** Asked for with `naming`: a text field that is no password field has the keyboard. */
      typing: z.literal(true).optional(),
      truncation: z
        .strictObject({
          reason: z.enum(["node_limit", "depth_limit", "driver"]),
          depthReached: count,
          remainingNodes: count.nullable(),
        })
        .optional(),
      /**
       * Set with `truncated` when only the driver's word is missing: nothing cut the read short and,
       * when `settle` had a budget, the window came to rest. `unlisted` counts the texts (with `filter`, those that match it)
       * the window shows that are not among `elements`. Of those, `withheld` are values the
       * password rule held back; the rest are texts in view.
       */
      whole: z.strictObject({ unlisted: count, withheld: count.optional() }).optional(),
      /**
       * With `filter`, or for a read that was cut short: what the window itself says is not among
       * `elements`. Absent when it shows no sign of more, which proves nothing.
       */
      uncovered: z
        .strictObject({
          /** The control that brings more: the next page, more rows. */
          more: z.string().max(80).optional(),
          /** How much is shown, in the window's own words. */
          range: z.string().max(80).optional(),
          /** A list goes on past its visible part. */
          beyond: z.literal(true).optional(),
        })
        .optional(),
      /** The ends of its largest scrolling part that the window shows; absent when it does not say. */
      ends: z
        .strictObject({ start: z.literal(true).optional(), end: z.literal(true).optional() })
        .optional(),
      /**
       * After a wheel step in a window with more than one scrolling part: the part under the
       * pointer, how far its content moved in it, and how far it moved itself with what is around
       * it (points, down is positive). `end`: it shows its last or first content.
       */
      scrolled: z
        .strictObject({
          role: z.string().max(80),
          name: z.string().max(80).optional(),
          inside: z.number().int(),
          around: z.number().int(),
          end: z.enum(["top", "bottom"]).optional(),
        })
        .optional(),
    }),
  },
  "host.computer.uiAction": {
    params: z.discriminatedUnion("action", [
      ComputerTargetSchema.extend({
        elementId: z.string().min(1).max(512),
        action: ComputerUiActionSchema,
        value: z.string().max(10_000).optional(),
        /** select only: more rows of the same list, selected together with `elementId`. */
        also: z
          .array(z.string().min(1).max(512))
          .min(1)
          .max(COMPUTER_ROWS_MAX - 1)
          .optional(),
        /** The person agreed on a card to have this held value replaced (`heldField.id`). */
        replace: z.string().min(1).max(64).optional(),
        ...pressGuards,
      }),
      // Press an item of the app's menu bar by its path, through Accessibility. The
      // window names whose menu bar (the app's own); foreground = the user agreed.
      ComputerTargetSchema.extend({
        action: z.literal("menu"),
        path: ComputerMenuPathSchema,
        delivery: ComputerDeliverySchema.optional(),
      }),
      ComputerTargetSchema.extend({
        action: z.literal("batch"),
        actions: z.array(ComputerBatchStepSchema).min(1).max(COMPUTER_BATCH_MAX),
      }),
    ]),
    result: outcome({
      effect: z.enum(["confirmed", "unverified"]),
      /** Menu actions only: where the item was pressed. */
      delivery: z.enum(["background", "foreground"]).optional(),
      /**
       * A side effect the step caused besides the action itself. "brought_window_to_front"
       * = select was done, but the platform's selection activated the app (a UWP / XAML tab was
       * pulled in front); the model must know instead of assuming an invisible background step.
       */
      note: z.enum(["brought_window_to_front"]).optional(),
      fileType: FileTypeSchema.optional(),
      completed: z.number().int().min(0).max(COMPUTER_BATCH_MAX).optional(),
      /** The press selected the list item, no click went out, and the window shows nothing else new. */
      selectedOnly: z.literal(true).optional(),
      /** The platform suspects the step, though sent, did nothing. */
      suspectedNoop: z.boolean().optional(),
      /** A buy, send or submit button: it went out and will not go out again on this page. */
      once: z.literal(true).optional(),
      /**
       * A press that sends a form: the names of the boxes and switches in the window whose state the
       * last read before it could not tell. Untrusted screen text: redact, never audit.
       */
      boxesUnread: z.array(z.string().max(100)).min(1).max(5).optional(),
      /** Where a slider was at its last read, when that is not the value asked for. */
      sliderAt: z.number().finite().optional(),
      /**
       * Select only: what the list shows now, when that is not the option asked for. Untrusted
       * screen text: redact before sending to the model, never audit.
       */
      choiceNow: z.string().max(500).optional(),
      took: CommandWindowSchema.optional(),
    }),
  },
  "host.computer.pointer": {
    params: ComputerTargetSchema.extend({
      screenshotId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
      kind: ComputerPointerKindSchema,
      x: coordinate,
      y: coordinate,
      to: point.optional(),
      dx: z.number().int().min(-50).max(50).optional(),
      dy: z.number().int().min(-50).max(50).optional(),
      delivery: ComputerDeliverySchema,
      /**
       * The one foreground click after a background click there that seems to have reached
       * nothing. `freshRead`: the model has read the window since that click.
       */
      retry: z.strictObject({ freshRead: z.boolean() }).optional(),
      ...pressGuards,
    }),
    result: outcome({
      delivery: z.enum(["background", "foreground"]),
      suspectedNoop: z.boolean().optional(),
      /**
       * A press that sends a form: the names of the boxes and switches in the window whose state the
       * last read before it could not tell. Untrusted screen text: redact, never audit.
       */
      boxesUnread: z.array(z.string().max(100)).min(1).max(5).optional(),
      /** The click selected a list row, and the selection was read back. */
      selected: z.literal(true).optional(),
      /** A buy, send or submit button: it went out and will not go out again on this page. */
      once: z.literal(true).optional(),
    }),
  },
  "host.computer.keys": {
    params: ComputerTargetSchema.extend({
      /** Type into this element; otherwise into the app's focused element. */
      elementId: z.string().min(1).max(512).optional(),
      text: z.string().min(1).max(10_000).optional(),
      /**
       * e.g. ["cmd", "s"]; modifier names as in Cua (cmd/ctrl/alt/shift). Several keys without a
       * modifier are pressed one after another (["tab", "tab", "space"]).
       */
      combo: z.array(z.string().min(1).max(20)).min(1).max(5).optional(),
      /** Presses the combo this many times (a slider 20 steps right is one call, not 20). */
      repeat: z.number().int().min(1).max(50).optional(),
      delivery: ComputerDeliverySchema,
      ...pressGuards,
    }),
    result: outcome({
      delivery: z.enum(["background", "foreground"]),
      /** Whether every key was seen to do something; without it nobody can say. */
      effect: z.enum(["confirmed", "unverified"]).optional(),
      /** A buy, send or submit button: it went out and will not go out again on this page. */
      once: z.literal(true).optional(),
      /** Return went into a field whose form has a buy, send or submit button. */
      maySubmit: z.literal(true).optional(),
      /**
       * A press that sends a form: the names of the boxes and switches in the window whose state the
       * last read before it could not tell. Untrusted screen text: redact, never audit.
       */
      boxesUnread: z.array(z.string().max(100)).min(1).max(5).optional(),
      /** No element was named, and a sheet over the window (a save panel) took the keys. */
      toSheet: z.literal(true).optional(),
      /** Something was selected in the field before the text; it may stand beside it instead of replacing it. */
      oldTextMayStay: z.literal(true).optional(),
      /** What the field held before the text: not all of it is there any more, or nobody could tell. */
      oldText: z.enum(["changed", "unchecked"]).optional(),
      /** The field told no caret, and the text was read back standing behind what it held. */
      addedAtEnd: z.literal(true).optional(),
      fileType: FileTypeSchema.optional(),
      took: CommandWindowSchema.optional(),
      /** Untrusted screen text: redact before sending to the model, never audit. */
      focusValue: z.string().max(2000).optional(),
    }),
  },
  // The host opens a granted app (or a file in it) with a fixed argv and no shell; the
  // model only names an app ID and a path, so this is not an agent command (rule 9).
  "host.computer.open": {
    params: z.strictObject({ token: ComputerGrantTokenSchema, target: ComputerOpenTargetSchema }),
    result: outcome({ app: ComputerGrantAppSchema.optional() }),
  },
  /** Closes the list this run opened itself and left open; before a card or a pause. */
  "host.computer.closeLists": {
    params: z.strictObject({ runId: IdSchema }),
    result: z.strictObject({ closed: z.boolean() }),
  },
  "host.computer.userActivity": {
    params: z.strictObject({
      token: ComputerGrantTokenSchema,
      /** Private spoken approval. The reference stays on this host and belongs to one card. */
      windowCheck: z
        .strictObject({
          app: ComputerAppIdSchema,
          window: z.string().min(1).max(200),
          reference: z.uuid(),
          mode: z.enum(["remember", "compare"]),
        })
        .optional(),
    }),
    result: z.union([
      outcome({ idleSeconds: z.number().nonnegative(), locked: z.boolean() }),
      z.strictObject({
        ok: z.literal(true),
        comparison: z.enum(["same", "different", "unavailable"]),
      }),
    ]),
  },
} as const;

export type HostComputerGrant = z.infer<typeof HostComputerGrantSchema>;
export type ComputerFailureCode = z.infer<typeof ComputerFailureCodeSchema>;
export type ComputerFailure = z.infer<typeof ComputerFailureSchema>;
export type ComputerFailureDisposition = NonNullable<ComputerFailure["disposition"]>;
export type HostComputerApp = z.infer<typeof HostComputerAppSchema>;
export type ComputerInstalledApp = z.infer<typeof ComputerInstalledAppSchema>;
export type ComputerElement = z.infer<typeof ComputerElementSchema>;
export type ComputerRect = z.infer<typeof ComputerRectSchema>;
export type ComputerStatus = z.infer<typeof ComputerStatusSchema>;
export type ComputerResetPermissionError = z.infer<typeof ComputerResetPermissionErrorSchema>;
export type ComputerResetPermissionsResult = z.infer<typeof ComputerResetPermissionsResultSchema>;
export type ComputerOpenTarget = z.infer<typeof ComputerOpenTargetSchema>;
export type ComputerUiAction = z.infer<typeof ComputerUiActionSchema>;
export type ComputerMenuPath = z.infer<typeof ComputerMenuPathSchema>;
export type ComputerPointerKind = z.infer<typeof ComputerPointerKindSchema>;
export type ComputerDelivery = z.infer<typeof ComputerDeliverySchema>;
export type HostComputerMethod = keyof typeof HostComputerMethods;
export type HostComputerParams = {
  [K in HostComputerMethod]: z.input<(typeof HostComputerMethods)[K]["params"]>;
};
export type HostComputerResults = {
  [K in HostComputerMethod]: z.output<(typeof HostComputerMethods)[K]["result"]>;
};

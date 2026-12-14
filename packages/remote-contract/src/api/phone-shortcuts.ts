import { z } from "zod";
import {
  isBlockedPhoneApp,
  isProtectedPhoneApp,
  type PhoneBlock,
  type PhoneRisk,
} from "./phone-control-risk.ts";

// Fixed iPhone actions run through signed Apple Shortcuts via x-callback-url.
// Each shortcut performs one concrete action from a plain JSON text input; no screen reading
// or arbitrary taps ever happen through this path.

export const PHONE_SHORTCUT_ACTIONS = [
  "send_message",
  "open_app",
  "create_reminder",
  "create_calendar_event",
  "media_playback",
  "open_url",
  "set_alarm",
  "set_timer",
  "set_dnd",
] as const;

export const PhoneShortcutActionSchema = z.enum(PHONE_SHORTCUT_ACTIONS);
export type PhoneShortcutAction = z.infer<typeof PhoneShortcutActionSchema>;

export const PhoneShortcutMediaCommandSchema = z.enum([
  "play",
  "pause",
  "toggle",
  "next",
  "previous",
]);
export type PhoneShortcutMediaCommand = z.infer<typeof PhoneShortcutMediaCommandSchema>;

/** Where the signed .shortcut files live for one-tap install on iPhone. */
export const PHONE_SHORTCUT_INSTALL_BASE_URL = "https://pibot.space/shortcuts";

export interface PhoneShortcutSpec {
  action: PhoneShortcutAction;
  /** Exact name in Apple Shortcuts (and the signed file's stem). */
  shortcutName: string;
  /** Source plist filename under apps/mobile/assets/shortcuts/. */
  plistFile: string;
  /** Commitments that always require per-call confirmation (including YOLO). */
  risks: readonly PhoneRisk[];
  /** Whether the user also confirms on iPhone inside the shortcut itself. */
  confirmsOnPhone?: boolean;
}

export const PHONE_SHORTCUT_SPECS: Readonly<Record<PhoneShortcutAction, PhoneShortcutSpec>> = {
  send_message: {
    action: "send_message",
    shortcutName: "Pi Bot Send Message",
    plistFile: "pi-bot-send-message.shortcut.plist",
    risks: ["send"],
    confirmsOnPhone: true,
  },
  open_app: {
    action: "open_app",
    shortcutName: "Pi Bot Open App",
    plistFile: "pi-bot-open-app.shortcut.plist",
    risks: [],
  },
  create_reminder: {
    action: "create_reminder",
    shortcutName: "Pi Bot Add Reminder",
    plistFile: "pi-bot-add-reminder.shortcut.plist",
    risks: [],
  },
  create_calendar_event: {
    action: "create_calendar_event",
    shortcutName: "Pi Bot Add Event",
    plistFile: "pi-bot-add-event.shortcut.plist",
    risks: [],
  },
  media_playback: {
    action: "media_playback",
    shortcutName: "Pi Bot Music",
    plistFile: "pi-bot-music.shortcut.plist",
    risks: [],
  },
  open_url: {
    action: "open_url",
    shortcutName: "Pi Bot Open URL",
    plistFile: "pi-bot-open-url.shortcut.plist",
    risks: [],
  },
  set_alarm: {
    action: "set_alarm",
    shortcutName: "Pi Bot Set Alarm",
    plistFile: "pi-bot-set-alarm.shortcut.plist",
    risks: [],
  },
  set_timer: {
    action: "set_timer",
    shortcutName: "Pi Bot Set Timer",
    plistFile: "pi-bot-set-timer.shortcut.plist",
    risks: [],
  },
  set_dnd: {
    action: "set_dnd",
    shortcutName: "Pi Bot Do Not Disturb",
    plistFile: "pi-bot-set-dnd.shortcut.plist",
    risks: [],
  },
};

export function phoneShortcutInstallUrl(action: PhoneShortcutAction): string {
  const { shortcutName } = PHONE_SHORTCUT_SPECS[action];
  return `${PHONE_SHORTCUT_INSTALL_BASE_URL}/${encodeURIComponent(shortcutName)}.shortcut`;
}

export const PhoneShortcutParamsSchemas = {
  send_message: z.strictObject({
    recipient: z.string().trim().min(1).max(120),
    text: z.string().trim().min(1).max(2000),
  }),
  open_app: z.strictObject({
    app: z.string().trim().min(1).max(120),
  }),
  create_reminder: z.strictObject({
    title: z.string().trim().min(1).max(200),
    due: z.string().trim().min(1).max(64).optional(),
    notes: z.string().trim().min(1).max(1000).optional(),
    list: z.string().trim().min(1).max(100).optional(),
  }),
  create_calendar_event: z.strictObject({
    title: z.string().trim().min(1).max(200),
    start: z.string().trim().min(1).max(64),
    end: z.string().trim().min(1).max(64).optional(),
    location: z.string().trim().min(1).max(200).optional(),
    notes: z.string().trim().min(1).max(1000).optional(),
  }),
  media_playback: z.strictObject({
    command: PhoneShortcutMediaCommandSchema,
  }),
  open_url: z.strictObject({
    url: z.string().trim().min(1).max(2048),
  }),
  set_alarm: z.strictObject({
    hour: z.number().int().min(0).max(23),
    minute: z.number().int().min(0).max(59),
    label: z.string().trim().min(1).max(120).optional(),
  }),
  set_timer: z.strictObject({
    minutes: z.number().min(1).max(1440),
    label: z.string().trim().min(1).max(120).optional(),
  }),
  set_dnd: z.strictObject({
    enabled: z.boolean(),
    minutes: z.number().int().min(1).max(1440).optional(),
  }),
} as const;

export type PhoneShortcutParamsMap = {
  [K in PhoneShortcutAction]: z.infer<(typeof PhoneShortcutParamsSchemas)[K]>;
};

export type PhoneShortcutPayload = {
  [K in PhoneShortcutAction]: { action: K; params: PhoneShortcutParamsMap[K] };
}[PhoneShortcutAction];

/** Flat model-facing schema (compatible with every provider's JSON schema subset). */
export const PhoneShortcutToolSchema = z.strictObject({
  phone: z.string().min(1).max(120).optional(),
  action: PhoneShortcutActionSchema,
  recipient: z.string().trim().min(1).max(120).optional(),
  text: z.string().trim().min(1).max(2000).optional(),
  app: z.string().trim().min(1).max(120).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  due: z.string().trim().min(1).max(64).optional(),
  notes: z.string().trim().min(1).max(1000).optional(),
  list: z.string().trim().min(1).max(100).optional(),
  start: z.string().trim().min(1).max(64).optional(),
  end: z.string().trim().min(1).max(64).optional(),
  location: z.string().trim().min(1).max(200).optional(),
  command: PhoneShortcutMediaCommandSchema.optional(),
  url: z.string().trim().min(1).max(2048).optional(),
  hour: z.number().int().min(0).max(23).optional(),
  minute: z.number().int().min(0).max(59).optional(),
  label: z.string().trim().min(1).max(120).optional(),
  minutes: z.number().min(1).max(1440).optional(),
  enabled: z.boolean().optional(),
});
export type PhoneShortcutToolInput = z.infer<typeof PhoneShortcutToolSchema>;

const ALLOWED_FIELDS: Record<PhoneShortcutAction, readonly string[]> = {
  send_message: ["recipient", "text"],
  open_app: ["app"],
  create_reminder: ["title", "due", "notes", "list"],
  create_calendar_event: ["title", "start", "end", "location", "notes"],
  media_playback: ["command"],
  open_url: ["url"],
  set_alarm: ["hour", "minute", "label"],
  set_timer: ["minutes", "label"],
  set_dnd: ["enabled", "minutes"],
};

/** Only http: and https: URLs may be opened on iPhone via shortcut. */
export function isSafePhoneShortcutUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Extracts and validates the exact params for one shortcut action, and checks fixed safety
 * blocks (unsafe URL schemes, blocked banking/wallet/password apps, protected apps).
 */
export function validatePhoneShortcutCall(
  input: PhoneShortcutToolInput,
):
  | { payload: PhoneShortcutPayload; risks: PhoneRisk[] }
  | { block: PhoneBlock }
  | { problem: string } {
  const { phone: _phone, action, ...rest } = input;
  const allowed = new Set(ALLOWED_FIELDS[action]);
  const params: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (value === undefined) continue;
    if (!allowed.has(key))
      return { problem: `field "${key}" is not used by shortcut action "${action}"` };
    params[key] = value;
  }
  const parsed = PhoneShortcutParamsSchemas[action].safeParse(params);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      problem: first
        ? `${first.path.join(".") || action}: ${first.message}`
        : `invalid parameters for "${action}"`,
    };
  }
  if (action === "open_url") {
    const { url } = parsed.data as PhoneShortcutParamsMap["open_url"];
    if (!isSafePhoneShortcutUrl(url)) return { block: "unsafe_link" };
  }
  if (action === "open_app") {
    const { app } = parsed.data as PhoneShortcutParamsMap["open_app"];
    if (/^[a-z][a-z0-9+.-]*:/i.test(app)) return { block: "unsafe_link" };
    if (isProtectedPhoneApp({ id: app, name: app })) return { block: "protected_app" };
    if (isBlockedPhoneApp({ id: app, name: app })) return { block: "finance_app" };
  }
  return {
    payload: { action, params: parsed.data } as PhoneShortcutPayload,
    risks: [...PHONE_SHORTCUT_SPECS[action].risks],
  };
}

export const PhoneShortcutWireParamsSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("send_message"),
    params: PhoneShortcutParamsSchemas.send_message,
    botName: z.string().max(80).optional(),
  }),
  z.strictObject({
    action: z.literal("open_app"),
    params: PhoneShortcutParamsSchemas.open_app,
    botName: z.string().max(80).optional(),
  }),
  z.strictObject({
    action: z.literal("create_reminder"),
    params: PhoneShortcutParamsSchemas.create_reminder,
    botName: z.string().max(80).optional(),
  }),
  z.strictObject({
    action: z.literal("create_calendar_event"),
    params: PhoneShortcutParamsSchemas.create_calendar_event,
    botName: z.string().max(80).optional(),
  }),
  z.strictObject({
    action: z.literal("media_playback"),
    params: PhoneShortcutParamsSchemas.media_playback,
    botName: z.string().max(80).optional(),
  }),
  z.strictObject({
    action: z.literal("open_url"),
    params: PhoneShortcutParamsSchemas.open_url,
    botName: z.string().max(80).optional(),
  }),
  z.strictObject({
    action: z.literal("set_alarm"),
    params: PhoneShortcutParamsSchemas.set_alarm,
    botName: z.string().max(80).optional(),
  }),
  z.strictObject({
    action: z.literal("set_timer"),
    params: PhoneShortcutParamsSchemas.set_timer,
    botName: z.string().max(80).optional(),
  }),
  z.strictObject({
    action: z.literal("set_dnd"),
    params: PhoneShortcutParamsSchemas.set_dnd,
    botName: z.string().max(80).optional(),
  }),
]);
export type PhoneShortcutWireParams = z.infer<typeof PhoneShortcutWireParamsSchema>;

export const PhoneShortcutStatusSchema = z.enum([
  "done",
  "missing_shortcut",
  "cancelled",
  "needs_person",
  "failed",
  "unsupported",
]);
export type PhoneShortcutStatus = z.infer<typeof PhoneShortcutStatusSchema>;

export const PhoneShortcutWireResultSchema = z.strictObject({
  status: PhoneShortcutStatusSchema,
  action: PhoneShortcutActionSchema,
  shortcutName: z.string().min(1).max(120),
  message: z.string().max(4000),
  /** Plain text returned by the shortcut via x-success result, bounded. */
  output: z.string().max(2000).optional(),
});
export type PhoneShortcutWireResult = z.infer<typeof PhoneShortcutWireResultSchema>;

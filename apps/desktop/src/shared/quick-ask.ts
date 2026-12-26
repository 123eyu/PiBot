import { z } from "zod";

export const QUICK_ASK_CAPTURE_SCREEN_CHANNEL = "pibot:quick-ask-capture-screen";
export const QUICK_ASK_HIDE_CHANNEL = "pibot:quick-ask-hide";
export const QUICK_ASK_RESIZE_CHANNEL = "pibot:quick-ask-resize";
export const QUICK_ASK_FOCUS_CHANNEL = "pibot:quick-ask-focus";
export const QUICK_ASK_REQUEST_STATE_CHANNEL = "pibot:quick-ask-request-state";
export const QUICK_ASK_STATE_CHANNEL = "pibot:quick-ask-state";
export const QUICK_ASK_SUBMIT_CHANNEL = "pibot:quick-ask-submit";
export const QUICK_ASK_SUBMIT_RESULT_CHANNEL = "pibot:quick-ask-submit-result";
export const QUICK_ASK_SHORTCUT_STATUS_CHANNEL = "pibot:quick-ask-shortcut-status";
export const QUICK_ASK_SHORTCUT_SET_CHANNEL = "pibot:quick-ask-shortcut-set";
export const QUICK_ASK_TALK_CHANNEL = "pibot:quick-ask-talk";
export const QUICK_ASK_TALK_STATE_CHANNEL = "pibot:quick-ask-talk-state";
export const QUICK_ASK_TALK_FIRST_SET_CHANNEL = "pibot:quick-ask-talk-first-set";

export const QUICK_ASK_ACCELERATOR = "Alt+Space";
export const QUICK_ASK_MAX_SCREENSHOT_BASE64 = Math.ceil((10 * 1024 * 1024) / 3) * 4;

export const QuickAskBotSchema = z.strictObject({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(200),
  isMain: z.boolean(),
  talks: z.boolean(),
  kind: z.literal("agent").optional(),
  /** First line of the Bot's own description, shown beside its name in the list. */
  description: z.string().min(1).max(120).optional(),
  avatarShape: z.string().min(1).max(64),
  avatarColor: z.string().min(1).max(64),
  avatarEyes: z.string().min(1).max(64),
  avatarImage: z
    .string()
    .max(200_000)
    .regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/u)
    .nullable()
    .optional(),
});

export const QuickAskTalkSchema = z.strictObject({
  state: z.enum(["ready", "talking", "voice_off", "no_models", "unsupported"]),
  botId: z.string().min(1).max(128).optional(),
  /** The Bot chosen last can't be talked to any more: the person has to choose one. */
  choose: z.literal(true).optional(),
});

export const QuickAskTalkCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("start"), botId: z.string().min(1).max(128) }),
  z.strictObject({ action: z.literal("end") }),
  z.strictObject({ action: z.literal("toggle") }),
  z.strictObject({ action: z.literal("settings") }),
]);

export const QuickAskStateSchema = z.strictObject({
  bots: z.array(QuickAskBotSchema).max(200),
  theme: z.enum(["system", "light", "dark"]),
  language: z.string().min(1).max(32),
  ready: z.boolean(),
  talk: QuickAskTalkSchema.optional(),
  talkFirst: z.boolean().optional(),
});

export const QuickAskScreenshotSchema = z.strictObject({
  name: z.string().min(1).max(128),
  mimeType: z.enum(["image/png", "image/jpeg"]),
  base64: z
    .string()
    .min(4)
    .max(QUICK_ASK_MAX_SCREENSHOT_BASE64)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  dataUrl: z
    .string()
    .min(20)
    .max(QUICK_ASK_MAX_SCREENSHOT_BASE64 + 64),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

export const QuickAskCaptureResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), screenshot: QuickAskScreenshotSchema }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(["unavailable", "denied", "empty"]) }),
]);

export const QuickAskSubmitSchema = z
  .strictObject({
    requestId: z.string().min(1).max(128),
    botId: z.string().min(1).max(128),
    text: z.string().max(100_000),
    openAfterSend: z.boolean(),
    screenshot: z
      .strictObject({
        name: z.string().min(1).max(128),
        mimeType: z.enum(["image/png", "image/jpeg"]),
        base64: z
          .string()
          .min(4)
          .max(QUICK_ASK_MAX_SCREENSHOT_BASE64)
          .regex(/^[A-Za-z0-9+/]*={0,2}$/),
      })
      .optional(),
  })
  .refine((value) => Boolean(value.text.trim()) || Boolean(value.screenshot), "Empty quick ask");

export const QuickAskSubmitResultSchema = z.strictObject({
  requestId: z.string().min(1).max(128),
  ok: z.boolean(),
  error: z.enum(["unavailable", "send_failed", "timeout"]).optional(),
});

export const QuickAskShortcutStatusSchema = z.strictObject({
  enabled: z.boolean(),
  registered: z.boolean(),
  talkFirst: z.boolean(),
});

export const QuickAskResizeSchema = z.strictObject({
  height: z.number().int().min(120).max(520),
});

export type QuickAskBot = z.infer<typeof QuickAskBotSchema>;
export type QuickAskTalk = z.infer<typeof QuickAskTalkSchema>;
export type QuickAskTalkCommand = z.infer<typeof QuickAskTalkCommandSchema>;
export type QuickAskState = z.infer<typeof QuickAskStateSchema>;
export type QuickAskScreenshot = z.infer<typeof QuickAskScreenshotSchema>;
export type QuickAskCaptureResult = z.infer<typeof QuickAskCaptureResultSchema>;
export type QuickAskSubmit = z.infer<typeof QuickAskSubmitSchema>;
export type QuickAskSubmitResult = z.infer<typeof QuickAskSubmitResultSchema>;
export type QuickAskShortcutStatus = z.infer<typeof QuickAskShortcutStatusSchema>;

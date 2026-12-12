import { BrowserExtensionStatusSchema } from "@pibot/protocol-base";
import { z } from "zod";

export { BrowserExtensionStatusSchema };

const empty = z.union([z.undefined(), z.strictObject({})]);
export const BrowserExtensionMethods = {
  "browserExtension.status": { params: empty, result: BrowserExtensionStatusSchema },
  "browserExtension.setPreference": {
    params: z.strictObject({
      preference: z.enum(["user", "bot"]),
      /** "Connect here": take the extension over from another Pi Bot or the main install. */
      takeOver: z.literal(true).optional(),
    }),
    result: BrowserExtensionStatusSchema,
  },
  /**
   * The desktop's report that a run's page action fell back from the user's browser to the Bot
   * browser (the extension went away): one grey line in that run's topic.
   */
  "browserExtension.fallback": {
    params: z.strictObject({
      botId: z.uuid(),
      runId: z.uuid(),
      /**
       * Absent: the extension went away and the Bot browser took over. Otherwise the extension
       * is there but cannot do this step: it is too old, or the browser disabled it until the
       * user accepts its new permission; the model finishes the step with computer use.
       * "not_responding": the extension stopped answering and reconnecting did not help; the
       * line offers the user a one-click reconnect. "dialog_open": a dialog in the user's browser
       * (a file picker, say) holds the Bot's tabs; the line brings that window forward.
       */
      reason: z
        .enum(["update_required", "needs_approval", "not_responding", "dialog_open"])
        .optional(),
    }),
    result: z.strictObject({ ok: z.literal(true) }),
  },
  /** The line's "Reconnect" button: drop the wedged connection and wait for a fresh one. */
  "browserExtension.reconnect": {
    params: empty,
    result: z.strictObject({ connected: z.boolean() }),
  },
  /** The "dialog_open" line's button: bring the window with the Bot's tab to the front. */
  "browserExtension.reveal": {
    params: z.strictObject({ botId: z.uuid() }),
    result: z.strictObject({ shown: z.boolean() }),
  },
  /**
   * The desktop's report that the person took a Bot's tab in their own browser over from the
   * pill (`on`) or that it went back to the Bot. The hand-back is audited like the Bot
   * browser's takeover: how long and which site, never what was typed or clicked.
   */
  "browserExtension.takeover": {
    params: z.strictObject({
      botId: z.uuid(),
      on: z.boolean(),
      browser: z.enum(["chrome", "edge", "brave", "chromium", "firefox", "unknown"]),
      domain: z.string().max(253).optional(),
      durationMs: z
        .number()
        .int()
        .min(0)
        .max(7 * 24 * 3_600_000)
        .optional(),
    }),
    result: z.strictObject({ ok: z.literal(true) }),
  },
  "browserExtension.record": {
    params: z.strictObject({
      botId: z.uuid(),
      runId: z.uuid().optional(),
      browser: z.enum(["chrome", "edge", "brave", "chromium", "firefox", "unknown"]),
      action: z.string().min(1).max(32),
      domain: z.string().max(253),
    }),
    result: z.strictObject({ ok: z.literal(true) }),
  },
} as const;

export const BrowserExtensionEvents = {
  "browserExtension.changed": BrowserExtensionStatusSchema,
} as const;

import type { Params, Result } from "@pibot/protocol-base";
import { BrowserHostMethods, BrowserTypeMismatchSchema, IdSchema } from "@pibot/protocol-base";
import { z } from "zod";

const extensionMethodNames = [
  "open",
  "snapshot",
  "click",
  "type",
  "select",
  "upload",
  "scroll",
  "back",
  "tabs",
  "close",
  "screenshot",
  "wait",
  "keys",
] as const;
/**
 * Methods added in extension 0.0.4.0 that use `chrome.debugger`. They are new names rather than
 * new parameters of existing methods: an older extension parses each method's parameters
 * strictly and silently drops a method it does not know, so Pi Bot sends these (and `keys`,
 * `upload`) only after the extension's hello reported a version that has them.
 */
const trustedMethodNames = ["fill", "waitRequest", "uploadChunk"] as const;
const extensionRequestNames = [
  ...extensionMethodNames,
  ...trustedMethodNames,
  "inspect",
  "agent",
  "reveal",
  "stop",
] as const;
export type ExtensionMethodName =
  | (typeof extensionMethodNames)[number]
  | (typeof trustedMethodNames)[number]
  | "inspect"
  | "agent"
  | "reveal";
/** The first extension version with trusted input, keys, uploads and request waits. */
export const EXTENSION_TRUSTED_INPUT_VERSION = "0.0.4.0";
/**
 * The first extension version whose `fill` replaces the field (never appends), types into rich
 * editors paragraph by paragraph and says why a read-back differs when asked with `detail`.
 */
export const EXTENSION_EDITOR_INPUT_VERSION = "0.0.4.3";
/**
 * The first extension version that shows the Bot at work in its own tab (edge glow, the Bot's
 * cursor, a corner pill with Stop) between an `agent` "working" and "done".
 */
export const EXTENSION_AGENT_OVERLAY_VERSION = "0.0.4.4";
/**
 * The first extension version (0.0.4.5) that takes an upload's file contents from Pi Bot (`uploadChunk`,
 * then `upload` with `staged`). A store install has no access to file URLs by default, and
 * Chrome then refuses to hand local paths to a page through the debugger; the contents still go.
 * It also finds the hidden file input behind an "Upload" button.
 */
export const EXTENSION_UPLOAD_DATA_VERSION = "0.0.4.5";
/**
 * The first extension version (0.0.4.6) in which the person cannot operate the Bot's tab while
 * the Bot works there, can take it over from the pill and hand it back (`takeover` events), the
 * pill speaks Pi Bot's language (`agent` with `lang`), a Bot step never opens the system file
 * picker (`browser_file_chooser`) and `reveal` brings the Bot's window forward.
 */
export const EXTENSION_TAKEOVER_VERSION = "0.0.4.6";
/** One `uploadChunk`: base64 characters, a multiple of 4, well under the 1 MB native message limit. */
export const UPLOAD_CHUNK_CHARS = 524_288;
/** Upload limits for contents sent through the extension (per file, and per upload). */
export const UPLOAD_DATA_FILE_MAX = 25 * 1024 * 1024;
export const UPLOAD_DATA_TOTAL_MAX = 40 * 1024 * 1024;
/** Dotted numeric versions ("0.0.3.6" < "0.0.4.0"); anything unparsable counts as oldest. */
export function extensionVersionAtLeast(version: string | undefined, minimum: string): boolean {
  if (!version || !/^\d+(?:\.\d+){0,3}$/.test(version)) return false;
  const have = version.split(".").map(Number);
  const want = minimum.split(".").map(Number);
  for (let index = 0; index < Math.max(have.length, want.length); index++) {
    const a = have[index] ?? 0;
    const b = want[index] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}
const hostMethod = (name: (typeof extensionMethodNames)[number]) =>
  BrowserHostMethods[`host.browser.${name}` as keyof typeof BrowserHostMethods];
type HostShaped = {
  [K in Exclude<
    ExtensionMethodName,
    "open" | "wait" | "agent" | "reveal" | (typeof trustedMethodNames)[number]
  >]: (typeof BrowserHostMethods)[`host.browser.${K}`];
};
const typeMethod = BrowserHostMethods["host.browser.type"];
const uploadMethod = BrowserHostMethods["host.browser.upload"];
const waitMethod = BrowserHostMethods["host.browser.wait"];
const pageResult = BrowserHostMethods["host.browser.click"].result;
const extensionMethods = {
  ...(Object.fromEntries(
    extensionMethodNames.map((name) => [name, hostMethod(name)]),
  ) as unknown as HostShaped),
  // The extension also names the Bot's tab group, so open carries the Bot's display name.
  open: {
    params: z.strictObject({
      botId: IdSchema,
      groupId: IdSchema.optional(),
      // Every host.browser call carries the run; without it here every open was refused.
      runId: IdSchema.optional(),
      url: z.string().min(1).max(8192),
      newTab: z.boolean().optional(),
      botName: z.string().min(1).max(200).optional(),
    }),
    result: hostMethod("open").result,
  },
  // Unchanged since 0.0.3: request waits are their own method (waitRequest).
  wait: {
    params: waitMethod.params.extend({ for: z.enum(["load", "text", "ref"]) }),
    result: z.strictObject({ page: pageResult, matched: z.boolean() }),
  },
  /**
   * `type`, then the value read back; when it differs (rich editors ignore script input) the text
   * goes in again as trusted input through the debugger. `trusted` says the debugger was used.
   */
  fill: {
    // `detail`: 0.0.4.3 and later report `mismatch`; never sent to older extensions.
    params: typeMethod.params.extend({ detail: z.literal(true).optional() }),
    // `verified` is absent when the field could not be read back (it navigated away, say).
    result: pageResult.extend({
      verified: z.boolean().optional(),
      trusted: z.boolean().optional(),
      mismatch: BrowserTypeMismatchSchema.optional(),
    }),
  },
  /** `staged` (0.0.4.5 and later): the contents already sent with `uploadChunk`, in path order. */
  upload: {
    params: uploadMethod.params.extend({
      staged: z
        .strictObject({
          id: z.string().uuid(),
          files: z
            .array(
              z.strictObject({
                name: z.string().min(1).max(255),
                type: z.string().max(200),
                size: z.number().int().min(0).max(UPLOAD_DATA_FILE_MAX),
              }),
            )
            .min(1)
            .max(10),
        })
        .optional(),
    }),
    result: uploadMethod.result,
  },
  /** One piece of an upload's file contents, held by the extension until `upload` uses it. */
  uploadChunk: {
    params: z.strictObject({
      botId: IdSchema,
      groupId: IdSchema.optional(),
      runId: IdSchema.optional(),
      id: z.string().uuid(),
      file: z.number().int().min(0).max(9),
      index: z.number().int().min(0).max(200),
      data: z.string().max(UPLOAD_CHUNK_CHARS),
    }),
    result: z.null(),
  },
  /** Waits for a response whose URL contains `value`; only the match and its status come back. */
  waitRequest: {
    params: z.strictObject({
      botId: IdSchema,
      groupId: IdSchema.optional(),
      runId: IdSchema.optional(),
      tab: z.string().optional(),
      value: z.string().min(1).max(1000),
      timeoutMs: z.number().int().min(100).max(25_000).optional(),
    }),
    result: z.strictObject({
      page: pageResult,
      matched: z.boolean(),
      status: z.number().int().min(0).max(999).optional(),
    }),
  },
  /**
   * A run starts or ends working in the user's browser. The extension draws the overlay only in
   * between, so an older Pi Bot that never says "done" never leaves one behind.
   */
  agent: {
    params: z.strictObject({
      botId: IdSchema,
      groupId: IdSchema.optional(),
      botName: z.string().min(1).max(200).optional(),
      state: z.enum(["working", "done"]),
      /** Pi Bot's language for the pill (0.0.4.6 and later); otherwise the browser's. */
      lang: z.enum(["zh", "en"]).optional(),
    }),
    result: z.null(),
  },
  /**
   * Brings the window with the Bot's tab to the front, so the person can deal with what holds it
   * (a dialog such as a file picker). 0.0.4.6 and later.
   */
  reveal: {
    params: z.strictObject({ botId: IdSchema, groupId: IdSchema.optional() }),
    result: z.null(),
  },
  /**
   * What a click on (or Enter in) `ref` would do, so the host applies the site and submit
   * approvals before acting in the user's own browser: the link it follows, the form it submits.
   */
  inspect: {
    params: z.strictObject({
      botId: IdSchema,
      ref: z.string().regex(/^e[1-9][0-9]{0,6}$/),
      tab: z.string().optional(),
      /**
       * 0.0.4.0 and later: a click on a text field does not submit its form (only Enter does).
       * Never sent to older extensions, which reject unknown parameters.
       */
      action: z.enum(["click", "enter"]).optional(),
    }),
    result: z.strictObject({
      href: z.string().max(8192).nullable(),
      submits: z.boolean(),
      formAction: z.string().max(8192).nullable(),
      pageUrl: z.string().max(8192),
    }),
  },
};
export const ExtensionRequestSchema = z.strictObject({
  id: z.string().min(1).max(128),
  method: z.enum(extensionRequestNames),
  params: z.unknown(),
});
export const ExtensionResponseSchema = z
  .strictObject({
    id: z.string().min(1).max(128),
    result: z.unknown().optional(),
    error: z.strictObject({ code: z.string().max(64), message: z.string().max(1000) }).optional(),
  })
  .refine(
    (value) => (value.result === undefined) !== (value.error === undefined),
    "result or error is required",
  );
export const ExtensionEventSchema = z.strictObject({
  event: z.enum(["hello", "stop", "takeover"]),
  payload: z.unknown(),
});
/**
 * The person took the Bot's tab over from the pill (`on`), or it went back to the Bot: handed
 * back, stopped, or the run ended. `domain` is the tab's hostname when it ended (never the URL).
 */
export const ExtensionTakeoverSchema = z.strictObject({
  botId: z.string().min(1).max(128),
  on: z.boolean(),
  domain: z.string().max(253).optional(),
});
export const ExtensionHelloSchema = z.strictObject({
  version: z.string().min(1).max(32),
  browser: z.enum(["chrome", "edge", "firefox", "chromium"]),
});
export const ExtensionStopSchema = z.strictObject({
  botId: z.string().min(1),
  tab: z.string().optional(),
});
export const ExtensionMethods = extensionMethods;
export type ExtensionMethodParams = {
  [K in ExtensionMethodName]: Params<typeof ExtensionMethods, K>;
};
export type ExtensionMethodResults = {
  [K in ExtensionMethodName]: Result<typeof ExtensionMethods, K>;
};
export function parseExtensionParams<K extends ExtensionMethodName>(
  method: K,
  params: unknown,
): ExtensionMethodParams[K] {
  return ExtensionMethods[method].params.parse(params) as ExtensionMethodParams[K];
}

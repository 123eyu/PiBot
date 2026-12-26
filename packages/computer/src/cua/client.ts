import type {
  ActionResult,
  CuaDriverLike,
  ListAppsOutput,
  ListWindowsOutput,
  ToolResult,
  WindowStateOutput,
} from "@trycua/cua-driver";
import {
  bounded,
  ComputerError,
  DEFAULT_CALL_TIMEOUT_MS,
  deliveryUnknown,
  notDelivered,
  PRESS_DISABLED,
  READ_UNCHANGED,
  STILL_ARRIVING,
  scrubDriverText,
} from "../core/errors.ts";
import type { InputInjection } from "../core/types.ts";
import { serializeCuaArgs } from "./arguments.ts";
import { fromThrown, toComputerError } from "./errors.ts";

export { fromThrown, toComputerError } from "./errors.ts";

import { createCuaLifetime } from "./lifetime.ts";
import type { Cua } from "./loader.ts";

/**
 * Pi Bot only uses Cua's interface and input tools. Anything that starts or kills
 * processes, installs software, runs scripts, records, or drives a browser over CDP
 * (launch_app, kill_app, install_ffmpeg, run_script, run_steps, page, browser_*, recording,
 * parse_visual_regions, clipboard_*, set_config, set_window_frame) is never reachable.
 * `clipboardEmpty` alone asks clipboard_read, always without the text, and answers yes or no.
 */
export const CUA_TOOL_WHITELIST = new Set([
  "list_apps",
  "list_windows",
  "get_window_state",
  "get_desktop_state",
  "get_screen_size",
  "check_permissions",
  "health_report",
  "click",
  "double_click",
  "right_click",
  "drag",
  "scroll",
  "type_text",
  "press_key",
  "hotkey",
  "set_value",
  // Presses one item of the app's own menu bar by its path, through Accessibility; it
  // starts nothing and never falls back to pixels. Pi Bot refuses the Apple and Services menus.
  "invoke_menu",
  // Raises one window for a foreground step the user agreed to; starts nothing.
  "bring_to_front",
  "set_agent_cursor_enabled",
]);

/** Fixed here and no parameter: the person's clipboard is never read. */
const CLIPBOARD_WITHOUT_TEXT = '{"include_text":false}';

/** How Cua says that a menu it opened itself may have stayed open; it can come with any outcome. */
const MENU_LEFT = /The (.{1,200}?) menu this call opened may still be open: press escape/;

/** The title of that menu, "" where it is not known. A refusal also carries a field for it. */
function menuLeft(result: ToolResult, args: CuaArgs): string | undefined {
  const named = MENU_LEFT.exec(result.text ?? "")?.[1];
  if (named !== undefined) return named;
  if (!result.structuredJson?.includes('"menu_may_be_open"')) return undefined;
  try {
    const data = JSON.parse(result.structuredJson) as { menu_may_be_open?: unknown };
    if (data.menu_may_be_open !== true) return undefined;
  } catch {
    return undefined;
  }
  const top = Array.isArray(args.path) ? args.path[0] : undefined;
  return typeof top === "string" ? top : "";
}

/**
 * Whether the driver says that a text did not replace what was selected in the field (Linux, a
 * selection the app had made itself). It still confirms the text, which stands beside the old one.
 */
export function keptSelected(structured: string | undefined): boolean {
  if (!structured?.includes('"selection"')) return false;
  try {
    return (JSON.parse(structured) as { selection?: unknown } | null)?.selection === "dropped";
  } catch {
    return false;
  }
}

/**
 * Whether input may have gone out before the driver gave up, whatever its code is about: it says so
 * itself, or the call ran out of time (Linux). "foreground_timeout" alone reads as a window that
 * did not come forward; only where that was the cause does the driver say that nothing was sent.
 */
function inputMayBeOut(code: unknown, text: unknown, structured?: string): boolean {
  if (code === "foreground_timeout" && !/\bno input was sent\b/.test(String(text ?? "")))
    return true;
  if (!structured?.includes('"dispatched"')) return false;
  try {
    const data = JSON.parse(structured) as { dispatched?: unknown } | null;
    return data?.dispatched === true;
  } catch {
    return false;
  }
}

/**
 * A value the driver says it did nothing for, because it has no way to it in the background (Linux
 * on X11). Without both words of it the step may have gone out, as with any other failure.
 */
function onlyInFront(tool: string, code: unknown, structured?: string): boolean {
  if (tool !== "set_value" || code !== "set_value_unavailable" || !structured) return false;
  try {
    const said = JSON.parse(structured) as {
      effect?: unknown;
      escalation?: { recommended?: unknown };
    } | null;
    return said?.effect === "none" && said.escalation?.recommended === "foreground";
  } catch {
    return false;
  }
}

/**
 * A value the app took and dropped: the driver compared the element before and after its write and
 * found it unchanged (Firefox on Linux). Any other `delivery_failed` can have put something in.
 */
const readUnchanged = (tool: string, code: unknown, text: string) =>
  tool === "set_value" &&
  code === "delivery_failed" &&
  /^Set value of element \[\d+\] to '[\s\S]*' \(path=ax\); but the element reads back '/.test(text);

/** The same for a typed call (`click`), which throws the driver's error with only its code and text. */
function thrownMayBeOut(error: unknown): boolean {
  const inner = (error as { inner?: { errorCode?: unknown; message?: unknown } } | null)?.inner;
  return inputMayBeOut(inner?.errorCode, inner?.message);
}

/**
 * Linux: the key went out in front, and then the keyboard did not go back to the window that had
 * it before, mostly because the app opened a window of its own. The driver calls that an error,
 * in these words only when the input itself went through.
 */
export const FOCUS_LEFT = "sent_focus_not_given_back";
const focusLeft = (tool: string, text: string) =>
  (tool === "press_key" || tool === "hotkey") &&
  /(?:^|: )the input was sent, but the prior focus could not be restored\b/.test(text);

/**
 * Tools that put input into the app. Once one of these reached the
 * driver, a failure may have injected part of the input, so it cannot claim "nothing was
 * delivered" unless the driver refused before acting.
 */
const INPUT_TOOLS: ReadonlySet<string> = new Set([
  "click",
  "double_click",
  "right_click",
  "drag",
  "scroll",
  "type_text",
  "press_key",
  "hotkey",
  "set_value",
  "invoke_menu",
]);

/**
 * Cua looks whether a control is enabled right before the one press of a click and refuses it
 * then. Only for clicks: a text can have been tried another way before that look.
 */
const pressed = (tool: string, error: ComputerError) =>
  tool === "click" && error.detail === "element_disabled"
    ? notDelivered("unsupported", PRESS_DISABLED, error.diagnostic)
    : error;

/**
 * Cua's own target check refuses input into a minimized window before sending anything ("refused
 * (window_minimized): The window is minimized, so input would miss"). Read as "may have been
 * delivered", that refusal both told the model the step might have gone through and kept the
 * bring-to-front recovery (which only follows a refusal that is safe to retry) from starting.
 */
function refusedBeforeSending(error: ComputerError) {
  return (
    error.detail === PRESS_DISABLED ||
    (error.code === "window_not_found" && error.detail === "window_minimized") ||
    // Cua's "this input has no background route" (a key combination into a classic Windows
    // window) is likewise a refusal, not a half-sent input; reading it as "may have gone through"
    // appended that warning to a step that never reached the app.
    (error.code === "needs_foreground" &&
      (error.detail === "background_unsupported" ||
        error.detail === "target_focus_unconfirmed" ||
        error.detail === "window_not_key")) ||
    (error.code === "unsupported" &&
      (error.detail === "unknown_key_name" || error.detail === "blocked_by_sheet"))
  );
}

/** The app list can take far longer than one action when Windows enumerates it for the first time. */
const LIST_APPS_TIMEOUT_MS = 60_000;

/** The tool list is only asked for to go faster, so it may not hold a step up for long. */
const LIST_TOOLS_TIMEOUT_MS = 2000;

export type CuaArgs = Record<string, unknown>;

/** The arguments of each tool. A driver that cannot say has none beyond those always used. */
function readSchemas(json: string) {
  const tools = new Map<string, ReadonlySet<string>>();
  const listed = JSON.parse(json);
  for (const tool of Array.isArray(listed) ? listed : (listed?.tools ?? [])) {
    // Over the socket the key is spelled the other way.
    const properties = (tool?.input_schema ?? tool?.inputSchema)?.properties;
    if (typeof tool?.name === "string" && properties && typeof properties === "object")
      tools.set(tool.name, new Set(Object.keys(properties)));
  }
  return tools;
}

export interface CuaClick {
  target: { pid: number; windowId: bigint };
  position: { x: number; y: number } | { elementToken: string };
  delivery: "background" | "foreground";
  button?: "left" | "right";
  count?: number;
}

export interface CuaClient {
  readonly retired: boolean;
  listApps(signal?: AbortSignal): Promise<ListAppsOutput>;
  listWindows(
    input: { pid?: number; onScreenOnly: boolean },
    signal?: AbortSignal,
  ): Promise<ListWindowsOutput>;
  windowState(
    input: {
      pid: number;
      windowId: bigint;
      tree: boolean;
      screenshot: boolean;
      maxElements?: number;
      maxDepth?: number;
    },
    signal?: AbortSignal,
  ): Promise<WindowStateOutput>;
  click(input: CuaClick, signal?: AbortSignal): Promise<ActionResult>;
  /** Whitelisted tool by name; a tool error becomes a ComputerError. */
  tool(
    name: string,
    args: CuaArgs,
    signal?: AbortSignal,
    inject?: InputInjection,
  ): Promise<ToolResult>;
  /** Whether the clipboard holds nothing; null when the driver cannot say. Nothing else gets out. */
  clipboardEmpty(signal?: AbortSignal): Promise<boolean | null>;
  /**
   * Whether this driver's tool takes the argument. Asked of the driver itself: builds with and
   * without it carry the same version number, and an unknown argument is refused.
   */
  takes(tool: string, argument: string): Promise<boolean>;
  drain(): Promise<void>;
  shutdown(): Promise<void>;
}

/**
 * Wraps one CuaDriver instance: whitelist, a per-call timeout (default 15 s; external
 * displays and other Spaces can be very slow) and the caller's AbortSignal.
 */
export function createCuaClient(
  cua: Cua,
  options: {
    timeoutMs?: number;
    driver?: CuaDriverLike;
    /** Told the app and the menu's title when a menu the driver opened may still be open. */
    menuLeft?: (pid: number, title: string) => void;
  } = {},
): { client: CuaClient; driver: CuaDriverLike } {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  const driver =
    options.driver ??
    cua.CuaDriver.create({
      ...cua.DriverOptions.new({ claudeCodeCompatibility: false }),
      embedded: true,
    });
  const lifetime = createCuaLifetime(driver, timeoutMs);
  const allow = (name: string) => {
    if (!CUA_TOOL_WHITELIST.has(name)) throw new ComputerError("unsupported", `tool_${name}`);
  };
  const call = <T>(
    name: string,
    signal: AbortSignal | undefined,
    run: () => Promise<T>,
    input = false,
  ) => {
    allow(name);
    return lifetime.call(`cua.${name}`, signal, run).catch((error: unknown) => {
      const mapped = error instanceof ComputerError ? error : pressed(name, fromThrown(error));
      // A timeout, a cancelled call or a driver error on an input tool may have
      // injected part of the input. Only a refusal raised before the call (which carries its
      // own disposition) may say nothing was delivered; the rest must be checked on screen.
      if (input && thrownMayBeOut(error))
        throw deliveryUnknown("driver_error", "foreground_timeout", mapped.diagnostic);
      if (input && !mapped.disposition)
        throw refusedBeforeSending(mapped)
          ? notDelivered(mapped.code, mapped.detail, mapped.diagnostic)
          : deliveryUnknown(mapped.code, mapped.detail, mapped.diagnostic);
      throw mapped;
    });
  };
  let schemas: ReturnType<typeof readSchemas> | undefined;
  const client: CuaClient = {
    takes: async (tool, argument) => {
      try {
        schemas ??= readSchemas(
          // Not tracked by the lifetime: an unanswered question must not hold up a shutdown.
          await bounded(
            "cua.list_tools",
            LIST_TOOLS_TIMEOUT_MS,
            undefined,
            async () => (await driver.listToolsJson?.()) ?? "[]",
          ),
        );
      } catch {
        // Without an answer the step goes the way every driver knows. Only an answer is kept, so
        // one silent moment neither blocks nor slows down the steps after it.
        return false;
      }
      return schemas.get(tool)?.has(argument) ?? false;
    },
    get retired() {
      return lifetime.retired;
    },
    listApps: (signal) => {
      allow("list_apps");
      return lifetime
        .read(
          "cua.list_apps",
          signal,
          () => driver.listApps(cua.ListAppsInput.new({})),
          Math.max(timeoutMs, LIST_APPS_TIMEOUT_MS),
        )
        .catch((error: unknown) => {
          throw error instanceof ComputerError ? error : fromThrown(error);
        });
    },
    listWindows: (input, signal) =>
      call("list_windows", signal, () => driver.listWindows(cua.ListWindowsInput.new(input))),
    windowState: (input, signal) =>
      call("get_window_state", signal, () =>
        driver.getWindowState(
          cua.GetWindowStateInput.new({
            pid: input.pid,
            windowId: input.windowId,
            includeAccessibilityTree: input.tree,
            includeScreenshot: input.screenshot,
            treeFormat: "elements",
            ...(input.maxElements ? { maxElements: input.maxElements } : {}),
            ...(input.maxDepth ? { maxDepth: input.maxDepth } : {}),
            // Cua's own read budget defaults to 1 s and truncates Finder-sized trees; keep it
            // under our call timeout so a slow window degrades to "truncated", not "timeout".
            timeoutMs: Math.max(1000, timeoutMs - 3000),
          }),
        ),
      ),
    click: async (input, signal) => {
      const result = await call(
        "click",
        signal,
        () =>
          driver.click(
            cua.ClickInput.new({
              target: cua.ActionTarget.Window.new(input.target),
              position:
                "elementToken" in input.position
                  ? cua.ClickPosition.Element.new(input.position)
                  : cua.ClickPosition.Coordinates.new(input.position),
              deliveryMode:
                input.delivery === "background"
                  ? cua.InputDeliveryMode.Background
                  : cua.InputDeliveryMode.Foreground,
              ...(input.button === undefined
                ? {}
                : {
                    button: input.button === "right" ? cua.ClickButton.Right : cua.ClickButton.Left,
                  }),
              ...(input.count === undefined ? {} : { count: input.count }),
            }),
          ),
        true,
      );
      if (result.effect === cua.ActionEffect.Refused)
        throw pressed("click", toComputerError(result.error?.code ?? "action_refused", ""));
      // An unexpected foreground receipt may already have injected input; never retry it.
      if (
        input.delivery === "background" &&
        result.delivery?.mode === cua.ActionDeliveryMode.Foreground
      )
        throw deliveryUnknown("driver_error", "unexpected_foreground_delivery");
      return result;
    },
    tool: async (name, args, signal, inject) => {
      const native = async () => {
        // `inject` may wait before it sends; a stop in that time must not be followed by input.
        if (signal?.aborted || lifetime.retired) throw notDelivered("cancelled", `cua.${name}`);
        return driver.callTool(name, serializeCuaArgs(args));
      };
      const input = INPUT_TOOLS.has(name);
      const result = await call(name, signal, () => (inject ? inject(native) : native()), input);
      const refused = result.action?.effect === cua.ActionEffect.Refused;
      const left = input ? menuLeft(result, args) : undefined;
      if (left !== undefined && typeof args.pid === "number") options.menuLeft?.(args.pid, left);
      if (result.isError || refused) {
        const code =
          result.errorCode ??
          result.action?.error?.code ??
          (refused ? "action_refused" : undefined);
        const error = pressed(
          name,
          toComputerError(
            code,
            result.text,
            `cua ${name}/${result.errorCode ?? ""}: ${scrubDriverText(result.text)}`,
          ),
        );
        if (error.detail === STILL_ARRIVING) throw error;
        if (result.isError && !refused && focusLeft(name, result.text))
          throw deliveryUnknown("driver_error", FOCUS_LEFT, error.diagnostic);
        if (onlyInFront(name, code, result.structuredJson))
          throw notDelivered(error.code, error.detail, error.diagnostic);
        if (readUnchanged(name, code, result.text))
          throw deliveryUnknown("driver_error", READ_UNCHANGED, error.diagnostic);
        if (input && !refused && inputMayBeOut(code, result.text, result.structuredJson))
          throw deliveryUnknown(
            "driver_error",
            name === "type_text" ? "typed_text_unread" : (code ?? "unknown"),
            error.diagnostic,
          );
        // An explicit Refused effect proves the driver did not act. A bare error result on an
        // input tool does not: the input may have been partly injected before it failed.
        if (result.isError && !refused && input && !refusedBeforeSending(error))
          throw deliveryUnknown(error.code, error.detail, error.diagnostic);
        if (refusedBeforeSending(error))
          throw notDelivered(error.code, error.detail, error.diagnostic);
        throw error;
      }
      if (
        args.delivery_mode === "background" &&
        result.action?.delivery?.mode === cua.ActionDeliveryMode.Foreground
      )
        throw deliveryUnknown("driver_error", "unexpected_foreground_delivery");
      return result;
    },
    clipboardEmpty: async (signal) => {
      // Nothing of the answer goes into an error or a log: whatever comes back beyond the names of
      // the kinds of data is dropped here, and so are the names.
      try {
        const result = await lifetime.call("cua.clipboard_read", signal, () =>
          driver.callTool("clipboard_read", CLIPBOARD_WITHOUT_TEXT),
        );
        if (result.isError || !result.structuredJson) return null;
        const { types } = JSON.parse(result.structuredJson) as { types?: unknown };
        return Array.isArray(types) ? types.length === 0 : null;
      } catch {
        return null;
      }
    },
    drain: lifetime.drain,
    shutdown: lifetime.shutdown,
  };
  return { client, driver };
}

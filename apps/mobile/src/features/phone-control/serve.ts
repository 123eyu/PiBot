import {
  hideBlockedApp,
  isTextField,
  type PhoneAction,
  type PhoneActWireResult,
  type PhoneControlDeviceMethod,
  type PhoneControlDeviceMethods,
  type PhoneRunWireResult,
  type PhoneScreenWire,
  phoneStepBlock,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol";
import type { z } from "zod";
import { utf8Bytes } from "../../transport/desktop-calls.ts";
import type { PhoneDataLogEntry, PhoneDataPrefs } from "../phone-data/prefs.ts";
import type { IosShortcutsBridge } from "./ios-shortcuts.ts";
import type { PhoneControlNative } from "./native.ts";

export interface PhoneControlServeDeps {
  platform: "ios" | "android";
  native?: PhoneControlNative;
  iosShortcuts?: IosShortcutsBridge;
  prefs(): Promise<PhoneDataPrefs>;
  /** Aborted when the owner turns off local switches or unpairs this computer. */
  localRevoked?(): AbortSignal;
  onOperatingChange?(active: boolean): void;
  log(entry: PhoneDataLogEntry): Promise<void>;
}

const DUMMY_PHONE_ID = "paired_app:local";
const IDLE_RESET_MS = 25_000;
/** Below the session's 900 KB answer cap with room for the envelope. */
const ANSWER_BUDGET = 800_000;
/** With a picture attached the model has the pixels; the tree is cut to what still helps. */
const ELEMENTS_WITH_PICTURE = 300;
const TEXTS_WITH_PICTURE = 100;

function fail(code: string): never {
  throw new RpcError(RpcErrorCodes.unsupported, code);
}

function sanitizeScreen(screen: PhoneScreenWire): PhoneScreenWire {
  const { screenshotStatus, ...rest } = screen;
  const checked = hideBlockedApp({ ...rest, phone: DUMMY_PHONE_ID });
  const { phone: _phone, ...wire } = checked;
  return {
    ...wire,
    ...(screenshotStatus && !checked.blocked ? { screenshotStatus } : {}),
  };
}

/**
 * Keeps one answer under the session cap: a read with a picture sends a shorter tree, and a
 * picture that still does not fit is left off (said so) rather than failing the read.
 */
function fitScreen(screen: PhoneScreenWire): PhoneScreenWire {
  let fitted = screen.screenshot
    ? {
        ...screen,
        elements: screen.elements.slice(0, ELEMENTS_WITH_PICTURE),
        texts: screen.texts.slice(0, TEXTS_WITH_PICTURE),
      }
    : screen;
  if (utf8Bytes(JSON.stringify(fitted)) <= ANSWER_BUDGET) return fitted;
  if (fitted.screenshot) {
    const { screenshot: _picture, ...rest } = fitted;
    fitted = { ...rest, screenshotStatus: "unavailable" };
  }
  // Text-heavy screens: halve the tree until it fits (a few rounds at most).
  while (
    utf8Bytes(JSON.stringify(fitted)) > ANSWER_BUDGET &&
    (fitted.elements.length || fitted.texts.length)
  )
    fitted = {
      ...fitted,
      elements: fitted.elements.slice(0, Math.floor(fitted.elements.length / 2)),
      texts: fitted.texts.slice(0, Math.floor(fitted.texts.length / 2)),
    };
  return fitted;
}

/**
 * Answers desktop → phone control RPCs for one paired computer.
 *
 * - iOS always refuses with `unsupported_platform`.
 * - Android requires the local `ui` switch to be on AND the Android Accessibility Service enabled.
 * - Independently enforces the blocked-app and password-field checks in TS on top of Kotlin's
 *   `PhoneControlGuard`.
 */
export function phoneControlHandler(deps: PhoneControlServeDeps) {
  let busy = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let lastScreen: PhoneScreenWire | undefined;

  const markOperating = (active: boolean) => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    deps.onOperatingChange?.(active);
    if (active) {
      idleTimer = setTimeout(() => {
        idleTimer = undefined;
        deps.onOperatingChange?.(false);
      }, IDLE_RESET_MS);
    }
  };

  const note = (count: number, outcome: string) =>
    deps
      .log({ at: new Date().toISOString(), category: "phone_control", count, outcome })
      .catch(() => {
        // Log persistence is best-effort display; never fail the control reply on storage errors.
      });

  async function requireReady(signal: AbortSignal): Promise<PhoneControlNative> {
    signal.throwIfAborted();
    if (deps.platform !== "android") {
      await note(0, "unsupported_platform");
      fail("unsupported_platform");
    }
    const native = deps.native;
    if (!native) {
      await note(0, "unsupported_platform");
      fail("unsupported_platform");
    }
    const local = deps.localRevoked?.();
    if (local?.aborted || !(await deps.prefs()).ui) {
      await note(0, "phone_category_off");
      fail("phone_category_off");
    }
    const st = await native.status(signal);
    if (!st.supported) {
      await note(0, "unsupported_platform");
      fail("unsupported_platform");
    }
    if (!st.accessibilityEnabled) {
      await note(0, "phone_accessibility_off");
      fail("phone_accessibility_off");
    }
    return native;
  }

  function stepBlockedLocally(step: PhoneAction): string | undefined {
    const asScreen = lastScreen ? { ...lastScreen, phone: DUMMY_PHONE_ID } : undefined;
    const targetEl =
      typeof step.target === "number"
        ? lastScreen?.elements.find((item) => item.id === step.target)
        : undefined;
    const block = phoneStepBlock(step, asScreen, targetEl);
    if (step.action === "type" && targetEl && !isTextField(targetEl))
      return "Blocked on device: that element is not a text field; typing there would press it.";
    if (block === "secret_field")
      return "Blocked on device: Bots never type into password, PIN or verification-code fields.";
    if (block === "unsafe_link") return "Blocked on device: unsafe link scheme.";
    if (block === "finance_app")
      return "Blocked on device: banking, wallet, payment and password apps are off limits.";
    if (block === "protected_app")
      return "Blocked on device: Bots never act in Pi Bot itself, permission dialogs or the installer.";
    return undefined;
  }

  async function runExclusive<T>(
    signal: AbortSignal,
    work: (merged: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (busy) fail("phone_busy");
    busy = true;
    const local = deps.localRevoked?.();
    const merged = local ? AbortSignal.any([signal, local]) : signal;
    try {
      return await work(merged);
    } finally {
      // A cancelled or timed-out call answers at once, but the native step may still be running:
      // the next call waits for it (answering busy) instead of acting on top of it.
      const pending = deps.native?.settled();
      if (pending)
        void pending.then(() => {
          busy = false;
        });
      else busy = false;
    }
  }

  return {
    dispose() {
      clearTimeout(idleTimer);
      idleTimer = undefined;
      deps.onOperatingChange?.(false);
    },
    async handle(
      method: PhoneControlDeviceMethod,
      params: unknown,
      signal: AbortSignal,
    ): Promise<unknown> {
      if (method === "phoneControl.shortcut") {
        if (deps.platform !== "ios" || !deps.iosShortcuts) fail("unsupported_platform");
        const parsed = params as z.output<
          (typeof PhoneControlDeviceMethods)["phoneControl.shortcut"]["params"]
        >;
        const local = deps.localRevoked?.() ?? new AbortController().signal;
        if (local.aborted || !(await deps.prefs()).shortcuts) {
          void deps
            .log({
              at: new Date().toISOString(),
              category: "phone_shortcut",
              count: 0,
              outcome: "phone_category_off",
            })
            .catch(() => undefined);
          fail("phone_category_off");
        }
        const merged = AbortSignal.any([signal, local]);
        try {
          const result = await deps.iosShortcuts.run(parsed, merged);
          void deps
            .log({
              at: new Date().toISOString(),
              category: "phone_shortcut",
              count: result.status === "done" ? 1 : 0,
              outcome: result.status === "done" ? "allowed" : result.status,
            })
            .catch(() => undefined);
          return result;
        } catch (error) {
          if (local.aborted && !signal.aborted) fail("phone_category_off");
          throw error;
        }
      }

      if (method === "phoneControl.stop") {
        const parsed = params as z.output<
          (typeof PhoneControlDeviceMethods)["phoneControl.stop"]["params"]
        >;
        markOperating(false);
        lastScreen = undefined;
        await deps.native?.stop(parsed.reason ?? "done").catch(() => undefined);
        return { ok: true as const };
      }

      if (method === "phoneControl.screen") {
        const parsed = params as z.output<
          (typeof PhoneControlDeviceMethods)["phoneControl.screen"]["params"]
        >;
        return runExclusive(signal, async (merged) => {
          const native = await requireReady(merged);
          markOperating(true);
          try {
            const raw = await native.screen(parsed.screenshot === true, parsed.run, merged);
            merged.throwIfAborted();
            if (!(await deps.prefs()).ui) fail("phone_category_off");
            const clean = fitScreen(sanitizeScreen(raw));
            lastScreen = clean;
            void note(1, clean.blocked ? "blocked" : "allowed");
            return clean;
          } catch (error) {
            if (deps.localRevoked?.().aborted && !signal.aborted) fail("phone_category_off");
            throw error;
          }
        });
      }

      if (method === "phoneControl.act") {
        const parsed = params as z.output<
          (typeof PhoneControlDeviceMethods)["phoneControl.act"]["params"]
        >;
        return runExclusive(signal, async (merged): Promise<PhoneActWireResult> => {
          const native = await requireReady(merged);
          const localBlock = stepBlockedLocally(parsed.step);
          if (localBlock) {
            void note(0, "refused");
            return { status: "refused", message: localBlock };
          }
          markOperating(true);
          try {
            const result = await native.act(parsed.step, parsed.run, merged);
            if (result.status === "stopped") markOperating(false);
            const screen = result.screen ? fitScreen(sanitizeScreen(result.screen)) : undefined;
            if (screen) lastScreen = screen;
            void note(1, result.status);
            return {
              status: result.status,
              message: result.message,
              ...(screen ? { screen } : {}),
            };
          } catch (error) {
            if (deps.localRevoked?.().aborted && !signal.aborted) fail("phone_category_off");
            throw error;
          }
        });
      }

      // phoneControl.run
      const parsed = params as z.output<
        (typeof PhoneControlDeviceMethods)["phoneControl.run"]["params"]
      >;
      return runExclusive(signal, async (merged): Promise<PhoneRunWireResult> => {
        const native = await requireReady(merged);
        markOperating(true);
        const results: PhoneActWireResult[] = [];
        let latestScreen: PhoneScreenWire | undefined;
        try {
          for (const step of parsed.steps) {
            merged.throwIfAborted();
            if (!(await deps.prefs()).ui) {
              markOperating(false);
              results.push({
                status: "stopped",
                message: "The user turned off phone control on the phone.",
              });
              break;
            }
            const localBlock = stepBlockedLocally(step);
            if (localBlock) {
              results.push({ status: "refused", message: localBlock });
              break;
            }
            const res = await native.act(step, parsed.run, merged);
            const screen = res.screen ? sanitizeScreen(res.screen) : undefined;
            if (screen) {
              lastScreen = screen;
              latestScreen = screen;
            }
            // Only the last screen goes back: 25 full trees would not fit one answer.
            results.push({ status: res.status, message: res.message });
            if (res.status !== "done") {
              if (res.status === "stopped") markOperating(false);
              break;
            }
          }
          void note(results.length, results.at(-1)?.status ?? "done");
          return {
            steps: results,
            ...(latestScreen ? { screen: fitScreen(latestScreen) } : {}),
          };
        } catch (error) {
          if (deps.localRevoked?.().aborted && !signal.aborted) fail("phone_category_off");
          throw error;
        }
      });
    },
  };
}

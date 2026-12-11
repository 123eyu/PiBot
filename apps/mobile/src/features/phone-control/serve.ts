import {
  hideBlockedApp,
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
import type { PhoneDataLogEntry, PhoneDataPrefs } from "../phone-data/prefs.ts";
import type { PhoneControlNative } from "./native.ts";

export interface PhoneControlServeDeps {
  platform: "ios" | "android";
  native?: PhoneControlNative;
  prefs(): Promise<PhoneDataPrefs>;
  /** Aborted when the owner turns off local switches or unpairs this computer. */
  localRevoked?(): AbortSignal;
  onOperatingChange?(active: boolean): void;
  log(entry: PhoneDataLogEntry): Promise<void>;
}

const DUMMY_PHONE_ID = "paired_app:local";
const IDLE_RESET_MS = 25_000;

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
    if (block === "secret_field")
      return "Blocked on device: Bots never type into password, PIN or verification-code fields.";
    if (block === "unsafe_link") return "Blocked on device: unsafe link scheme.";
    if (block === "finance_app")
      return "Blocked on device: banking, wallet, payment and password apps are off limits.";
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
      busy = false;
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
            const raw = await native.screen(parsed.screenshot === true, merged);
            merged.throwIfAborted();
            if (!(await deps.prefs()).ui) fail("phone_category_off");
            const clean = sanitizeScreen(raw);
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
            const result = await native.act(parsed.step, merged);
            if (result.status === "stopped") markOperating(false);
            const screen = result.screen ? sanitizeScreen(result.screen) : undefined;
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
            const res = await native.act(step, merged);
            const screen = res.screen ? sanitizeScreen(res.screen) : undefined;
            if (screen) {
              lastScreen = screen;
              latestScreen = screen;
            }
            results.push({
              status: res.status,
              message: res.message,
              ...(screen ? { screen } : {}),
            });
            if (res.status !== "done") {
              if (res.status === "stopped") markOperating(false);
              break;
            }
          }
          void note(results.length, results.at(-1)?.status ?? "done");
          return {
            steps: results,
            ...(latestScreen ? { screen: latestScreen } : {}),
          };
        } catch (error) {
          if (deps.localRevoked?.().aborted && !signal.aborted) fail("phone_category_off");
          throw error;
        }
      });
    },
  };
}

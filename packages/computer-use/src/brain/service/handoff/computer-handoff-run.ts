import type { LocalToolResult } from "@pibot/agent";
import type { ComputerInput, ComputerPrepared, HostCall } from "@pibot/brain/kit";
import {
  type ComputerApp,
  type ComputerFailure,
  type ComputerHandoffMessage,
  type ComputerStepMethod,
  type ComputerStepReason,
  type HostComputerMethods,
  sameAppId,
  windowVisibilityReason,
} from "@pibot/computer-use-contract/full";
import type { ComputerExecutionRun } from "../../context.ts";
import type { StepInput } from "../steps/computer-steps.ts";
import { declinedKey, type HandoffAnswer, handoffMessage } from "./computer-handoff.ts";
import type { computerRetryGuard } from "./computer-retry-guard.ts";

const DISPLAY_APP_ID = "pibot.display";
const NOT_HANDLED =
  "用户没有处理，不要再尝试这一步，换个办法或告诉用户做不了 / The user did not handle it. Do not try this step again: try another way or tell the user it cannot be done";
const STILL_FAILING =
  "用户处理后仍失败。不要再重试，停下来告诉用户这一步还是做不了 / Still failing after the user handled it. Do not retry: stop and tell the user this step still cannot be done";
const STOPPED = "已停止 / Stopped";

// Wording of the waiting row in Records until the call's own step text replaces it.
const waitingTarget: Record<ComputerInput["tool"], [zh: string, en: string]> = {
  screenshot: ["截图", "screenshot"],
  ui_tree: ["读取界面", "read the window"],
  ui_action: ["操作界面", "act in the window"],
  pointer: ["点击", "click"],
  keys: ["按键", "keys"],
  open_app: ["打开应用", "open the app"],
  open_file: ["打开文件", "open the file"],
};
const failed = (result: unknown): result is ComputerFailure =>
  !!result && typeof result === "object" && "ok" in result && result.ok === false;
const unconfirmed = (result: unknown) =>
  failed(result) && /drain_unconfirmed|client_retired/.test(result.detail ?? "");
const methodOf = (tool: ComputerInput["tool"]): ComputerStepMethod =>
  tool === "pointer" ? "coordinates" : tool === "keys" ? "keys" : "ui";

type Guard = ReturnType<typeof computerRetryGuard>;
interface Card {
  message: ComputerHandoffMessage;
  failure: ComputerFailure;
  stepId?: string;
  answer?: HandoffAnswer;
  /** "Continue" was clicked but the gate refused the retry (grant ended, app blocked since). */
  refused?: string;
}

/**
 * For one computer tool call: wraps the host so a failure the user can fix shows a "come
 * help for a moment" card and the call waits; "continue" passes the gate again and retries the
 * same host call once (same params, the run's current token). Records keep one row for the step
 * ("waiting" → the outcome) and the model gets a fixed instruction instead of the raw failure.
 */
export function handoffCall(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  input: ComputerInput,
  direct: HostCall<typeof HostComputerMethods>,
  guard: Guard,
) {
  const { local, context } = run;
  const zh = context.language === "zh";
  let card: Card | undefined;
  let written = false;
  let restriction: string | undefined;
  let recovery: { reason: ComputerStepReason; skipped?: boolean; activated?: boolean } | undefined;
  const appId = (input.args as { app?: string }).app;
  const app = (): ComputerApp => {
    if (!appId) return { id: DISPLAY_APP_ID, name: zh ? "屏幕" : "Screen" };
    // The name the user knows from the grant card, not the id the model happened to use.
    const held = local.computerGrants
      .grantedApps(context.runId)
      .find((item) => sameAppId(item.id, appId) || item.name.toLowerCase() === appId.toLowerCase());
    return held ?? { id: appId, name: appId };
  };
  const outcome = () => (card?.answer === "continue" ? "continued" : "not_handled");

  const observe = (result: unknown) => {
    // Every operating method answers `{ ok, … }`; the guard only needs that flag and the code.
    if (result && typeof result === "object" && "ok" in result)
      guard.observe(result as { ok: true } | { ok: false; code: string });
  };
  const ask = async (failure: ComputerFailure, signal: AbortSignal): Promise<Card | undefined> => {
    if (context.runWorkplace?.boundary.location?.target.startsWith("runner:")) return undefined;
    if (card || !local.computerHandoff.available(context)) return undefined;
    const streak = guard.streak(failure.code);
    if (!streak || streak.handedOff) return undefined;
    const message = handoffMessage(failure, streak.count);
    if (!message) return undefined;
    const shown = app();
    if (context.computerHandoffDeclined?.has(declinedKey(message, shown))) return undefined;
    streak.handedOff = true;
    const [zhTarget, enTarget] = waitingTarget[input.tool];
    const step = await local.computerSteps.record(context, {
      toolCallId: prepared.call.id,
      app: shown,
      method: methodOf(input.tool),
      stage: "background",
      target: zh ? zhTarget : enTarget,
      result: "error",
      handoff: "waiting",
    });
    const current: Card = { message, failure, ...(step ? { stepId: step.id } : {}) };
    card = current;
    current.answer =
      (await local.computerHandoff.ask(
        context,
        { tool: input.tool, app: shown, failure, message },
        signal,
      )) ?? "cancelled";
    if (current.answer === "decline" || current.answer === "timeout") {
      context.computerHandoffDeclined ??= new Set();
      context.computerHandoffDeclined.add(declinedKey(message, shown));
    }
    return current;
  };

  const host: HostCall<typeof HostComputerMethods> = {
    async call(method, params, signal) {
      const foreground = !!params && "delivery" in params && params.delivery === "foreground";
      let dispatchedApp: string | undefined;
      const send = async (next: typeof params) => {
        const target = next && "target" in next ? next.target : undefined;
        const raw =
          next && "app" in next
            ? next.app
            : target?.kind === "app"
              ? target.name
              : target?.kind === "file"
                ? target.app
                : undefined;
        if (typeof raw === "string") {
          const checked = await local.computerGrants.dispatchApp(context, input.tool, raw, signal);
          dispatchedApp = checked.app;
          const reason = local.connectionRestriction(context, input.tool, [checked.app]);
          if (reason) {
            restriction = reason;
            return { ok: false, code: "app_blocked", detail: "connection_restricted" } as never;
          }
          // Never let the host resolve the original display name to a different app later.
          next = (
            target
              ? {
                  ...next,
                  target:
                    target.kind === "app"
                      ? { ...target, name: checked.app }
                      : { ...target, app: checked.app },
                }
              : { ...next, app: checked.app }
          ) as typeof next;
        }
        signal.throwIfAborted();
        const lock = local.computerGrants.runs.lock;
        if (foreground) lock.pin(context.runId);
        const answer = await direct.call(method, next, signal);
        if (foreground && !unconfirmed(answer) && !signal.aborted) lock.renew(context.runId);
        return answer;
      };
      let result = await send(params);
      if (
        failed(result) &&
        result.code === "needs_foreground" &&
        windowVisibilityReason(result.detail) &&
        (!result.disposition || result.disposition.retry === "safe") &&
        !context.runWorkplace?.boundary.location?.target.startsWith("runner:")
      )
        result = { ...result, code: "window_not_found" } as typeof result;
      observe(result);
      // The user just took computer control away: never ask them to come and help with it.
      if (local.computerGrants.stoppedByUser(context.runId)) return result;
      if (restriction) return result;
      if (unconfirmed(result)) return result;
      if (!failed(result) || card) return result;
      // Replaying after a partial batch could press buttons or insert text twice.
      if (result.completed !== undefined && result.completed > 0) return result;
      // These failures carry a corrective next step; let the model choose before asking a human.
      if (result.windows?.length || result.detail === "no_focused_text_input") return result;
      const visibilityReason = windowVisibilityReason(result.detail);
      const canRecover =
        visibilityReason &&
        result.code === "window_not_found" &&
        dispatchedApp &&
        [
          "host.computer.screenshot",
          "host.computer.uiAction",
          "host.computer.pointer",
          "host.computer.keys",
          "host.computer.uiTree",
        ].includes(method) &&
        (!result.disposition || result.disposition.retry === "safe") &&
        !context.runWorkplace?.boundary.location?.target.startsWith("runner:");
      if (canRecover && visibilityReason && dispatchedApp) {
        const appId = dispatchedApp;
        const key = `foreground_visibility\u0000${appId.toLowerCase()}`;
        if (!context.computerHandoffDeclined?.has(key)) {
          context.computerHandoffDeclined ??= new Set();
          context.computerHandoffDeclined.add(key);
          recovery = { reason: visibilityReason };
          const lock = local.computerGrants.runs.lock;
          if (foreground) lock.release(context.runId);
          const answer = await local.computerGrants.foreground(
            context,
            {
              app: appId,
              description: zh ? "将窗口拉到前面" : "Bring window to front",
              visibilityReason,
            },
            signal,
          );
          if (answer !== "allow") {
            recovery.skipped = true;
            // Skipping the automatic remedy is not a request to show another help card.
            for (const message of [
              "window_minimized",
              "window_other_space",
              "window_other",
            ] as const)
              context.computerHandoffDeclined.add(declinedKey(message, app()));
            return result;
          }
          // A grant may expire while the user is considering the card. Never expand its
          // scope to another app or authorize an alias that now names a different app.
          let dispatched = false;
          try {
            if (
              !local.computerGrants.token(context.runId) ||
              !local.computerGrants
                .grantedApps(context.runId)
                .some((held) => sameAppId(held.id, appId))
            ) {
              lock.release(context.runId);
              return result;
            }
            const decision = await local.computerGrants.authorize(
              context,
              { ...prepared.call, input: { ...prepared.call.input, app: appId } },
              signal,
            );
            const token = local.computerGrants.token(context.runId);
            if (
              !decision.allow ||
              !token ||
              !local.computerGrants
                .grantedApps(context.runId)
                .some((held) => sameAppId(held.id, appId))
            ) {
              lock.release(context.runId);
              return result;
            }
            const blocked = local.connectionRestriction(context, input.tool, [appId]);
            if (blocked) {
              restriction = blocked;
              lock.release(context.runId);
              return result;
            }
            signal.throwIfAborted();
            if (!lock.pin(context.runId)) return result;
            const target = params as { window?: string; screenshotId?: string };
            dispatched = true;
            const brought = await direct.call(
              "host.computer.bringToFront",
              {
                token,
                app: appId,
                reason: visibilityReason,
                ...(target.window ? { window: target.window } : {}),
                ...(target.screenshotId ? { screenshotId: target.screenshotId } : {}),
              },
              signal,
            );
            if (unconfirmed(brought) || signal.aborted) return brought as typeof result;
            // A slow machine can restore the window and still run out of time confirming it is
            // in front (Windows VM: restored, then the 6 s check timed out). A read changes
            // nothing and refuses a still-minimized window by itself before reading, so it is
            // tried once anyway; input keeps waiting for a confirmed front window.
            const readsOnly =
              method === "host.computer.uiTree" || method === "host.computer.screenshot";
            if (!brought.ok && !(readsOnly && brought.code === "timeout")) {
              lock.release(context.runId);
              return result;
            }
            recovery.activated = brought.ok;
            // Reuse the original delivery and its normal security checks; never force pointer
            // injection or replay a partially delivered operation.
            const again = {
              ...params,
              app: appId,
              ...(brought.ok ? { window: brought.window } : {}),
              token,
            } as typeof params;
            let retry = await send(again);
            if (!unconfirmed(retry) && !signal.aborted) lock.renew(context.runId);
            observe(retry);
            if (!brought.ok && !failed(retry)) recovery.activated = true;
            // A key combination has no background route on Windows (Cua refuses the hotkey), so
            // the background retry above can only fail the way an unminimized window's first try
            // does. The person already confirmed this foreground step on the card, the window is
            // in front, and the driver re-checks that before every key, so send it there now
            // instead of asking again. Only for keys, and only when nothing went through yet:
            // pointer injection is never forced, and a partial send is never replayed.
            if (
              failed(retry) &&
              retry.code === "needs_foreground" &&
              method === "host.computer.keys" &&
              again &&
              "delivery" in again &&
              again.delivery !== "foreground" &&
              retry.disposition?.delivered !== "yes" &&
              !retry.completed &&
              !signal.aborted &&
              !local.computerGrants.stoppedByUser(context.runId)
            ) {
              retry = await send({ ...again, delivery: "foreground" } as typeof params);
              observe(retry);
            }
            // A second foreground prompt here would ask twice for the same failed step.
            if (failed(retry) && retry.code === "needs_foreground")
              return {
                ...retry,
                code: "unsupported",
                detail: "foreground_retry_unavailable",
              } as typeof result;
            return retry;
          } catch (error) {
            // Before dispatch there is nothing to drain; after it, a thrown RPC error is
            // not a receipt. Run cleanup retains responsibility for releasing that lease.
            if (
              !dispatched &&
              !signal.aborted &&
              !local.computerGrants.stoppedByUser(context.runId)
            )
              lock.release(context.runId);
            throw error;
          }
        }
      }
      // The failed call has drained. Handing the computer to the user ends its old lease.
      if (foreground) local.computerGrants.runs.lock.release(context.runId);
      const asked = await ask(result, signal);
      if (asked?.answer !== "continue") return result;
      // Not a way around the gate: the policy, blocklist and grant are checked again first.
      const decision = await local.computerGrants.authorize(context, prepared.call, signal);
      const token = local.computerGrants.token(context.runId);
      if (!decision.allow || !token) {
        asked.refused = decision.reason ?? STILL_FAILING;
        return result;
      }
      if (
        foreground &&
        (await local.computerGrants.foreground(
          context,
          { app: app().id, description: zh ? "接管后继续操作" : "Continue after handoff" },
          signal,
        )) !== "allow"
      ) {
        asked.refused = STILL_FAILING;
        return result;
      }
      const retry = await send({ ...params, token } as typeof params);
      observe(retry);
      return retry;
    },
  };

  return {
    host,
    /** Step recording for the call: the card's waiting row takes the step's outcome. */
    record(step: StepInput) {
      if (recovery)
        step = {
          ...step,
          app: app(),
          ...(recovery.skipped ? { result: "skipped" as const } : {}),
          ...(recovery.activated ? { stage: "foreground" as const } : {}),
          reason:
            step.result === "done" && recovery.activated
              ? "brought_to_front"
              : (step.reason ?? (recovery.activated ? undefined : recovery.reason)),
        };
      if (card?.stepId && !written) {
        written = true;
        return local.computerSteps.finishHandoff(context, card.stepId, {
          ...step,
          handoff: outcome(),
        });
      }
      written = true;
      return local.computerSteps.record(context, step);
    },
    /** The tool result after a card: the retry's own result, or a fixed instruction. */
    async finish(result: LocalToolResult): Promise<LocalToolResult> {
      if (restriction) return { ...result, text: restriction, isError: true };
      if (recovery && !written) {
        written = true;
        const [zhTarget, enTarget] = waitingTarget[input.tool];
        await local.computerSteps.record(context, {
          toolCallId: prepared.call.id,
          app: app(),
          method: methodOf(input.tool),
          stage: recovery.activated ? "foreground" : "background",
          target: zh ? zhTarget : enTarget,
          result: recovery.skipped ? "skipped" : result.isError ? "error" : "done",
          reason: !result.isError && recovery.activated ? "brought_to_front" : recovery.reason,
        });
      }
      if (recovery && result.isError)
        return {
          ...result,
          text: `${result.text}\n${
            recovery.activated
              ? "不要重试这一步。 / Do not retry this step."
              : "不要重试这一步；请告诉用户手动将窗口拉到前面。 / Do not retry this step; ask the user to bring the window forward manually."
          }`,
        };
      if (recovery?.activated && !result.isError)
        return {
          ...result,
          text: `${result.text}\n已将窗口拉到前面并完成这一步。 / Brought the window to the front and completed this step.`,
        };
      if (!card) return result.isError ? { ...result, text: guard.annotate(result.text) } : result;
      if (card.stepId && !written) {
        written = true;
        const [zhTarget, enTarget] = waitingTarget[input.tool];
        await local.computerSteps.finishHandoff(context, card.stepId, {
          stage: "background",
          target: zh ? zhTarget : enTarget,
          result: result.isError ? "error" : "done",
          handoff: outcome(),
        });
      }
      if (card.answer === "cancelled") return { text: STOPPED, isError: true };
      if (card.answer !== "continue") {
        const { code, detail } = card.failure;
        return { text: `${NOT_HANDLED} (${code}${detail ? `: ${detail}` : ""})`, isError: true };
      }
      if (card.refused) return { text: `${card.refused}\n${STILL_FAILING}`, isError: true };
      return result.isError ? { ...result, text: `${result.text}\n${STILL_FAILING}` } : result;
    },
  };
}

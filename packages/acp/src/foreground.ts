/*
 * A computer step that needs the person's mouse and keyboard waits for a "may I?" on the desktop.
 * An ACP-driven run asks the editor too: on a machine driven from an editor the desktop card sat
 * unseen and the step waited out its whole budget. Both cards stay open and the first answer wins;
 * the brain's own timeout still fails the step, and its state change withdraws the editor's card.
 */
import { methods } from "@agentclientprotocol/sdk";
import type { ApprovalBridge } from "./approval.ts";
import { permissionOutcome } from "./schemas.ts";
import type { AcpComputerState } from "./types.ts";

type Ask = NonNullable<AcpComputerState["foreground"]>;

/** The longest the editor's card stays; the brain ends the step (and this card) much sooner. */
const FOREGROUND_WAIT_MS = 86_400_000;

export const foregroundPermissionId = (requestId: string) => `computer-foreground:${requestId}`;

// The desktop card's wording (computer-use-contract i18n, computerUse.foreground.*), repeated here
// because this package does not depend on the computer-use packages.
const TEXT = {
  zh: {
    title: "要用一下你的鼠标和键盘",
    ask: (app: string, action: string) =>
      `在「${app}」里${action}，大约 10 秒。期间你一动鼠标，它就停下等你。`,
    bring: (app: string, reason: string | undefined) =>
      reason === "window_minimized"
        ? `「${app}」的窗口已最小化。让 Pi Bot 把它拉到前面吗？`
        : reason === "window_hidden"
          ? `「${app}」的窗口现在没有显示。让 Pi Bot 把它拉到前面吗？`
          : reason === "window_on_other_space"
            ? `「${app}」的窗口现在不在屏幕上（${
                process.platform === "darwin"
                  ? "可能在台前调度侧边、另一个桌面或全屏应用里"
                  : process.platform === "win32"
                    ? "可能在另一个虚拟桌面，或被全屏应用挡住"
                    : "可能在另一个工作区，或被全屏应用挡住"
              }）。让 Pi Bot 把它拉到前面吗？`
            : `「${app}」的窗口现在不在屏幕上。让 Pi Bot 把它拉到前面吗？`,
    allow: "允许",
    bringAllow: "拉到前面并继续",
    skip: "跳过这步",
  },
  en: {
    title: "Needs to use your mouse and keyboard",
    ask: (app: string, action: string) =>
      `In ${app}: ${action} (~10 s). Move your mouse anytime and it pauses for you.`,
    bring: (app: string, reason: string | undefined) =>
      reason === "window_minimized"
        ? `The window of ${app} is minimized. Let Pi Bot bring it to the front?`
        : reason === "window_hidden"
          ? `The window of ${app} is not showing. Let Pi Bot bring it to the front?`
          : reason === "window_on_other_space"
            ? `The window of ${app} is not on screen (${
                process.platform === "darwin"
                  ? "it may be in Stage Manager, on another desktop, or in a full-screen app"
                  : process.platform === "win32"
                    ? "it may be on another virtual desktop or behind a full-screen app"
                    : "it may be on another workspace or behind a full-screen app"
              }). Let Pi Bot bring it to the front?`
            : `The window of ${app} is not on screen. Let Pi Bot bring it to the front?`,
    allow: "Allow",
    bringAllow: "Bring to front and continue",
    skip: "Skip this step",
  },
};

/**
 * Shows one foreground confirmation as the editor's permission card. `toolCallId` is the computer
 * tool call that is waiting, when the turn saw it start; the card's own id otherwise.
 */
export async function bridgeForeground(
  bridge: ApprovalBridge,
  ask: Ask,
  toolCallId: string | undefined,
) {
  const client = bridge.clientPort;
  const resolve = bridge.runtime.resolveForeground?.bind(bridge.runtime);
  if (!client || !resolve) return;
  const text = TEXT[bridge.locale];
  const id = foregroundPermissionId(ask.requestId);
  const body = ask.visibilityReason
    ? text.bring(ask.app.name, ask.visibilityReason)
    : text.ask(ask.app.name, ask.action);
  await bridge.permissions.request(
    id,
    (signal) =>
      client.request(
        methods.client.session.requestPermission,
        {
          sessionId: bridge.sessionId,
          toolCall: {
            toolCallId: toolCallId ?? id,
            kind: "other",
            status: "pending",
            title: `${text.title}\n${body}`,
            name: "computer",
          },
          options: [
            {
              optionId: "allow_once",
              name: ask.visibilityReason ? text.bringAllow : text.allow,
              kind: "allow_once",
            },
            { optionId: "reject_once", name: text.skip, kind: "reject_once" },
          ],
        },
        signal,
        FOREGROUND_WAIT_MS,
      ),
    async (raw) => {
      const outcome = permissionOutcome.parse(raw);
      // Only the allow this card offered counts; anything else skips the step, as on the desktop.
      const allow =
        outcome.outcome.outcome === "selected" && outcome.outcome.optionId === "allow_once";
      try {
        await resolve({ requestId: ask.requestId, allow }, bridge.turnSignal);
      } catch (error) {
        // The desktop card was answered first (or the step timed out): that answer stands.
        if (!String((error as Error)?.message).includes("computer_foreground_unavailable"))
          throw error;
      }
    },
  );
}

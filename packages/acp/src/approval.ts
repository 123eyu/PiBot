/*
 * The ACP approval bridge: Pi Bot's approval request becomes the editor's permission card, and the
 * editor's answer (only the options this card offered) becomes the approval decision. Kept apart
 * from the turn bookkeeping because it is the one place a person's choice enters the run.
 */
import { methods, type SessionUpdate } from "@agentclientprotocol/sdk";
import type { createApprovalRequests } from "./approval-requests.ts";
import { approvalText } from "./messages.ts";
import { permissionOutcome } from "./schemas.ts";
import type { AcpApproval, AcpClientPort, AcpRuntimePort } from "./types.ts";

export interface ApprovalBridge {
  clientPort: AcpClientPort | undefined;
  permissions: ReturnType<typeof createApprovalRequests>;
  runtime: AcpRuntimePort;
  sessionId: string;
  locale: "zh" | "en";
  turnSignal: AbortSignal;
}

/**
 * Pi Bot ends its own card (answered elsewhere, expired, stopped) and that withdraws the editor's.
 * This is only the longest a card can stay open; a shorter limit here failed the whole turn while
 * an external agent's request was still waiting for the person.
 */
const APPROVAL_WAIT_MS = 86_400_000;

export function pibotConfirmationUpdate(toolCallId: string, locale: "zh" | "en"): SessionUpdate {
  return {
    sessionUpdate: "tool_call_update",
    toolCallId,
    status: "in_progress",
    title: locale === "zh" ? "等待在 Pi Bot 内确认" : "Waiting for confirmation in Pi Bot",
  };
}

export async function bridgeApproval(bridge: ApprovalBridge, approval: AcpApproval) {
  if (approval.pibotConfirmation) return;
  if (!bridge.clientPort) throw new Error("ACP client is not initialized");
  const client = bridge.clientPort;
  const { permissions, locale, turnSignal } = bridge;
  await permissions.request(
    approval.id,
    (permissionSignal) =>
      client.request(
        methods.client.session.requestPermission,
        {
          sessionId: bridge.sessionId,
          toolCall: {
            toolCallId: approval.toolCallId,
            kind: approval.category === "command" ? "execute" : "other",
            status: "pending",
            title: approvalText(approval, locale),
            name: approval.category,
          },
          options: [
            {
              optionId: "allow_once",
              name: locale === "zh" ? "允许一次" : "Allow once",
              kind: "allow_once",
            },
            ...(approval.editorSession
              ? [
                  {
                    optionId: "allow_always",
                    name: locale === "zh" ? "本次会话都允许" : "Allow for this session",
                    kind: "allow_always" as const,
                  },
                ]
              : []),
            {
              optionId: "reject_once",
              name: locale === "zh" ? "拒绝" : "Reject",
              kind: "reject_once",
            },
          ],
        },
        permissionSignal,
        APPROVAL_WAIT_MS,
      ),
    async (raw) => {
      const outcome = permissionOutcome.parse(raw);
      const selected =
        outcome.outcome.outcome === "selected" ? outcome.outcome.optionId : undefined;
      // Only an option this card offered counts; anything else from the editor is a denial.
      const session = selected === "allow_always" && approval.editorSession === true;
      // A computer card grants the apps it suggested (never a blocked one) for this task; the
      // generic resolve carries no choice and the brain refuses it, which stopped the turn.
      const apps = approval.computer?.apps
        .filter((app) => app.suggested && !app.blocked)
        .map((app) => app.id);
      await bridge.runtime.resolveApproval(
        {
          id: approval.id,
          decision: selected === "allow_once" || session ? "allow" : "deny",
          ...(session ? { allowSession: true as const } : {}),
          ...(approval.computer && apps?.length
            ? {
                computer: {
                  apps,
                  allowCoordinates: approval.computer.coordinatesRequested,
                },
              }
            : {}),
        },
        turnSignal,
      );
    },
  );
}

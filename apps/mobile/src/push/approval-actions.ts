import { approvalDeadline } from "@pibot/client-core";
import type { Approval } from "@pibot/protocol";
import { en, type MobileKey, zh } from "../i18n/messages.ts";
import { confirmLocally } from "../runtime/local-auth.ts";
import type { MobileRuntime } from "../runtime/runtime.ts";
import { StoredApprovalsSchema, storeKeys } from "../storage/phone-store.ts";
import { openPushEvent } from "../transport/push-route.ts";
import type { MobilePeer } from "../transport/session.ts";
import {
  APPROVAL_ALLOW_ACTION,
  APPROVAL_DENY_ACTION,
  dismissNotice,
  noticeIdentifier,
  parseLocalData,
  updateApprovalNotice,
} from "./local.ts";

export type ApprovalActionOutcome =
  | "allow"
  | "deny"
  | "superseded"
  | "gone"
  | "needs_unlock"
  | "offline"
  | "failed";

export function isApprovalNotificationAction(actionIdentifier: string) {
  return actionIdentifier === APPROVAL_ALLOW_ACTION || actionIdentifier === APPROVAL_DENY_ACTION;
}

function requiresUnlock(approval: Approval) {
  return (
    approval.risk === "danger" ||
    !!(approval.computer || approval.login || approval.draft || approval.windowsConsentOffer)
  );
}

async function resolveApprovalTarget(runtime: MobileRuntime, data: unknown) {
  const local = parseLocalData(data);
  if (local?.route.screen === "approval")
    return { computerId: local.computerId, approvalId: local.route.id };
  for (const computer of runtime.getSnapshot().devices) {
    const credential = await runtime.storage.secrets.get(computer.id);
    const event = credential ? openPushEvent(credential, data) : undefined;
    if (event?.approvalId) return { computerId: computer.id, approvalId: event.approvalId };
  }
  return undefined;
}

async function findPendingApproval(
  peer: MobilePeer,
  approvalId: string,
  signal: AbortSignal,
): Promise<Approval | undefined> {
  let before: string | undefined;
  for (let page = 0; page < 10; page++) {
    const rows = await peer.call(
      "approvals.pending",
      { before, limit: 100 },
      { signal, timeoutMs: 15_000 },
    );
    const found = rows.find((item) => item.id === approvalId);
    if (found) return found;
    if (rows.length < 100) return undefined;
    before = rows.at(-1)?.id;
  }
  return undefined;
}

async function removeFromCachedApprovals(
  runtime: MobileRuntime,
  computerId: string,
  approvalId: string,
) {
  const key = storeKeys.approvals(computerId);
  const existing = await runtime.storage.store
    .read(key, StoredApprovalsSchema)
    .catch(() => undefined);
  if (!existing?.some((item) => item.id === approvalId)) return;
  await runtime.storage.store
    .write(
      key,
      existing.filter((item) => item.id !== approvalId),
    )
    .catch(() => undefined);
}

/** Deduplicates concurrent foreground + background-task delivery of the same notification tap. */
const inFlightApprovals = new Map<string, Promise<ApprovalActionOutcome>>();

/**
 * Resolves an approval notification Allow / Deny button press both while the app is open and
 * headlessly when the app was swiped away.
 *
 * Security rule: dangerous approvals, special-review approvals (computer/login/draft), and
 * consent-granting approvals are NEVER auto-approved from a background / locked-screen button.
 * In headless mode they update the notification to require unlocking and opening the app; in
 * interactive foreground mode they require the same native biometric/passcode confirmation and
 * live re-read as the in-app card.
 */
export async function resolveApprovalNotificationAction(input: {
  runtime: MobileRuntime;
  data: unknown;
  actionIdentifier: string;
  notificationId?: string;
  interactive: boolean;
  language: "zh" | "en";
  openApproval?: (computerId: string, approvalId: string) => Promise<void> | void;
}): Promise<ApprovalActionOutcome> {
  const decision =
    input.actionIdentifier === APPROVAL_ALLOW_ACTION
      ? ("allow" as const)
      : input.actionIdentifier === APPROVAL_DENY_ACTION
        ? ("deny" as const)
        : undefined;
  if (!decision) return "failed";
  const target = await resolveApprovalTarget(input.runtime, input.data);
  if (!target) return "failed";
  const key = `${target.computerId}:${target.approvalId}`;
  const existing = inFlightApprovals.get(key);
  if (existing) return existing;
  const work = runApprovalAction(input, target, decision).finally(() => {
    if (inFlightApprovals.get(key) === work) inFlightApprovals.delete(key);
  });
  inFlightApprovals.set(key, work);
  return work;
}

async function runApprovalAction(
  input: {
    runtime: MobileRuntime;
    notificationId?: string;
    interactive: boolean;
    language: "zh" | "en";
    openApproval?: (computerId: string, approvalId: string) => Promise<void> | void;
  },
  target: { computerId: string; approvalId: string },
  decision: "allow" | "deny",
): Promise<ApprovalActionOutcome> {
  const t = (key: MobileKey) => (input.language === "zh" ? zh : en)[key];
  const { computerId, approvalId } = target;
  const clear = async () => {
    await dismissNotice(input.notificationId);
    await dismissNotice(noticeIdentifier(`approval:${approvalId}`));
  };
  const signal = AbortSignal.timeout(25_000);
  try {
    return await input.runtime.withBackgroundSession(computerId, signal, async (peer, s) => {
      const approval = await findPendingApproval(peer, approvalId, s);
      if (approval?.status !== "pending" || approvalDeadline(approval, Date.now()).expired) {
        await removeFromCachedApprovals(input.runtime, computerId, approvalId);
        await clear();
        if (input.interactive) input.runtime.refresh();
        return "gone";
      }
      // Special-review approvals (computer/login/draft) use dedicated RPCs, not approvals.resolve.
      if (approval.computer || approval.login || approval.draft) {
        if (input.interactive) {
          await input.openApproval?.(computerId, approvalId);
          return "needs_unlock";
        }
        await clear();
        await updateApprovalNotice({
          computerId,
          approvalId,
          title: "Pi Bot",
          body: t("approvalNotifyNeedsUnlock"),
          danger: true,
        });
        return "needs_unlock";
      }
      if (decision === "allow" && requiresUnlock(approval)) {
        if (!input.interactive) {
          // Never auto-approve dangerous or consent-granting cards from a locked/background button.
          await clear();
          await updateApprovalNotice({
            computerId,
            approvalId,
            title: "Pi Bot",
            body: t("approvalNotifyNeedsUnlock"),
            danger: true,
          });
          return "needs_unlock";
        }
        await confirmLocally(t("unlockApproval"), t("cancel"), s);
        const refreshed = await findPendingApproval(peer, approvalId, s);
        if (
          !refreshed ||
          JSON.stringify(refreshed) !== JSON.stringify(approval) ||
          approvalDeadline(refreshed, Date.now()).expired
        ) {
          await input.openApproval?.(computerId, approvalId);
          return "gone";
        }
      }
      const result = await peer.call(
        "approvals.resolve",
        {
          id: approval.id,
          decision,
          remember: false,
          ...(approval.conversationId ? { conversationId: approval.conversationId } : {}),
        },
        { signal: s, timeoutMs: 20_000 },
      );
      await removeFromCachedApprovals(input.runtime, computerId, approvalId);
      await clear();
      if (input.interactive) input.runtime.refresh();
      return result.superseded ? "superseded" : decision;
    });
  } catch (error) {
    const offline =
      error instanceof Error &&
      (error.message === "offline" || error.name === "TimeoutError" || error.name === "AbortError");
    if (!input.interactive) {
      // Keep the approval reachable from the notification shade with a plain-language reason.
      await updateApprovalNotice({
        identifier: input.notificationId,
        computerId,
        approvalId,
        title: "Pi Bot",
        body: t(offline ? "approvalNotifyOffline" : "approvalNotifyFailed"),
      }).catch(() => undefined);
    }
    return offline ? "offline" : "failed";
  }
}

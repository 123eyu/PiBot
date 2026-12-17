import {
  deliveryItemRow,
  groupExecutionText,
  type ReceiptSection,
  receiptAttention,
  receiptSections,
  receiptSummaryChips,
} from "@pibot/client-core";
import type { AgentTurnFacts } from "@pibot/external-agents-contract";
import type { createTranslator, TranslationKey } from "@pibot/i18n";
import type { RunReceipt } from "@pibot/protocol";
import { agentReceiptChips } from "./agent-receipt.ts";

type T = ReturnType<typeof createTranslator>;

export const receiptQuestions = [
  { key: "receipt.question.read", sections: ["inputs"] },
  { key: "receipt.question.did", sections: ["actions", "outputs"] },
  { key: "receipt.question.asked", sections: ["approvals"] },
  { key: "receipt.question.checked", sections: ["outcome", "delivery", "uncertain", "unverified"] },
  { key: "receipt.question.cost", sections: ["cost"] },
] as const satisfies readonly { key: TranslationKey; sections: readonly ReceiptSection["id"][] }[];

export function quietReceipt(receipt: RunReceipt) {
  const { inputs, outputs, approvals, actions, memories } = receipt;
  return (
    receipt.outcome === "done" &&
    !receipt.delivery &&
    !receipt.groupExecution &&
    !receipt.trigger &&
    !receipt.runnerDevice &&
    !receipt.projectNotesChanged &&
    !receipt.codeAnalysis &&
    !receiptAttention(receipt) &&
    !(
      inputs.files.total ||
      inputs.web.total ||
      inputs.searches.total ||
      inputs.connectors.total ||
      inputs.phone.total ||
      inputs.messages ||
      inputs.browser ||
      outputs.filesTotal ||
      outputs.attachments ||
      outputs.images ||
      approvals.asked ||
      approvals.automatic ||
      approvals.jevAutoAllowed?.count ||
      approvals.sandboxContained ||
      approvals.outsideReads ||
      approvals.sandboxUpgradeNotice ||
      approvals.nonCowWorkspace ||
      approvals.userReferenced ||
      actions.commands ||
      actions.sentDrafts ||
      actions.delegated ||
      actions.blocked ||
      actions.outsideSandbox ||
      actions.outsideSandboxCommands ||
      actions.sandboxScanBlocked ||
      receipt.childTasks.total ||
      memories?.total
    )
  );
}

export function receiptHighlight(receipt: RunReceipt, t: T) {
  const chips = receiptSummaryChips(receipt, t);
  const reason = (kind: string, text: string, tone: "warn" | "danger" = "warn") => ({
    kind,
    text,
    tone,
  });
  if (receipt.outcome !== "done" && !receipt.budgetRaise) {
    const problem = receiptSections(receipt, t)
      .find((section) => section.id === "outcome")
      ?.rows.find((row) => row.label === t("receipt.outcome.reason"))?.value;
    return reason("stopped", problem || t(`receipt.outcome.${receipt.outcome}`), "danger");
  }
  if (receipt.delivery?.status === "failed") {
    const item = receipt.delivery.items.find((item) => item.status === "fail");
    const row = item ? deliveryItemRow(item, t) : undefined;
    return reason(
      "delivery",
      row ? `${row.label} · ${row.value}` : t("receipt.chip.deliveryFailed"),
      "danger",
    );
  }
  if (receipt.uncertain?.total) return reason("uncertain", t("receipt.attentionUncertain"));
  if (receipt.budgetRaise)
    return reason(
      "budget",
      chips.find((chip) => chip.id === "budget")?.text ?? t("receipt.cost.exhausted"),
    );
  if (receipt.actions.outsideSandbox)
    return reason(
      "outside",
      t("receipt.attentionOutside", { count: receipt.actions.outsideSandbox }),
    );
  if (receipt.delivery?.status === "manual") return reason("manual", t("receipt.chip.waiting"));
  if (
    receiptAttention(receipt) ||
    (receipt.groupExecution?.kind === "plan" && receipt.groupExecution.acceptanceRelaxed)
  )
    return reason(
      "unverified",
      receipt.unverified.items[0]?.label ?? t("receipt.attentionUnverified"),
    );
  return undefined;
}

export function receiptLine(
  receipt: RunReceipt,
  t: T,
  options: {
    origin?: string;
    agent?: AgentTurnFacts;
    files: boolean;
    attachments: boolean;
    stepCount?: number;
    failedSteps?: number;
    background?: string;
  },
) {
  const chips = receiptSummaryChips(receipt, t);
  const read = [
    receipt.inputs.web.total ? t("receipt.linePages", { count: receipt.inputs.web.total }) : "",
    receipt.inputs.files.total ? t("receipt.lineFiles", { count: receipt.inputs.files.total }) : "",
  ].filter(Boolean);
  const work = [
    options.stepCount ? t("receipt.lineSteps", { count: options.stepCount }) : "",
    options.failedSteps ? t("receipt.lineFailed", { count: options.failedSteps }) : "",
    options.files && receipt.outputs.filesTotal
      ? t("receipt.chip.files", { count: receipt.outputs.filesTotal })
      : "",
    !options.attachments && receipt.outputs.attachments
      ? t("receipt.chip.delivered", { count: receipt.outputs.attachments })
      : "",
    receipt.actions.sentDrafts ? t("receipt.chip.sent", { count: receipt.actions.sentDrafts }) : "",
  ].filter(Boolean);
  const origin = [options.agent?.name, options.origin].filter(Boolean).join(" · ");
  const cost = options.agent
    ? agentReceiptChips(options.agent, t).find((chip) => chip.id === "cost")?.text
    : receipt.cost?.costUsd == null
      ? undefined
      : chips.find((chip) => chip.id === "cost")?.text;
  return [
    { key: "origin", text: origin || undefined },
    {
      key: "isolation",
      text:
        options.agent?.isolation === "unisolated"
          ? t("externalAgents.unisolated.badge")
          : undefined,
    },
    { key: "outcome", text: options.background ?? t(`receipt.outcome.${receipt.outcome}`) },
    { key: "time", text: chips.find((chip) => chip.id === "time")?.text },
    {
      key: "read",
      text: read.length
        ? t("receipt.lineRead", { items: read.join(t("tool.group.separator")) })
        : undefined,
      extra: true,
    },
    {
      key: "work",
      text: work.length
        ? work.join(t("tool.group.separator"))
        : receipt.groupExecution
          ? groupExecutionText(receipt.groupExecution, t)
          : undefined,
      extra: true,
    },
    {
      key: "outsideSandbox",
      // The highlight under this line already says it, unless something more serious took its place.
      text:
        receiptHighlight(receipt, t)?.kind === "outside"
          ? undefined
          : receipt.actions.outsideSandboxCommands
            ? t("receipt.lineOutsideCommands", { count: receipt.actions.outsideSandboxCommands })
            : receipt.actions.outsideSandbox
              ? t("receipt.chip.outsideSandbox")
              : undefined,
    },
    { key: "cost", text: cost ? t("receipt.lineApprox", { cost }) : undefined },
  ].filter((part): part is typeof part & { text: string } => !!part.text);
}

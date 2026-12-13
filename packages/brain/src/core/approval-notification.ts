import type { PolicyResult } from "@pibot/policy";
import type { Approval, KernelHostParams } from "@pibot/protocol-base";

export function canAnswerCommandNotification(approval: Approval) {
  return (
    approval.category === "run_command" &&
    approval.risk === "normal" &&
    approval.status === "pending" &&
    approval.isolation.available &&
    !approval.routineRunId &&
    !approval.editorSession &&
    !approval.pibotConfirmation &&
    !approval.windowsConsentOffer &&
    approval.directRunRemember === undefined &&
    !approval.secretUses?.length
  );
}

// A fully analyzed, isolated read across authorized workplace folders may still need one
// approval. The notice must be able to show its entire invocation and exact read scope.
export function notificationReadCommand(result: PolicyResult) {
  const analysis = result.analysis;
  const invocation = analysis?.literalCommand;
  const operand = invocation?.args[0];
  if (
    result.decision !== "ask" ||
    result.reason !== "permission_ask" ||
    result.risk !== "normal" ||
    result.secretUses?.length ||
    result.privateTargets?.length ||
    result.outsideWrites?.length ||
    !analysis?.readonly ||
    analysis.network ||
    analysis.incomplete ||
    analysis.fileRedirect ||
    analysis.inputRedirect ||
    analysis.negated ||
    analysis.warnings.length ||
    analysis.unknownOptions.length ||
    analysis.scriptFiles?.length ||
    analysis.writes.length ||
    analysis.reads.length !== 1 ||
    !invocation ||
    !/^[A-Za-z][A-Za-z0-9_.+-]{0,39}$/.test(invocation.program) ||
    invocation.args.length !== 1 ||
    !operand ||
    !/^(?:[A-Za-z]:)?\/[A-Za-z0-9._/-]{1,110}$/.test(operand) ||
    analysis.reads[0] !== operand
  )
    return undefined;
  const command = `${invocation.program} ${operand}`;
  return command === result.command ? command : undefined;
}

export function canShowNotificationActions(approval: Approval, result: PolicyResult) {
  const command = notificationReadCommand(result);
  return (
    !!command &&
    canAnswerCommandNotification(approval) &&
    approval.command === command &&
    approval.title.includes(command) &&
    approval.localized?.en.title.includes(command) &&
    approval.localized?.zh.title.includes(command)
  );
}

export function approvalNotification({
  approval,
  answerable,
  language,
}: {
  approval: Approval;
  answerable: boolean;
  language: "zh" | "en";
}): Pick<KernelHostParams["host.notify"], "title" | "body" | "answerable"> {
  const zh = language === "zh";
  return {
    title: zh ? "Pi Bot · 等你处理" : "Pi Bot · Needs your attention",
    body: answerable
      ? (approval.localized?.[language].title ?? approval.title)
      : zh
        ? "打开 Pi Bot 查看请求。"
        : "Open Pi Bot to review the request.",
    ...(answerable ? { answerable: true } : {}),
  };
}

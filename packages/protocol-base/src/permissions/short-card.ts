import type { Approval, ApprovalFact } from "./approvals.ts";

const onComputer: Record<"zh" | "en", ApprovalFact> = {
  zh: { kind: "program", label: "详情", value: "窗口里填写的内容请在电脑上看。" },
  en: { kind: "program", label: "Details", value: "What is filled in is shown on the computer." },
};

/** What is written in a window stays in this app; a card shown elsewhere says where to read it. */
function shortCard(approval: Approval): Approval {
  const { outward, localized } = approval;
  if (!outward?.fields) return approval;
  const { fields: _, ...rest } = outward;
  const zh = !localized || approval.title === localized.zh.title;
  return {
    ...approval,
    outward: rest,
    facts: [...approval.facts, onComputer[zh ? "zh" : "en"]],
    ...(localized
      ? {
          localized: {
            zh: { ...localized.zh, facts: [...localized.zh.facts, onComputer.zh] },
            en: { ...localized.en, facts: [...localized.en.facts, onComputer.en] },
          },
        }
      : {}),
  };
}

/** Every approval inside an event or an answer on its way to a phone or another program. */
export function approvalsElsewhere<T>(value: T): T {
  if (Array.isArray(value)) return value.map(approvalsElsewhere) as T;
  if (!value || typeof value !== "object") return value;
  if ("outward" in value && "toolCallId" in value) return shortCard(value as never) as T;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, approvalsElsewhere(item)]),
  ) as T;
}

export const carriesApprovals = (method: string) => /^(?:approvals?|inbox)\./.test(method);

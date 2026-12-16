export const toolFoldZh = {
  "tool.fold.completed": "已完成步骤",
  "tool.fold.summary": "{count} 个工具步骤 · {types}",
  "tool.fold.summaryOne": "{count} 个工具步骤 · {types}",
  "tool.fold.approvals": "审批结果 {count} 项",
  "tool.fold.failed": "失败 {count} 项",
  "tool.fold.denied": "拒绝 {count} 项",
  "tool.fold.blocked": "程序拦截 {count} 项",
  "tool.fold.aborted": "中止 {count} 项",
  "tool.fold.did": "做了 {count} 步",
  "tool.fold.did.one": "做了 {count} 步",
  "tool.fold.didFailed": "，{count} 步没成功",
  "tool.fold.didFailed.one": "，{count} 步没成功",
} as const;

export const toolFoldEn: { [K in keyof typeof toolFoldZh]: string } = {
  "tool.fold.completed": "Completed steps",
  "tool.fold.summary": "{count} tool steps · {types}",
  "tool.fold.summaryOne": "{count} tool step · {types}",
  "tool.fold.approvals": "Approval results: {count}",
  "tool.fold.failed": "Failed: {count}",
  "tool.fold.denied": "Denied: {count}",
  "tool.fold.blocked": "Blocked: {count}",
  "tool.fold.aborted": "Stopped: {count}",
  "tool.fold.did": "Did {count} steps",
  "tool.fold.did.one": "Did {count} step",
  "tool.fold.didFailed": ", {count} didn't work",
  "tool.fold.didFailed.one": ", {count} didn't work",
};

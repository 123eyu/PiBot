import type { ComputerExecutionRun } from "../../context.ts";

/**
 * An error after input was handed to the app. The generic "tool failed, check the path" hid a
 * form that had been sent, and the obvious next move was to send it again.
 */
export function brokenAfterDelivery(language: "zh" | "en", certain: boolean, steps = "") {
  const zh = `${certain ? "操作已经发出" : "操作可能已经发出"}，之后 Pi Bot 自己出了错。不要重做：先看一次界面，按看到的如实告诉用户；看不出结果就说发出过一次、没有看到确认，不要说已经成功`;
  const en = `${certain ? "The input was sent" : "The input may have been sent"}, then Pi Bot itself hit an error. Do not repeat it: look at the window once and tell the person what it shows; if it shows no result, say it was sent once and no confirmation was seen, never that it worked`;
  return `${language === "zh" ? zh : en}${steps}`;
}

/** The generic failure log never sees these any more; names and codes only, no screen text. */
export function noteBrokenAfter(run: ComputerExecutionRun, tool: string, error: unknown) {
  const { local, context } = run;
  local.deps.logger.warn(
    JSON.stringify({
      module: "computer",
      event: "failed_after_delivery",
      botId: context.botId,
      runId: context.runId,
      tool,
      errorName: error instanceof Error ? error.name : typeof error,
      ...(error instanceof Error && "code" in error ? { code: String(error.code) } : {}),
    }),
  );
}

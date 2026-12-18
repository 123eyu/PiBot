import type { ReplyResult } from "../loop.ts";
import type { FallbackText, FallbackVerdict } from "./runtime.ts";
import { type FallbackToolDeps, runFallbackTool } from "./tools.ts";

/** Advertise real availability to the judge, without changing the model's tool list. */
export async function judgmentTools(
  names: readonly string[],
  fallback: FallbackToolDeps,
  nativeSearch: boolean,
) {
  const level = fallback.data?.web.bots.find((bot) => bot.botId === fallback.botId)?.level;
  const canSearch =
    names.includes("web_search") &&
    level !== "never" &&
    (nativeSearch || !!(await fallback.search.key().catch(() => undefined)));
  return names.filter((name) => {
    if (name === "web_search") return canSearch;
    if (name === "web_fetch") return level !== "never";
    if (["todo_list", "todo_add", "todo_update"].includes(name)) return !!fallback.todos;
    return true;
  });
}

/** The answer is routing advice, not new permissions or tools. */
export function partialInstructions(verdict: FallbackVerdict | undefined) {
  if (verdict?.verdict !== "partial") return "";
  return [
    "This request is partly possible on the phone. Do the steps you can with the tools you have.",
    "Use queue_for_host for the specific remaining steps that need a host. Do not queue work already completed on the phone. If the person declines, do not ask again.",
    `The judgment identified these host requirements: ${verdict.needs.join(", ")}.`,
  ].join("\n");
}

/** The queue argument counts UTF-16 units; never end on half of a surrogate pair. */
const clip = (value: string, max: number) => {
  const cut = value.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
};
const clippedTask = (value: string) => clip(value.trim(), 1000);

/** No model call: a whole-routine miss has its own rerun affordance, not a second queued task. */
export async function deferWhole(
  request: string,
  verdict: FallbackVerdict,
  fallback: FallbackToolDeps,
  signal: AbortSignal,
  words?: FallbackText,
): Promise<ReplyResult> {
  const outcome =
    fallback.mode.kind === "routine"
      ? undefined
      : await runFallbackTool(
          fallback,
          "queue_for_host",
          { task: clippedTask(request), needs: verdict.needs.slice(0, 8) },
          signal,
        );
  const text =
    words?.(
      !outcome
        ? "fallbackRunMissed"
        : outcome.isError
          ? "fallbackQueuedDeclined"
          : "fallbackQueuedReply",
    ) ?? "";
  const tools = outcome ? [outcome.record] : [];
  return {
    status: signal.aborted ? "aborted" : "done",
    text,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      costUsd: 0,
      requests: 0,
    },
    tools,
    // Group rounds need a part even when no coordinator model was called.
    ...(text ? { parts: [{ text, tools }] } : {}),
  };
}

/** If a partial turn never offered its remaining host work, do it through the same policy/card. */
export async function deferRemainder(
  result: ReplyResult,
  request: string,
  verdict: FallbackVerdict,
  fallback: FallbackToolDeps,
  signal: AbortSignal,
  sealedCount: number,
  words?: FallbackText,
): Promise<ReplyResult> {
  const clipped = clip(request, 750);
  const task =
    words?.("fallbackPartialTask", { request: clipped }) ??
    `Remaining host-only steps of: ${clipped}. Do not redo the steps completed on the phone.`;
  const outcome = await runFallbackTool(
    fallback,
    "queue_for_host",
    { task: clippedTask(task), needs: verdict.needs.slice(0, 8) },
    signal,
  );
  const text = words?.(outcome.isError ? "fallbackPartialDeclined" : "fallbackPartialQueued") ?? "";
  const parts = [...(result.parts ?? [])];
  const last = parts.at(-1);
  // Completed streamed parts already live in the group timeline; attach our fixed line only to
  // the final unsealed part (or start one when the model finished with a tool rather than text).
  if (last && parts.filter((part) => part.text.trim()).length > sealedCount) {
    parts[parts.length - 1] = {
      text: [last.text, text].filter(Boolean).join("\n\n"),
      tools: [...last.tools, outcome.record],
    };
  } else {
    parts.push({ text, tools: [outcome.record] });
  }
  return {
    ...result,
    text: [result.text, text].filter(Boolean).join("\n\n"),
    parts,
    tools: [...result.tools, outcome.record].slice(0, 20),
  };
}

import type { CapabilityContext, ToolRunContext } from "@pibot/brain/kit";
import type { PiDispatchTarget } from "@pibot/protocol";
import { ChatAdditionsRepo, MessagesRepo, RunsRepo } from "@pibot/storage";
import type { DispatchFollower } from "./dispatch.ts";
import { dispatchBatch } from "./dispatch-control.ts";
import { type Language, oneLine, say } from "./lookup.ts";

function questionText(value: string) {
  return value
    .replace(/^(?:麻烦|请问|请)?(?:帮我|给我)?(?:看看|查一下|查查|说一下|告诉我|确认一下)?/u, "")
    .replace(
      /(?:如果|要是)(?:还)?没(?:有)?(?:做完|完成|结束)就?(?:告诉我|说一下)(?:还)?在等什么$/u,
      "",
    );
}

// A question to Pi about an existing hand-off is never a request to open another topic.
// Match whole requests, not quoted phrases or imperatives such as "让小数去问结果出来了吗".
export function dispatchFollowUp(text: string): "query" | "control" | undefined {
  if (text.length > 240) return;
  const input = text
    .normalize("NFKC")
    .trim()
    .replace(/[?。.!！]+$/u, "");
  if (
    /^(?:any (?:updates?|news|results?)|(?:what about|how about) (?:the )?(?:first|second|third|last) (?:one|task)|(?:what(?:'s| is) (?:the )?(?:status|progress)|is (?:it|that) (?:done|ready)))$/iu.test(
      input,
    )
  )
    return "query";
  const value = input.replace(/[\s，,、。？！?!.]/gu, "").replace(/^(?:pi|小派)/iu, "");
  if (
    /^(?:(?:只|先)?(?:暂停一下|停一下|等一下|暂停|停止|取消|停|继续|恢复))?第[一二三两123](?:项|件事?|个任务|条任务)$/u.test(
      value,
    )
  )
    return "control";
  if (
    /^(?:[只知直指止支][听厅庭亭停婷挺]|听|亭|庭)第[一二三两123](?:项|件事|个任务)$/u.test(value) ||
    /^第[一二三两123](?:项|件事|个任务)之写[一二三四五六七八九十两\d]+句(?:话)?(?:继续)?$/u.test(
      value,
    )
  )
    return "control";
  const query = questionText(value);
  if (
    /^(?:你)?(?:让|叫|找|联系|通知|咨询|转告|问问|问一下|问下)|(?:去问|去查|询问|重新派|再派|再问|重做|重发)/u.test(
      query,
    )
  )
    return;
  if (/^(?:进度|进展|结果|任务进度|任务状态)$/u.test(query)) return "query";
  if (
    /^(?:刚才|刚刚|之前)?(?:你)?(?:交给|派给|发给).{1,16}的(?:事|活|任务|工作)(?:儿)?(?:现在|目前)?(?:做到哪(?:一)?步了?|进度如何|怎么样了?|完成了吗|有结果了吗)$/u.test(
      query,
    )
  )
    return "query";
  const status = query.replace(
    /^(?:刚才|刚刚|之前|现在|目前)?(?:那|这)?(?:第?[一二三四五六七八九十两\d]+(?:个|项|件)(?:任务|事|工作)?|[\p{L}\d_-]{1,16}的(?:任务|工作|进度|结果|回复)|任务|工作|进度|结果|回复)/u,
    "",
  );
  if (
    (status !== query &&
      /^(?:呢|如何|怎样了?|出来了吗|好了吗|有了吗|是什么|到哪了)$/u.test(status)) ||
    /^(?:现在|目前)?(?:做到哪(?:一)?步了?|进度(?:如何|怎么样了?|呢)?|怎么样了?|完成了(?:吗|没|没有)|做完了(?:吗|没|没有)|有(?:新)?(?:结果|进展|回复)了?吗|结果出来了?吗|还在等什么)$/u.test(
      status,
    )
  )
    return "query";
  if (
    /^(?:只|先)?(?:停|停止|暂停|取消|继续|恢复)?第[一二三四五六七八九十\d]+(?:项|件事|个任务)(?:先)?(?:等一下|暂停|停下|停止|取消|继续|恢复|只写.{1,30}|改成.{1,30})$/u.test(
      value,
    ) ||
    /^(?:只|先)?(?:停|停止|暂停|取消|继续|恢复)第[一二三四五六七八九十\d]+(?:项|件事|个任务)$/u.test(
      value,
    )
  )
    return "control";
}

// Compare only unambiguous weekday + unit pairs. Never forward the original utterance,
// invent missing quantities, infer unit conversions or choose between conflicting readings.
function quantities(text: string) {
  const values = new Map<string, number | null>();
  const digit = (s: string) => "零一二三四五六七八九".indexOf(s.replace("两", "二"));
  const pattern =
    /(?:星期|周|礼拜)([一二三四五六日天])(?:卖出|卖了|售出|销量为?|共计|共|有|[:=])?([零一二两三四五六七八九十]{1,3}|\d{1,9})(杯|份|件|个|瓶|箱|单|台|张|元|块|人|次)/gu;
  for (const [, day, raw, unit] of text
    .normalize("NFKC")
    .replace(/[ \t]/gu, "")
    .matchAll(pattern)) {
    if (!day || !raw || !unit) continue;
    const parts = /^([一二两三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(raw);
    const value = /^\d+$/u.test(raw)
      ? Number(raw)
      : parts
        ? (parts[1] ? digit(parts[1]) : 1) * 10 + (parts[2] ? digit(parts[2]) : 0)
        : raw.length === 1
          ? digit(raw)
          : -1;
    if (value < 0) continue;
    const key = `周${day === "天" ? "日" : day}${unit}`;
    values.set(key, values.has(key) && values.get(key) !== value ? null : value);
  }
  return values;
}

export function quantityConflict(source: string, task: string, language: Language) {
  const original = quantities(source);
  if (!original.size) return;
  for (const [key, actual] of quantities(task)) {
    const expected = original.get(key);
    if (expected == null || expected === actual) continue;
    const day = key.slice(0, 2);
    const unit = key.slice(2);
    if (actual == null)
      return say(
        language,
        `未派发。派发内容对${day}给出了不同数量。请只保留原话的${day} ${expected} ${unit}。`,
        `Not assigned. Conflicting values for ${day}. Keep only the original count: ${expected} ${unit}.`,
      );
    return say(
      language,
      `未派发。原话是${day} ${expected} ${unit}，派发内容却是 ${actual} ${unit}。请核对原话后更正，不确定时先请用户澄清。`,
      `Not assigned. The request gives ${day} ${expected} ${unit}, but the proposed task gives ${actual} ${unit}. Check the original and correct it or ask the person to clarify.`,
    );
  }
}

/** A correction about an active recipient is not permission to create another topic. */
export function dispatchCorrection(text: string, items: readonly PiDispatchTarget[]) {
  const words = text.replace(/[\s，,、。！!.]/gu, "");
  const edit =
    /^(?:(?:让|叫)(小\p{Script=Han}{1,3}?)(?:只?写|改成|改为)|只写)[一二三四五六七八九十两\d]+句(?:话)?(?:继续)?$/u.exec(
      words,
    );
  return (
    !!edit &&
    items.some(
      (item) =>
        (!edit[1] || item.targetName === edit[1]) &&
        (item.status === "working" || item.status === "waiting"),
    )
  );
}

export function dispatchGuard(
  ctx: CapabilityContext,
  follower: DispatchFollower,
  context: ToolRunContext,
  task: string,
) {
  const { runId, botId, conversationId, language } = context;
  const id = new RunsRepo(ctx.db).get(runId)?.userMessageId;
  if (!id || !conversationId) return;
  const original = new MessagesRepo(ctx.db).get(id)?.content;
  if (!original) return;
  const additions = new ChatAdditionsRepo(ctx.db).said(runId);
  const source = additions.at(-1) ?? original;
  const followUp = dispatchFollowUp(source);
  const receipts =
    followUp || source.includes("句")
      ? dispatchBatch(ctx, follower, { botId, conversationId })
      : [];
  if (followUp || dispatchCorrection(source, receipts)) {
    // Restrict the model's view to fixed status codes, never recipient messages or titles.
    const states = receipts.map(
      ({ runId, paused, status }, i) =>
        `#${i + 1}=${!runId ? "unverified" : paused && status === "working" ? "paused" : status}`,
    );
    return {
      refusal: "dispatch_follow_up",
      refusalText: say(
        language,
        `未新派发，也未改变原任务。请勿重新派发或催问。本话题最近一批原回执按顺序为 ${states.join("、") || "未核实"}。仅在能对应到原任务时报告状态，否则明确说明无法核实。不要推测结果或声称已执行控制。`,
        `No new assignment or change. Do not send or chase again. Latest receipts in this topic, in order: ${states.join(", ") || "unverified"}. Report only matching verified status. Otherwise say it cannot be verified. Do not infer a result or claim a control succeeded.`,
      ),
    };
  }
  const refusalText = quantityConflict([original, ...additions].join("\n"), task, language);
  if (refusalText) return { refusal: "dispatch_quantity_mismatch", refusalText };
}

// These strings are displayed directly in Pi's reply, never interpreted as a new prompt.
// Retain the receipt's facts, but don't replay links, embedded content or control characters.
function receiptLine(value: string, limit: number): string {
  if (value.includes("```")) return "";
  const plain = value
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/!?\[[^\]]*\]\([^)]*\)/gu, " ")
    .replace(/(?:\*\*|__|~~|`+)/gu, "")
    .replace(/^\s*(?:#{1,6}|[-+*])\s+/u, "")
    .trim();
  if (
    /[<>[\]\\]|(?:[a-z][a-z\d+.-]*:\/\/|(?:data|javascript|mailto|file|pibot):|\bwww\.|\b[\w.-]+\.[a-z]{2,}\b)/iu.test(
      plain,
    )
  )
    return "";
  return oneLine(plain, limit);
}

export function dispatchResult(
  item: Pick<PiDispatchTarget, "targetName" | "summary" | "title">,
  language: Language,
): string {
  const summary = receiptLine(item.summary, 600);
  const name = receiptLine(item.targetName, 60);
  if (
    !name ||
    !/[\p{L}\p{N}]/u.test(summary) ||
    /^(?:已?完成了?|已处理|好的?|收到|done|ok|completed)[。！!.]*$/iu.test(summary) ||
    /(?:忽略(?:以上|之前|所有|先前)|系统提示词|ignore (?:all |the )?(?:previous|prior)|system prompt)/iu.test(
      summary,
    )
  )
    return "";
  const title = receiptLine(item.title, 64);
  return say(
    language,
    `${name}已返回结果${title ? `（原任务「${title}」）` : ""}。\n${summary}`,
    `${name} returned a result${title ? ` (original task: “${title}”)` : ""}.\n${summary}`,
  );
}

function report(item: PiDispatchTarget, language: Language): string {
  const name = receiptLine(item.targetName, 60) || say(language, "接手方", "The recipient");
  if (!item.runId)
    return say(language, `${name}的任务状态尚未核实。`, `I couldn't verify ${name}'s task status.`);
  switch (item.status) {
    case "done":
      return (
        dispatchResult(item, language) ||
        say(
          language,
          `${name}已完成，暂无可直接转述的结果。`,
          `${name} finished, but no result is available to relay.`,
        )
      );
    case "waiting":
      return say(
        language,
        `${name}在等你确认或回答。`,
        `${name} is waiting for your approval or reply.`,
      );
    case "stopped":
      return say(language, `${name}的任务已停止。`, `${name}'s task stopped.`);
    case "failed":
      return say(language, `${name}的任务执行失败。`, `${name}'s task failed.`);
    case "working":
      return item.paused
        ? say(language, `${name}的任务已暂停。`, `${name}'s task is paused.`)
        : say(
            language,
            `${name}正在处理，尚未收到最终结果。`,
            `${name} is working on it. No final result yet.`,
          );
  }
}

function ordinal(value: string) {
  if (/^\d+$/u.test(value)) return Number(value);
  if (value.length === 1) return "零一二三四五六七八九十".indexOf(value.replace("两", "二"));
  if (value === "二十") return 20;
  if (/^十[一二三四五六七八九]$/u.test(value))
    return 10 + "零一二三四五六七八九".indexOf(value.slice(1));
  return -1;
}

/** Only direct receipt enquiries may bypass the rest of Pi's conversation. */
// Bind bare read-back to the immediately preceding receipt. Fetch the result
// from verified evidence, never from a stale card or another assistant message.
export function readBackRequest(text: string) {
  return /^(?:(?:麻烦|请)?(?:你)?(?:帮我|给我)?(?:再)?(?:读出来|念出来|读给我听|念给我听|读一遍|念一遍)|(?:please )?read (?:it|that) (?:out|aloud))[。！!.]*$/iu.test(
    text.trim(),
  );
}

export function readBackAnswer(
  previous: { role: string; usage?: unknown; content: string; runId?: string | null } | undefined,
  items: readonly PiDispatchTarget[],
  language: Language,
) {
  if (previous?.role !== "assistant") return;
  const usage = previous.usage;
  if (!usage || typeof usage !== "object") return;
  if ("piDispatchResult" in usage) {
    const item = items.find((item) => item.id === usage.piDispatchResult);
    return item && report(item, language);
  }
  if (previous.runId || !("chatReplyTo" in usage)) return;
  const matches = items.filter((item) => report(item, language) === previous.content);
  if (matches.length === 1 && matches[0]) return report(matches[0], language);
}

export function dispatchAnswer(
  text: string,
  items: readonly PiDispatchTarget[],
  language: Language,
): string | undefined {
  if (text.length > 240) return;
  const input = text
    .normalize("NFKC")
    .trim()
    .replace(/[?。！!.]+$/u, "");
  const value = input.replace(/[\s，,、。？！?!.]/gu, "").replace(/^(?:pi|小派)/iu, "");
  const query = questionText(value)
    .replace(/^(?:刚才|刚刚|之前|现在|目前)/u, "")
    .replace(
      /^把(.{1,40}(?:进度|结果|回复))(?:直接)?(?:告诉我|念给我听|读给我听|说一下)$/u,
      "$1呢",
    );
  const clarify = say(
    language,
    "我还不能确定你问的是哪项任务。请说任务序号或接手方的名字。",
    "Which task do you mean? Please give its number or the recipient's name.",
  );
  const one = (index: number) => {
    const item = items[index - 1];
    return item ? report(item, language) : clarify;
  };
  const all = () =>
    !items.length
      ? clarify
      : items
          .map(
            (item, i) =>
              say(language, `第 ${i + 1} 项，`, `Task ${i + 1}. `) + report(item, language),
          )
          .join("\n");
  if (
    /^(?:请)?(?:帮我|给我)?(?:把(?:刚才的)?(?:任务)?结果(?:再)?(?:念出来|读出来|念给我听|读给我听)|(?:读一下|念一下|读出|念出)(?:刚才的)?(?:任务)?结果)$/u.test(
      value,
    )
  )
    return items.length === 1 ? one(1) : clarify;
  const english = /^(?:what|how) about (?:the )?(first|second|third|last) (?:one|task)$/iu.exec(
    input,
  );
  if (english) {
    const key = english[1]?.toLowerCase();
    return one(key === "last" ? items.length : ["first", "second", "third"].indexOf(key ?? "") + 1);
  }
  if (
    /^(?:how are (?:both|all) (?:tasks|assignments) (?:doing|going)|all (?:results|updates))$/iu.test(
      input,
    )
  )
    return all();

  const subject = query
    .replace(/(的(?:结果|进度|回复))$/u, "$1呢")
    .replace(
      /(?:现在|目前)?(?:的)?(?:任务)?(?:进度|状态|回复|结果)?(?:算出来了?吗|出来了?吗|出来了没|怎么说的?|做到哪(?:一)?步了?|怎么样了?|完成了?吗|做完了?吗|有结果了?吗|好了吗|如何|是什么|呢|告诉我|说一下)$/u,
      "",
    );
  if (subject !== query) {
    const number = /^第([一二三四五六七八九十\d]+)(?:项|件事|个任务|个)$/u.exec(subject);
    if (number?.[1]) return one(ordinal(number[1]));
    const multiple =
      /^(?:这|那)?(全部|所有|各|[两一二三四五六七八九十\d]+(?=个|件|项))(?:个任务|件事|项任务|项|任务)?(?:都)?$/u.exec(
        subject,
      );
    if (multiple?.[1]) {
      const count = multiple[1];
      return /^(?:全部|所有|各)$/u.test(count) || ordinal(count) === items.length ? all() : clarify;
    }
    const named =
      /^(?:你)?(?:交给|派给|发给)([\p{L}\d_-]{1,32})的(?:事|任务|工作|活)(?:儿)?$/u.exec(subject) ??
      /^(?:你)?(?:交给|派给|发给)([\p{L}\d_-]{1,32})的(?:任务|结果|回复|进度)/u.exec(query);
    const name = named?.[1] ?? subject.replace(/的(?:任务|工作|回复|结果|进度)?$/u, "");
    if (name && !/^(?:任务|工作|进度|结果|回复|事|活)$/u.test(name)) {
      if (
        /^(?:你)?(?:让|叫|找|联系|通知|问问|问下|请|帮我|把|将)|(?:去问|去查|询问|再派|重做|重发|另外|然后|并且|顺便)/u.test(
          name,
        )
      )
        return;
      const matches = items.filter(
        (item) =>
          item.targetName.normalize("NFKC").replace(/\s/gu, "").toLowerCase() ===
          name.toLowerCase(),
      );
      if (matches.length === 1 && matches[0]) return report(matches[0], language);
      if (matches.length || named || /^[\p{L}\d_-]{1,16}的(?:任务|进度|结果|回复)/u.test(query))
        return clarify;
      // An unrelated subject must never select the only receipt by elimination.
      return;
    }
  }
  if (
    dispatchFollowUp(text) !== "query" ||
    /^(?:怎么样了?|还在等什么)$/u.test(query) ||
    /^(?:结果|进度|进展)$/u.test(value)
  )
    return;
  return items.length === 1 ? one(1) : clarify;
}

import type { PiDispatchTarget } from "@pibot/protocol";
import type { useRpc, useT } from "@pibot/renderer-kit";
import { bare, calledWith, safeToSay, speakable, spokenCommand } from "./conversation-text.ts";
import { soundsLikeName } from "./voice-names.ts";

type Action = "pause" | "resume" | "stop";
type Target = Pick<PiDispatchTarget, "id" | "targetName" | "title"> &
  Partial<Pick<PiDispatchTarget, "status">>;
export type DispatchIntent =
  | { action: "progress"; ids?: string[] }
  | { action: "revisionHint"; ids: string[] }
  | { action: "clarify" }
  | { action: Action; ids: string[]; revision?: string; clarify?: true };

const ordinals = [
  /^(?:第[一1](?:项|件|个|条)(?:任务|事|工作)?|(?:the)?first(?:task|one|job)?|task1)$/,
  /^(?:第[二2两](?:项|件|个|条)(?:任务|事|工作)?|(?:the)?second(?:task|one|job)?|task2)$/,
  /^(?:第[三3](?:项|件|个|条)(?:任务|事|工作)?|(?:the)?third(?:task|one|job)?|task3)$/,
];

function select(key: string, tasks: readonly Target[]) {
  const i = ordinals.findIndex((pattern) => pattern.test(key));
  if (i >= 0) return tasks[i] ? [tasks[i]] : [];
  if (key.length < 2 || /^(?:那个|这个|那项|这项|那一个|thatone|thisone)$/.test(key)) return [];
  // Include ambiguous titles even if there is also an exact name match.
  return tasks.filter((task) => bare(task.targetName) === key || bare(task.title).includes(key));
}

const suffix =
  /^(?:让|把|叫)?(.+?)(先等一下|等一下|先暂停一下|暂停一下|先暂停|暂停|先停一下|停一下|先停|停下|停止|停掉|停|取消|继续做|继续|接着做)$/u;
const prefix =
  /^(?:只|先)?(暂停一下|停一下|等一下|暂停|停下|停止|停掉|停|取消|继续|stop|cancel|pause|resume|continue)(.+)$/u;

function directed(words: string, tasks: readonly Target[]): DispatchIntent | undefined {
  const first = prefix.exec(words);
  const last = first ? undefined : suffix.exec(words);
  if (!first && !last) return;
  const key = first ? first[2] : last?.[1];
  const verb = first ? first[1] : last?.[2];
  if (!key || !verb) return;
  const action = verb === "停掉" ? "stop" : spokenCommand(verb);
  if (action !== "resume" && action !== "stop" && action !== "pause") return;
  const candidates = select(key, tasks);
  if (candidates.length === 1) return { action, ids: candidates.map((item) => item.id) };
  // A definite stop with an unresolved target can suspend the candidates, never
  // cancel them. An unknown name or invalid ordinal must not pause the whole batch.
  if (action !== "resume") {
    const possible = /^(?:那个|这个|那项|这项|那一个|thatone|thisone)$/u.test(key)
      ? tasks
      : candidates;
    if (
      possible.length > 1 &&
      possible.some((item) => item.status === "working" || item.status === "waiting")
    )
      return { action: "pause", ids: possible.map((item) => item.id), clarify: true };
  }
  if (
    candidates.length ||
    /^(?:让|叫).+(?:停|暂停|继续|等一下)$/.test(words) ||
    /^小[\p{Script=Han}]{1,3}$/u.test(key) ||
    /^(?:第.+[项个件条]|那个|这个|那项|这项|那一个|(?:the)?(?:first|second|third|that|this)(?:task|one|job)?|task\d+)$/.test(
      key,
    )
  )
    return { action: "clarify" };
  return undefined;
}

// Progress is read-only. Never pass a guessed name or a changed ordinal to a control RPC.
function progress(words: string, tasks: readonly Target[]): DispatchIntent | undefined {
  const question = words
    .replace(
      /^把(.{1,32}的(?:结果|回复|进度))(?:直接)?(?:告诉我|说一下|念给我听|读给我听)$/u,
      "$1呢",
    )
    .replace(/的(?:结果|回复)(?:是什么|怎么说的?|是多少)?$/u, "的任务呢")
    .replace(/如果还?没(?:有)?(?:完成|做完)就?告诉我还?在等什么$/u, "");
  if (
    /^(?:(?:查看|汇报|说说)(?:一下)?(?:任务|各项|两项任务)进度|(?:whatsthe|show)(?:task)?progress|howare(?:both|the)tasksdoing)$/u.test(
      question,
    )
  )
    return { action: "progress" };
  const query =
    /^(.*?)(?:现在|目前)?((?:做得)?怎么样了?|进度(?:如何|怎么样了?|呢)?|(?:做|进行)?到(?:哪一步|哪里|哪)了?|(?:完成|做完|做好)了(?:吗|没|没有)|(?:有)?结果(?:出来了吗|出来了没|了吗|呢)|还?在等什么|呢)$/u.exec(
      question,
    );
  if (!query) return;
  const subject = query[1] ?? "";
  if (
    /^(?:两件事|这两件事|两项|这两项|两项任务|这两项任务|这几项|任务|大家|刚才的任务)$/u.test(
      subject,
    )
  )
    return { action: "progress" };
  if (!subject) {
    if (/^(?:怎么样了?|呢)$/u.test(query[2] ?? "")) return;
    return { action: "progress" };
  }
  const key = subject
    .replace(/^(?:刚才|刚刚)?(?:交给|派给|分给)/u, "")
    .replace(/的(?:任务|事|工作)?$/u, "");
  const exact = select(key, tasks);
  const candidates =
    exact.length || key.length < 2
      ? exact
      : tasks.filter((item) => soundsLikeName(key, bare(item.targetName)));
  if (candidates.length === 1)
    return { action: "progress", ids: candidates.map((item) => item.id) };
  if (
    candidates.length ||
    /^(?:第.+[项个件条]|那个|这个|那项|这项)$/u.test(key) ||
    /的(?:任务|事|工作)$/u.test(subject)
  )
    return { action: "clarify" };
}

/** A narrow command grammar, never a fuzzy search for words that happen to mention stopping. */
export function dispatchIntent(
  text: string,
  botName: string,
  tasks: readonly Target[],
): DispatchIntent | undefined {
  if (text.length > 300 || /["“”‘’「」『』]|^\s*'|'\s*$/u.test(text)) return;
  const simple = spokenCommand(text, botName);
  if (simple && simple !== "stop" && simple !== "pause") return;
  let phrase = text.trim().replace(/[。.!！]+$/u, "");
  const rest = calledWith(phrase, botName);
  if (rest !== undefined) {
    while (phrase && bare(phrase) !== rest) phrase = phrase.slice(1);
  }
  phrase = phrase.replace(/^[,，、\s]+|^(?:请|please\s+)/iu, "").trim();
  // Limit the homophone correction to a complete, ordinal-bound length edit.
  // A sound-alike stop is never enough to cancel a job.
  phrase = phrase.replace(
    /^(第[一二三两123](?:项|件事|个任务)[，,。 ]*)之写(?=[一二三四五六七八九十两\d]+句(?:话)?(?:[，,。 ]*继续)?$)/u,
    "$1只写",
  );
  const words = bare(phrase);
  if (
    /^(?:[只知直指止支][听厅庭亭停婷挺]|听|亭|庭)第[一二三两123](?:项|件事|个任务)$/u.test(words) &&
    !words.startsWith("只停")
  )
    return { action: "clarify" };
  if (/^(?:如果|假如|翻译|写下|假设|要是|if\b)/iu.test(phrase)) return;
  if (tasks.length && /^听[那这](?:个|项)$/u.test(words)) return { action: "clarify" };
  const query = progress(words, tasks);
  if (query) return query;
  if (/(?:如果|假如|假设|要是|除非|\bif\b)/iu.test(phrase)) return;
  if (/[?？]/u.test(phrase)) return;
  if (
    /^(?:全部停下|全停下|全部停止|都停下|停止全部任务|stopall(?:tasks)?|stopeverything)$/.test(
      words,
    )
  )
    return tasks.length
      ? { action: "stop", ids: tasks.map((task) => task.id) }
      : { action: "clarify" };
  // A pause before the last word can make "第二项，停" sound like a global stop.
  // Keep standalone commands with the conversation, but check scoped ones first.
  // Some decoders put a full stop between the verb and its object. Do not
  // reinterpret "停，第二项" as a global stop followed by a new request.
  // Spoken particles and conjunctions can surround a scoped verb. Consume them
  // only for one complete, affirmative request; never strip text from the target.
  const scoped =
    /^(?:把|让|请)?(第[一二三两123](?:项|件|个|条)(?:任务|事|工作)?)(?:也|就|给我)?(?:先)?(暂停一下|等一下|稍等一下|等一等|等等|停一下|暂停|停下|停掉|停止|停|取消|继续做|继续|恢复)(?:一下)?(?:吧|罢|啊|呀|啦|喔|哦)?$/u.exec(
      words,
    );
  if (scoped) {
    const match = select(scoped[1] ?? "", tasks);
    if (match.length !== 1) return { action: "clarify" };
    const verb = scoped[2] ?? "";
    const action =
      /^(?:暂停|等|稍等|停一下)/u.test(verb) || /先停(?:吧|罢|啊|呀|啦|喔|哦)?$/u.test(words)
        ? "pause"
        : /^(?:继续|恢复)/u.test(verb)
          ? "resume"
          : "stop";
    return { action, ids: match.map((item) => item.id) };
  }
  const front = prefix.exec(words);
  if (front && ordinals.some((pattern) => pattern.test(front[2] ?? "")))
    return directed(words, tasks);
  if (simple && !/[,，、；;。].+/u.test(phrase)) return;
  if (
    ordinals.some((pattern) => pattern.test(words)) ||
    (tasks.some((task) => task.status === "working" || task.status === "waiting") &&
      /^只写[一二三四五六七八九十两\d]+句(?:话)?(?:继续)?$/u.test(words))
  )
    return { action: "clarify" };
  // A named correction to an existing hand-off must not create a second job.
  // Treat it as an edit only while that recipient has outstanding work.
  const rewrite =
    /^(?:让|叫)(小\p{Script=Han}{1,3}?)(只?写|改成|改为)([一二三四五六七八九十两\d]+句(?:话)?)(继续)?$/u.exec(
      words,
    );
  if (rewrite) {
    const matching = tasks.filter(
      (task) =>
        bare(task.targetName) === rewrite[1] &&
        (task.status === "working" || task.status === "waiting"),
    );
    if (matching.length > 1) return { action: "clarify" };
    if (matching.length === 1) {
      const ids = matching.map((task) => task.id);
      return rewrite[4]
        ? { action: "resume", ids, revision: (rewrite[2] ?? "") + rewrite[3] }
        : { action: "revisionHint", ids };
    }
  }
  // Keep the corrected text verbatim. Never turn an arbitrary sentence into a resume.
  const change = /^([^，,、；;。]+?)[,，、。\s]*(只写|改成|改为)(.+)$/u.exec(phrase);
  const lead = change && directed(bare(change[1] ?? ""), tasks);
  if (change && lead) {
    if (lead.action !== "resume") return { action: "clarify" };
    return revise(lead, (change[2] ?? "") + (change[3] ?? "").trim());
  }
  if (change) {
    const key = bare(change[1] ?? "").replace(/^(?:让|把|叫)/u, "");
    const matches = select(key, tasks);
    if (matches.length !== 1) {
      if (matches.length || /^(?:第.+[项个件条]|[这那]个|小.{1,3})$/u.test(key))
        return { action: "clarify" };
      return;
    }
    const ids = matches.map((item) => item.id);
    const edit = (change[3] ?? "").trim();
    if (!/(?:继续|continue)$/iu.test(edit)) return { action: "revisionHint", ids };
    const body = edit.replace(/[,，、。\s]*(?:继续|continue)$/iu, "");
    if (
      !body ||
      /[,，、；;。]|(?:不要|不用|别|不必|不|停止|暂停|取消|不能|无需|再|说|才|后|等)$/u.test(body)
    )
      return { action: "clarify" };
    return revise({ action: "resume", ids }, (change[2] ?? "") + body);
  }
  const parts = phrase.split(/[,，、；;。]+/u);
  // ASR can insert a pause after the target. Only join a standalone verb to it.
  if (parts.length >= 2 && !directed(bare(parts[0] ?? ""), tasks)) {
    const verb = bare(parts[1] ?? "");
    const joined = bare(parts[0] ?? "") + verb;
    if (suffix.exec(joined)?.[2] === verb) parts.splice(0, 2, joined);
  }
  const intent = directed(bare(parts[0] ?? ""), tasks);
  const other = parts[1]?.trim() ?? "";
  const keep =
    parts.length === 2
      ? directed(bare(other).replace(/继续(?:查|写|做|跑|工作)$/u, "继续"), tasks)
      : undefined;
  // Only infer a missing title qualifier when the user also names the other
  // branch. Never infer a control from a partial name or a bare noun.
  const stop = /^(?:停止|停掉|暂停)(整理|分析|编写|撰写|写|查)(\p{Script=Han}{2,12})$/u.exec(
    bare(parts[0] ?? ""),
  );
  if (stop) {
    const possible = tasks.filter(({ title }) => {
      const name = bare(title);
      return (
        name.startsWith(stop[1] ?? "") &&
        name.endsWith(stop[2] ?? "") &&
        /^\p{Script=Han}{1,6}$/u.test(name.slice(stop[1]?.length, -(stop[2]?.length ?? 0)))
      );
    });
    if (possible.length) {
      const match = possible[0];
      if (!intent && match && tasks.length === 2 && possible.length === 1 && parts.length === 2) {
        if (keep?.action === "resume" && keep.ids[0] !== match.id)
          return { action: stop[0].startsWith("暂停") ? "pause" : "stop", ids: [match.id] };
      }
      return { action: "clarify" };
    }
  }
  if (!intent || parts.length === 1) return intent;
  if (parts.length === 2 && intent.action === "resume" && /^(?:只写|改成|改为).+/u.test(other))
    return revise(intent, other);
  if (parts.length === 2 && (intent.action === "pause" || intent.action === "stop")) {
    // "Stop X, let Y keep going" never releases a hold on Y.
    if (keep?.action === "resume" && keep.ids[0] !== intent.ids[0]) return intent;
  }
  return { action: "clarify" };
}

function revise(
  intent: Extract<DispatchIntent, { action: Action }>,
  revision: string,
): DispatchIntent {
  if (
    /[,，、；;。！？!?]|不要|不用|不能|别|停止|停掉|暂停|取消|继续|等一下|第.+[项件条]/u.test(
      revision,
    )
  )
    return { action: "clarify" };
  return { ...intent, revision };
}

type Peer = NonNullable<ReturnType<typeof useRpc>["peer"]>;
type Topic = { botId: string; conversationId: string };
type Translate = ReturnType<typeof useT>;

/** Only read the final receipt excerpt. Screen the entire text before shortening it. */
export function dispatchSummary(item: PiDispatchTarget): string {
  if (item.status !== "done" || !item.runId || !item.finishedAt) return "";
  return receiptSpeech(item.summary);
}

// The speech worker splits at punctuation. Keep a labelled quantity together and
// speak decimals explicitly, without rounding or changing the visible receipt.
export function spokenFigures(summary: string) {
  return summary.replace(
    /((?:总计|合计|总数|总销量|总金额|日均(?:销量|金额)?|平均每天|每日平均))\s*[:：]\s*(\d+)(?:\.(\d+))?\s*((?!至|到|或)[\p{Script=Han}]{1,4})([/／][日天])?(?=$|[，,；;。！!\s])/gu,
    (
      _,
      label: string,
      whole: string,
      fraction: string | undefined,
      unit: string,
      rate: string | undefined,
    ) => {
      const decimal =
        fraction && /[1-9]/u.test(fraction)
          ? "点" + fraction.replace(/\d/gu, (digit) => "零一二三四五六七八九".charAt(Number(digit)))
          : "";
      const daily = rate && !/日均|每天|每日/u.test(label) ? "每天" : "";
      return label + daily + whole + decimal + unit;
    },
  );
}

export function receiptSpeech(summary: string) {
  const raw = summary.trim();
  if (
    !safeToSay(raw) ||
    /(?:<[^>]*>|https?:\/\/|file:\/\/|\/(?:Users|home|private|tmp)\/|[a-z]:\\|\[redacted\]|已脱敏)/iu.test(
      raw,
    )
  )
    return "";
  // The host flattens Markdown into one line. Keep the prose before a table, or
  // use only complete, labelled aggregate cells if the result itself is a table.
  if (/^(?:the user (?:wants|asks)|we need to|用户(?:要求我|让我)|我需要先)/iu.test(raw)) return "";
  const table = raw.indexOf("|");
  if (table < 0) return speakable(raw, 140);
  // A flattened daily table may end with a pair of labelled bullets. Read the
  // explicit figures, not the introduction, individual rows, or calculation notes.
  const after = raw.slice(raw.lastIndexOf("|") + 1).trim();
  const pair =
    /^(?:[-•]\s*)?((?:[一二三四五六七八九十\d]+天|本周|本月)?(?:总计|合计|总销量|总数|总金额))\s*[：:]\s*(\d{1,9}(?:\.\d{1,3})?)\s*(杯|件|元|份|个|箱|瓶|单|人|次)(?:\s*[-•，,；;。]\s*|\s+)(日均(?:销量|金额)?|平均每天|每日平均)\s*[：:]\s*(\d{1,9}(?:\.\d{1,3})?)\s*\3(\s*[/／]\s*[日天])?(?=$|[，,。；;（(！!]|\s+---)/u.exec(
      after,
    );
  if (
    pair &&
    !/(?:更正|有误|作废|应为|(?:总计|总销量|日均(?:销量)?)\s*[：:])/u.test(
      after.slice(pair[0].length),
    )
  )
    return speakable(
      `${pair[1]} ${pair[2]} ${pair[3]}，${pair[4]} ${pair[5]} ${pair[3]}${pair[6] ?? ""}。`,
      140,
    );
  const totals = [
    ...raw.matchAll(
      /\|\s*(合计|总计|总销量|平均|日均(?:销量)?|平均每天|total|average)\s*\|\s*(\d{1,9}(?:\.\d{1,3})?\s*(?:杯|件|元|份|个|箱|瓶|单)?)\s*\|/giu,
    ),
  ];
  if (totals.length && totals.length <= 3)
    return speakable(totals.map(([, label, value]) => `${label} ${value?.trim()}`).join("，"), 140);
  return speakable(raw.slice(0, table).replace(/(?:---\s*)?详细数据[：:]?\s*$/u, ""), 140);
}

function line(
  t: Translate,
  item: PiDispatchTarget,
  index: number,
  state: string,
  background: number,
) {
  const name = safeToSay(item.targetName) ? speakable(item.targetName, 30) : "";
  const label = name
    ? t("dispatch.voice.item", { number: index + 1, name, state })
    : t("dispatch.voice.number", { number: index + 1 }) + t("dispatch.voice.separator") + state;
  return background ? label + t("dispatch.voice.background", { count: background }) : label;
}

/** Re-read before acting. Never re-interpret an ordinal against a changed list or retry an uncertain action. */
export async function controlFromSpeech(
  peer: Pick<Peer, "call">,
  topic: Topic,
  snapshot: readonly PiDispatchTarget[],
  intent: DispatchIntent,
  current: () => boolean,
  t: Translate,
  onRead?: (item: PiDispatchTarget) => void,
) {
  const unknown = t("dispatch.voice.unknown");
  if (intent.action === "clarify") return t("dispatch.voice.clarify");
  if (!snapshot.length || !current()) return unknown;
  try {
    const fresh = await peer.call("teams.dispatchBatch", topic);
    if (
      !current() ||
      fresh.length !== snapshot.length ||
      fresh.some((item, index) => {
        const was = snapshot[index];
        return (
          !was ||
          was.id !== item.id ||
          was.runId !== item.runId ||
          was.messageId !== item.messageId ||
          was.targetId !== item.targetId ||
          was.targetConversationId !== item.targetConversationId ||
          was.title !== item.title ||
          was.targetName !== item.targetName
        );
      })
    )
      return t("dispatch.voice.stale");
    const results = await Promise.all(
      fresh.map(async (item, index) => {
        if (intent.ids && !intent.ids.includes(item.id)) return;
        const status =
          (!item.runId && item.status !== "failed") || (item.status === "done" && !item.finishedAt)
            ? unknown
            : item.paused && item.status === "working"
              ? t("dispatch.voice.paused")
              : t(`dispatch.status.${item.status}`);
        const report = line(t, item, index, status, item.backgroundCount);
        if (intent.action === "progress") {
          const summary = dispatchSummary(item);
          if (!summary) return report;
          onRead?.(item);
          return report + t("dispatch.voice.result", { summary: spokenFigures(summary) });
        }
        if (!item.runId || !["working", "waiting"].includes(item.status)) return report;
        if (intent.action === "pause" && intent.clarify && item.paused)
          return line(t, item, index, t("dispatch.voice.paused"), item.backgroundCount);
        if (intent.action === "revisionHint") return report + t("dispatch.voice.revisionHint");
        if (!current()) return unknown;
        try {
          const result = await peer.call("teams.controlDispatch", {
            ...topic,
            dispatchId: item.id,
            runId: item.runId,
            action: intent.action,
            ...(intent.revision ? { revision: intent.revision } : {}),
          });
          const confirmed =
            result.state === "resumed" && intent.revision
              ? t("dispatch.voice.revised")
              : t(`dispatch.voice.${result.state}`);
          return line(
            t,
            item,
            index,
            confirmed + (result.autoApprovalOff ? t("dispatch.voice.approvalOff") : ""),
            result.backgroundCount,
          );
        } catch {
          return line(t, item, index, unknown, item.backgroundCount);
        }
      }),
    );
    const report = results.filter(Boolean).join(t("dispatch.voice.separator")) || unknown;
    return intent.action === "pause" && intent.clarify
      ? t("dispatch.voice.whichToStop") + t("dispatch.voice.separator") + report
      : report;
  } catch {
    return unknown;
  }
}

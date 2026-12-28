import type { PiDispatchTarget } from "@pibot/protocol";
import type { useRpc, useT } from "@pibot/renderer-kit";
import { bare, calledWith, spokenCommand } from "./conversation-text.ts";

type Action = "pause" | "resume" | "stop";
type Target = Pick<PiDispatchTarget, "id" | "targetName" | "title">;
export type DispatchIntent =
  | { action: "progress" }
  | { action: "clarify" }
  | { action: Action; ids: string[]; revision?: string };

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
  /^(?:让|把|叫)?(.+?)(先等一下|等一下|先暂停一下|暂停一下|暂停|先停一下|停一下|停下|停止|停掉|停|继续做|继续|接着做)$/u;
const prefix =
  /^(?:只|先)?(暂停|停下|停止|停掉|停|取消|继续|stop|cancel|pause|resume|continue)(.+)$/u;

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
  if (
    candidates.length ||
    /^(?:让|叫).+(?:停|暂停|继续|等一下)$/.test(words) ||
    /^(?:第.+[项个件条]|那个|这个|那项|这项|那一个|(?:the)?(?:first|second|third|that|this)(?:task|one|job)?|task\d+)$/.test(
      key,
    )
  )
    return { action: "clarify" };
  return undefined;
}

/** A narrow command grammar, never a fuzzy search for words that happen to mention stopping. */
export function dispatchIntent(
  text: string,
  botName: string,
  tasks: readonly Target[],
): DispatchIntent | undefined {
  if (text.length > 300 || /["“”「」『』]|^(?:如果|假如|翻译|写下|假设|if\b)/iu.test(text.trim()))
    return;
  const simple = spokenCommand(text, botName);
  if (simple && simple !== "stop") return;
  let phrase = text.trim().replace(/[。.!！]+$/u, "");
  const rest = calledWith(phrase, botName);
  if (rest !== undefined) {
    while (phrase && bare(phrase) !== rest) phrase = phrase.slice(1);
  }
  phrase = phrase.replace(/^[,，、\s]+|^(?:请|please\s+)/iu, "").trim();
  const words = bare(phrase);
  if (
    /^(?:(?:两件事|这两件事|这两项|两项任务|这几项|任务|大家)(?:现在)?(?:做得)?(?:怎么样了?|进度如何|到哪了|完成了吗)|(?:查看|汇报|说说)(?:一下)?(?:任务|各项|两项任务)进度|(?:whatsthe|show)(?:task)?progress|howare(?:both|the)tasksdoing)$/.test(
      words,
    )
  )
    return { action: "progress" };
  if (/[?？]/u.test(phrase)) return;
  if (
    /^(?:全部停下|全停下|全部停止|都停下|停止全部任务|stopall(?:tasks)?|stopeverything)$/.test(
      words,
    )
  )
    return tasks.length
      ? { action: "stop", ids: tasks.map((task) => task.id) }
      : { action: "clarify" };
  if (simple) return;
  // Keep the corrected text verbatim. Never turn an arbitrary sentence into a resume.
  const change = /^(.+?)(只写.+|改成.+|改为.+)[,，、\s]*继续$/u.exec(phrase);
  if (change) {
    const intent = directed(`${bare(change[1] ?? "")}继续`, tasks);
    if (intent?.action === "resume")
      return { ...intent, revision: change[2]?.replace(/[,，、\s]+$/u, "") ?? "" };
    return intent;
  }
  const parts = phrase.split(/[,，、；;]+/u);
  const intent = directed(bare(parts[0] ?? ""), tasks);
  if (!intent || parts.length === 1) return intent;
  const other = parts[1]?.trim() ?? "";
  if (parts.length === 2 && intent.action === "resume" && /^(?:只写|改成|改为).+/u.test(other))
    return { ...intent, revision: other };
  if (parts.length === 2 && (intent.action === "pause" || intent.action === "stop")) {
    const keep = directed(bare(other).replace(/继续(?:查|写|做|跑|工作)$/u, "继续"), tasks);
    // "Stop X, let Y keep going" never releases a hold on Y.
    if (keep?.action === "resume" && keep.ids[0] !== intent.ids[0]) return intent;
  }
  return { action: "clarify" };
}

type Peer = NonNullable<ReturnType<typeof useRpc>["peer"]>;
type Topic = { botId: string; conversationId: string };
type Translate = ReturnType<typeof useT>;

function line(
  t: Translate,
  item: PiDispatchTarget,
  index: number,
  state: string,
  background: number,
) {
  const label = t("dispatch.voice.item", {
    number: index + 1,
    name: item.targetName.slice(0, 30),
    state,
  });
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
          was.title !== item.title ||
          was.targetName !== item.targetName
        );
      })
    )
      return t("dispatch.voice.stale");
    const results = await Promise.all(
      fresh.map(async (item, index) => {
        if (intent.action !== "progress" && !intent.ids.includes(item.id)) return;
        const status =
          !item.runId && item.status !== "failed"
            ? unknown
            : item.paused && item.status === "working"
              ? t("dispatch.voice.paused")
              : t(`dispatch.status.${item.status}`);
        if (
          intent.action === "progress" ||
          !item.runId ||
          !["working", "waiting"].includes(item.status)
        )
          return line(t, item, index, status, item.backgroundCount);
        if (!current()) return unknown;
        try {
          const result = await peer.call("teams.controlDispatch", {
            ...topic,
            dispatchId: item.id,
            runId: item.runId,
            action: intent.action,
            ...(intent.revision ? { revision: intent.revision } : {}),
          });
          return line(t, item, index, t(`dispatch.voice.${result.state}`), result.backgroundCount);
        } catch {
          return line(t, item, index, unknown, item.backgroundCount);
        }
      }),
    );
    return results.filter(Boolean).join(t("dispatch.voice.separator")) || unknown;
  } catch {
    return unknown;
  }
}

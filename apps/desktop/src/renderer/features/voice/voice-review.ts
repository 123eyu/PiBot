import { safeToSay } from "./conversation-text.ts";

import { confirmName, soundsLikeName } from "./voice-names.ts";

type BotRef = { id: string; name: string };
type Review = { draft: string; question: string };
const verb = /(?:交给|派给|分给|委托给?|安排给|让|请)(?=[\p{L}\d])/gu;
const compact = (s: string) => s.replace(/[\s，,：:。！!、；;]/gu, "");
const explicit = /(?:交给|派给|分给|委托给?|安排给)/u;
const outside =
  /(?:发送|发布|外发|删除|覆盖|上传|付款|支付|转账|授权|允许|批准|执行命令|下单|购买|分享|提交|[a-z]+:\/\/)/giu;
const restrictions =
  /(?:不(?:要|能|许|得|用|准|可|必|需要)?|禁止|无需|仅限|只允许|别|勿|暂缓|切勿|严禁|先别|不能)[^，。！；,;!]{1,36}/gu;
const numbers =
  /(?:\d+(?:\.\d+)?|[零一二三四五六七八九十百千万亿两]+)(?:个|条|天|周|月|年|篇|份|版|次|项|件|段|句|字|张|页|组|套|杯|元|块|人|点|号|小时|分钟|%|％)?/gu;
const risky = (s: string) => !safeToSay(s) || /https?:|file:|[<>]|(?!\n)\p{Cc}/iu.test(s);
const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
function targets(text: string, names: string[]) {
  const source = text.replace(/请(?=让|把|将|交给|派给|分给|委托)/gu, "").replace(/\s+/gu, "");
  return [...source.matchAll(verb)]
    .map((m) => {
      const rest = source.slice(m.index + m[0].length);
      const exact = names.filter((name) => name && rest.startsWith(name.replace(/\s+/gu, "")));
      return { verb: m[0], name: exact.length === 1 ? exact[0] : undefined, rest };
    })
    .filter(
      ({ verb, name, rest }) => name || explicit.test(verb) || /^小\p{Script=Han}/u.test(rest),
    );
}
// Only replace a recipient immediately after a delegation verb. Do not change
// matching words in task descriptions, or choose among homophones.
export function rosterDraft(text: string, names: string[]) {
  return text.replace(
    /(?:交给|派给|分给|委托给?|安排给|让|请)\s*[\p{Script=Han}]+/gu,
    (segment) => {
      const prefix = /^(?:交给|派给|分给|委托给?|安排给|让|请)\s*/u.exec(segment)?.[0];
      if (!prefix) return segment;
      const rest = segment.slice(prefix.length);
      if (names.some((n) => rest.startsWith(n))) return segment;
      const matches = names.filter(
        (n) => n.length >= 2 && soundsLikeName(rest.slice(0, n.length), n),
      );
      const only = matches[0];
      return matches.length === 1 && only ? prefix + only + rest.slice(only.length) : segment;
    },
  );
}

export function voiceDelegation(s: string) {
  if (
    /(?:复述|引用|重复|翻译|举例|不要执行|不要派发|假如|如果|转述|进度|怎么样了|做到哪|["“”「」])/u.test(
      s,
    )
  )
    return false;
  return (
    explicit.test(s) || ((s.match(verb)?.length ?? 0) >= 2 && /第[一二三123]|分别|同时/u.test(s))
  );
}
// A role request leaves selection to Pi. Only exempt whole, generic slots, never
// a named or mixed batch, or a role followed by a possibly misheard name.
const genericRole =
  /^(?:最|比较|更)?(?:合适|适合|匹配|擅长这类工作)的(?:助手|助理|同事|成员|智能体|bots?|agents?)(?:去做|来做|处理|完成)?(?=$|[，,。.!！；;、])/iu;
export function needsVoiceReview(s: string, names: string[]) {
  if (!voiceDelegation(s)) return false;
  const list = targets(s, names);
  if (list.length && list.every(({ name, rest }) => !name && genericRole.test(rest))) return false;
  return (
    list.length >= 2 ||
    (list.length > 0 && /第[二三23](?:件|项|个)|分别/u.test(s)) ||
    (list.length === 1 && !list[0]?.name && explicit.test(s))
  );
}

export const voiceYes = (text: string) =>
  confirmName(text) ||
  /^(?:对|对的|是的|没错|确认|确认发送|(?:不用改了?|不改了?|无需修改)[，,、 ]*直接(?:发(?:送)?|派发)(?:吧)?|直接(?:发(?:送)?|派发)(?:吧)?|可以派发|发吧|对[，, ]*(?:发吧|发送|派发)|确认派发|按这个派发|就按这个派发|按这个安排派发)[。！!\s]*$/u.test(
    text.trim(),
  );
export const voiceNo = (text: string) =>
  /^(?:不对|不是|不行|取消派发|不要派发|不用了|算了|不发了|取消这次派发)[。！!\s]*$/u.test(
    text.trim(),
  );
export const rosterKey = (bots: BotRef[]) =>
  JSON.stringify(
    bots.map((b) => [b.id, b.name]).sort(([a], [b]) => (a ?? "").localeCompare(b ?? "")),
  );
export function reviewCandidate(
  source: string,
  amendment: string,
  review: Review,
  names: string[],
) {
  const { draft, question } = review;
  if (
    risky(source) ||
    risky(amendment) ||
    risky(draft) ||
    risky(question) ||
    draft.length > Math.min(800, source.length * 2 + amendment.length + 20)
  )
    return;
  const before = targets(source, names),
    after = targets(draft, names);
  if (
    !before.length ||
    before.length !== after.length ||
    after.some((item, i) => !item.name || (before[i]?.name && item.name !== before[i]?.name))
  )
    return;
  // The model can propose wording, never new authorities or weaker restrictions.
  if (
    !same(source.match(outside) ?? [], draft.match(outside) ?? []) ||
    ![...(source.match(restrictions) ?? []), ...(amendment.match(restrictions) ?? [])].every(
      (clause) => compact(draft).includes(compact(clause)),
    )
  )
    return;
  // No inferred quantity is confirmable. A number must have been spoken, including on revision.
  const quantities = (s: string): string[] =>
    s.replace(/第([一二三四五六七八九十\d]+)(?:件事?|项|个任务)/gu, "第$1项").match(numbers) ?? [];
  const original = quantities(source),
    change = quantities(amendment),
    next = quantities(draft);
  if (!amendment && !same(original, next)) return;
  if (amendment) {
    const pool = [...original, ...change];
    for (const value of next) {
      const where = pool.indexOf(value);
      if (where < 0) return;
      pool.splice(where, 1);
    }
    const specified = change.filter((n) => !/[项件个]$/u.test(n));
    if (specified.some((n) => !next.includes(n))) return;
    const ordinal = /第([一二三123])(?:项|件|个)/u.exec(amendment)?.[1];
    if (ordinal) {
      const index = "一二三".includes(ordinal) ? "一二三".indexOf(ordinal) : Number(ordinal) - 1;
      const parts = (s: string) => compact(s).split(/第[一二三123](?:件事?|项|个任务)/u);
      const a = parts(source),
        b = parts(draft);
      if (
        a.length > 2 &&
        (a.length !== b.length || a.some((part, i) => i !== index + 1 && part !== b[i]))
      )
        return;
    }
  }
  return { draft, question };
}

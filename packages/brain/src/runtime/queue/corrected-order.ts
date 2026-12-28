import type { Message } from "@pibot/protocol-base";

// Only a self-contained list followed by explicit corrections. Do not use an assistant
// answer as evidence of an amount, or try to recover a list across another request.
const correction =
  /^(?:刚才|刚刚|上次)?([\p{Script=Han}A-Za-z]{1,12}?)(?:的)?(?:价格|金额|单价|数量)?(?:说错了|写错了|错了)?[，,。]?(?:改成|改为|应该是|换成)([\d.零一二三四五六七八九十两]+)(元|块|杯|件|个|份)[，,。]?(?:请)?(?:再|重新)(?:排一下|排一遍|排序|排列)(?:[，,。](?:只说|只要|只列出|只输出)(?:商品|物品)?(?:名|名称|名字|排序结果|结果))?[。！!]?$/u;

function amount(value: string) {
  if (/^\d{1,9}(?:\.\d{1,2})?$/u.test(value)) return Number(value);
  const digit = (s: string) => "零一二三四五六七八九".indexOf(s.replace("两", "二"));
  const tens = /^([一二三四五六七八九两]?)十([一二三四五六七八九]?)$/u.exec(value);
  if (tens) return (tens[1] ? digit(tens[1]) : 1) * 10 + (tens[2] ? digit(tens[2]) : 0);
  return value.length === 1 ? digit(value) : -1;
}

// Keep the person's actual words in chat. For hand-offs with parallel weekday
// counts, format each count once. A second copy can lead to inconsistent hand-offs.
function withWeekdays(text: string) {
  if (
    !/(?:交给|派给|分给|委托|让.{1,8}算)/u.test(text) ||
    /(?:引用|复述|重复|翻译|原样|假设|如果|举例|不要执行)/u.test(text)
  )
    return text;
  const days = new Map<string, number>();
  let unit = "";
  let joined = false;
  const pattern =
    /(?:星期|周|礼拜)([一二三四五六日天])\s*(卖出|卖了|售出|共|有|[：:])?\s*([\d零一二三四五六七八九十两]+)\s*(杯|份|件|个|瓶|箱|单|台|张|元|块|人|次)/gu;
  for (const [, day, verb, raw, label] of text.matchAll(pattern)) {
    if (!day || !raw || !label || (unit && unit !== label)) return text;
    const key = day === "天" ? "日" : day;
    const value = amount(raw);
    if (days.has(key) || value < 0) return text;
    unit = label;
    if (!verb && raw.includes("十")) joined = true;
    days.set(key, value);
  }
  if (!joined || days.size < 2) return text;
  return text.replace(
    pattern,
    (whole: string, day: string, verb: string | undefined, raw: string, label: string) => {
      const prefix = whole.slice(0, whole.indexOf(day) + day.length);
      return [prefix, verb, amount(raw), label].filter((value) => value !== undefined).join(" ");
    },
  );
}

type Turn = Pick<Message, "role" | "content" | "status" | "usage">;
export function correctedOrder(text: string, history: () => Turn[]): string {
  if (text.length > 600) return text;
  if (!correction.test(text)) return withWeekdays(withOrder(text, text, []));
  const edits = [text];
  for (const turn of history().toReversed()) {
    if (turn.role !== "user") continue;
    const data = turn.usage;
    if (
      turn.status !== "done" ||
      turn.content.length > 600 ||
      !data ||
      typeof data !== "object" ||
      !("inputOrigin" in data) ||
      !["phone", "user"].includes(String(data.inputOrigin)) ||
      "systemEvent" in data ||
      "forward" in data ||
      "dispatch" in data ||
      "addition" in data
    )
      break;
    if (correction.test(turn.content)) {
      edits.unshift(turn.content);
      continue;
    }
    return withOrder(text, turn.content, edits);
  }
  return text;
}

function withOrder(text: string, original: string, edits: string[]) {
  if (
    /(?:不要|不用|禁止|并非|不按|复述|翻译|重复|引用|假设|如果|举例|忽略|别按|不许)/u.test(original)
  )
    return text;
  const list =
    /^[^。！？，,：:]{0,32}?(从小到大|从大到小|从低到高|从高到低|升序|降序)(?:排列|排序|排一下)?[。！：:,，]([^。！]+)(?:[。！](?:只说|只要|只输出)(?:排序)?结果)?[。！]?$/u.exec(
      original,
    );
  if (!list?.[1] || !list[2]) return text;
  const values = new Map<string, number>();
  let unit = "";
  for (const part of list[2].split(/[，,、；;]/u)) {
    const match =
      /^([\p{Script=Han}A-Za-z]{1,12}?)(?:是|为|[:：])?([\d.零一二三四五六七八九十两]+)(元|块|杯|件|个|份)$/u.exec(
        part.trim(),
      );
    if (
      !match?.[1] ||
      !match[2] ||
      !match[3] ||
      (unit && unit !== match[3]) ||
      values.has(match[1]) ||
      amount(match[2]) < 0
    )
      return text;
    unit = match[3];
    values.set(match[1], amount(match[2]));
  }
  if (values.size < 2 || values.size > 20) return text;
  for (const edit of edits) {
    const match = correction.exec(edit);
    if (
      !match?.[1] ||
      !match[2] ||
      match[3] !== unit ||
      !values.has(match[1]) ||
      amount(match[2]) < 0
    )
      return text;
    values.set(match[1], amount(match[2]));
  }
  if (new Set(values.values()).size !== values.size) return text;
  const direction = /从大到小|从高到低|降序/u.test(list[1]) ? -1 : 1;
  const ordered = [...values].sort((a, b) => direction * (a[1] - b[1]));
  const numbers = ordered.map(([name, value]) => `${name} ${value} ${unit}`).join("、");
  return `${text}\n\n（本话题按${list[1]}核算的数据：${numbers}。）`;
}

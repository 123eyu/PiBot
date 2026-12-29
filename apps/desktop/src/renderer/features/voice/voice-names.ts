import { toPinyin } from "@pibot/client-core";
// Only suggest a correction or find a read-only receipt. A phonetic match never authorizes sending.

export function soundsLikeName(heard: string, name: string): boolean {
  return (
    heard.length === name.length &&
    [...heard].every(
      (char, i) =>
        char === name[i] ||
        (/^\p{Script=Han}$/u.test(char) &&
          /^\p{Script=Han}$/u.test(name[i] ?? "") &&
          toPinyin(char).full === toPinyin(name[i] ?? "").full),
    )
  );
}

const recipient = /(?:交给|派给|分给|发给|委托|让|请)(小[\p{Script=Han}]{1,7})/gu;

export function needsRoster(text: string) {
  return (
    !/(?:复述|引用|重复|翻译|举例|不要执行|怎么[样了]|进度|查一下)/u.test(text) &&
    /(?:交给|派给|分给|发给|委托|让|请)小[\p{Script=Han}]/u.test(text)
  );
}

// Match only the recipient slot. A name elsewhere in the brief is never rewritten.
// Exact names, multiple recipients and competing phonetic matches require no guess.
export function nameSuggestion(text: string, names: string[]) {
  if (
    (!needsRoster(text) && !/(?:交给|派给|分给|委托给?|安排给)/u.test(text)) ||
    /(?:不要|别|不要再|不许|不必|禁止)(?:交给|派给|让|委托|分给)|复述|引用|重复|翻译|举例|如果|假如|转述|不要执行|不要派发|怎么[样了]|进度|做到哪|查一下|石板|十本|第[二三23](?:件|项|个)|分别|["“”「」]/u.test(
      text,
    )
  )
    return;
  const slots = [
    ...text.matchAll(
      /(?:交给|派给|分给|发给|委托给?|安排给|让|请(?!把|将|让|交给|派给|分给|委托))\s*(?=([\p{Script=Han}]+))/gu,
    ),
  ];
  const match = slots[0];
  const phrase = match?.[1];
  if (
    !match ||
    slots.length !== 1 ||
    !phrase ||
    names.some((name) => name && phrase.startsWith(name))
  )
    return;
  const candidates = names.filter(
    (name) => name.length >= 2 && soundsLikeName(phrase.slice(0, name.length), name),
  );
  const name = candidates[0];
  if (candidates.length !== 1 || !name) return;
  const at = match.index + match[0].length;
  const corrected = text.slice(0, at) + name + text.slice(at + name.length);
  if (reviewDelegation(corrected, names)) return;
  return { name, corrected };
}

export function confirmName(text: string) {
  return /^(?:按这个名字派发|按这个名字发送)[。！!\s]*$/u.test(text.trim());
}

export function reviewDelegation(text: string, names: string[]): boolean {
  if (!needsRoster(text)) return false;
  if (
    /(?:写|拟|设计|生成|制作)(?:一?个|出)?[《“]?石板[^。！？]{0,32}(?:介绍|文案|宣传语|广告语|标题|方案|海报)/u.test(
      text,
    )
  )
    return true;
  for (const [, phrase] of text.matchAll(recipient)) {
    if (!phrase?.startsWith("小") || names.some((name) => name && phrase.startsWith(name)))
      continue;
    if (
      names.some(
        (name) => name.startsWith("小") && soundsLikeName(phrase.slice(0, name.length), name),
      )
    )
      return true;
  }
  return false;
}

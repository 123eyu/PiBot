// Deliberately small sets of common Mandarin transcription confusions. Only suggest a
// review or find an existing read-only receipt. Never auto-send based on a near match.
const confusions = ["数树叔书舒淑述术署薯梳竖", "莹营英迎萤颖盈樱应赢映影鹰", "查茶察茬"];

export function soundsLikeName(heard: string, name: string): boolean {
  return (
    heard.length === name.length &&
    [...heard].every(
      (char, i) =>
        char === name[i] ||
        confusions.some((group) => group.includes(char) && group.includes(name[i] ?? "")),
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

// Keep the literal ASR words in the editor. A name that already exists wins over any
// near match, even if two Bots sound alike. A possible brand name stays untouched too.
// Allow one explicit spoken correction of a single mistaken name. The literal
// draft stays in the composer until a separate utterance confirms the displayed
// suggestion. Ambiguous counts, multiple recipients and exact names never qualify.
export function nameSuggestion(text: string, names: string[]) {
  if (!needsRoster(text) || /石板|十本|第二件|第二项|["“”「」]/u.test(text)) return;
  const recipients = [...text.matchAll(recipient)];
  const match = recipients[0];
  const phrase = match?.[1];
  if (
    !match ||
    recipients.length !== 1 ||
    !phrase ||
    names.some((name) => name && phrase.startsWith(name))
  )
    return;
  const candidates = names.filter(
    (name) => /^小\p{Script=Han}$/u.test(name) && soundsLikeName(phrase.slice(0, 2), name),
  );
  const name = candidates[0];
  if (candidates.length !== 1 || !name) return;
  const at = match.index + match[0].length - phrase.length;
  const corrected = text.slice(0, at) + name + text.slice(at + 2);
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

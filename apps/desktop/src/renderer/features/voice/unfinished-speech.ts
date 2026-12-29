/*
 * People stop to think in the middle of a sentence. Only endings that cannot finish one count:
 * holding back a finished sentence costs everybody time, a missed one costs one message more.
 */

const OPEN_ZH =
  /(?:(?<!没有?)然后|并且|以及|但是|因为|如果|或者|而且|[，,、；;]\s*(?:接着|不过|还有|再|那个|这个)|发给|保存到|改成|换成)$/u;
const OPEN_EN =
  /(?<![\p{L}\p{N}'’-])(?:and(?:\s+then)?|but|because|or|the|(?:send|change)\s+it\s+to|save\s+it\s+as)$/iu;
/** A sound made while thinking, after something was said. */
const THINKING = /[\p{L}\p{N}][\s，,、。.…]*(?<!\p{L})(?:um+|uh+|erm+|嗯+|呃+)$/iu;
const STOPS = /[\s。．.，,、…]+$/u;

// The recognizer can put a period after each item, before the user says
// who should handle the list. Keep that punctuation when joining items.
export function openTaskList(text: string) {
  const body = text.replace(/\s+/gu, "");
  if (
    !/^(?:(?:我有|有|请帮我处理)?[两二三23](?:件事|个任务|项任务)[，,。:：]?)?第[一1](?:件事?|项(?:任务)?|个任务)/u.test(
      body,
    )
  )
    return false;
  if (
    /^(?:第[一1](?:件事?|项(?:任务)?|个任务))[，,。:：]*(?:也|就|给我)?(?:先)?(?:停|暂停|等|稍等|取消|继续|恢复|改成|改为|怎么样|进度|完成了吗)/u.test(
      body,
    )
  )
    return false;
  return (
    !/第[二三23](?:件|项|个任务)/u.test(body) ||
    !/(?:交给|派给|分给|安排给|委托|分别让|分别请|派发|分配|不发布|不要发布)/u.test(body)
  );
}

/** Whether what was heard plainly stops in the middle of a sentence. */
export function unfinished(text: string) {
  const body = text.replace(STOPS, "");
  return OPEN_ZH.test(body) || OPEN_EN.test(body) || THINKING.test(body);
}

/** Two utterances as one; the full stop the recognizer put after an unfinished one goes. */
export function joinSpeech(before: string, next: string) {
  const left = unfinished(before) ? before.replace(STOPS, "") : before.trimEnd();
  const right = next.trimStart();
  const close = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]$/u.test(left);
  return close || /^[\u3000-\u303f\uff00-\uffef]/u.test(right) ? left + right : `${left} ${right}`;
}

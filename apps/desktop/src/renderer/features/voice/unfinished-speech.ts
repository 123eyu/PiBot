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

/** Sounds people make while thinking; heard alone they are not an instruction. */
const FILLERS = ["嗯", "啊", "哦", "呃", "额", "唔", "哈", "uh", "um", "hmm", "mm", "ah", "oh"];

/** Whether `text` is nothing but such a sound, once or repeated ("嗯嗯"). */
export function isFiller(text: string) {
  const plain = text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return !!plain && FILLERS.some((filler) => plain === filler.repeat(plain.length / filler.length));
}

/** Very short utterances sometimes decode as whole invented sentences. Count only
 * Han syllables, with headroom for rapid speech. Never infer a command from length. */
export function implausibleShortTranscript(text: string, speechMs: number) {
  if (speechMs <= 0 || speechMs > 1000) return false;
  const syllables = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  return syllables > Math.max(6, Math.ceil(speechMs * 0.012));
}

/** Sounds people make while thinking; heard alone they are not an instruction. */
const FILLERS = ["嗯", "啊", "哦", "呃", "额", "唔", "哈", "uh", "um", "hmm", "mm", "ah", "oh"];

/** Whether `text` is nothing but such a sound, once or repeated ("嗯嗯"). */
export function isFiller(text: string) {
  const plain = text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return !!plain && FILLERS.some((filler) => plain === filler.repeat(plain.length / filler.length));
}

/** Letters, digits and symbols, without case, layout or punctuation: what an app may change. */
export const bare = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{Extended_Pictographic}]/gu, "");

/** Pairs of neighbouring characters; a corrected or reformatted word keeps most of them. */
const pairs = (text: string) => {
  const chars = [...text];
  return new Set(chars.slice(1).map((char, at) => chars[at] + char));
};

/** Shorter lines have too few pairs to compare: they are looked for as a whole. */
const LEAST = 4;
const sorted = (chars: readonly string[]) => [...chars].sort().join("");
/** The driver hands over no more than this of a field, so a longer one may hold the rest. */
const READ_LIMIT = 2000;

/**
 * What is missing of the text that was typed, by what the field shows afterwards. The clipboard,
 * an input method or a slow app can swallow a line or put another text in its place, and the
 * driver still says that everything went in.
 *
 * Only a line that left hardly anything behind counts as missing: auto-correction, capital
 * letters, quotes, indentation, wrapped lines and grouped digits all keep most of the character
 * pairs. Undefined also where the field cannot answer: it is empty (a tag, a sent message), its
 * text is cut or masked, or the keyboard went on to another field.
 */
export function missingText(
  text: string,
  now: string | undefined,
  was: string | undefined,
): { detail: string; other: boolean } | undefined {
  if (!now?.trim() || now.length >= READ_LIMIT || /[•*]{2,}|(?:…|\.\.\.)$/.test(now.trim()))
    return undefined;
  const held = bare(now);
  const heldPairs = pairs(held);
  const known = (line: string, whole: string, wholePairs: Set<string>) => {
    if (whole.includes(line)) return true;
    const chars = [...line];
    if (chars.length < LEAST) {
      // "teh" becomes "the": the same letters in another order.
      const all = [...whole];
      return all.some((_, at) => sorted(all.slice(at, at + chars.length)) === sorted(chars));
    }
    const own = [...pairs(line)];
    return own.filter((pair) => wholePairs.has(pair)).length * 2 >= own.length;
  };
  const typed = text.split(/\r\n|[\r\n]/);
  const lines = typed
    // Numbered as typed: the model is to add the right one.
    .map((line, at) => ({ at: at + 1, line: line.trim(), plain: bare(line) }))
    // An address bar shows its own form of an address.
    .filter(({ line, plain }) =>
      [...plain].length >= LEAST
        ? !/^\w+:\/\/\S+$/.test(line)
        : // Short numbers lose their zeros, and signs become symbols; words stay as they are.
          /^\p{L}+$/u.test(line),
    );
  const missing = lines.filter(({ plain }) => !known(plain, held, heldPairs));
  // Of equal lines one can be gone while the others stand; which one cannot be told.
  const whole = bare(text);
  const times = (line: string, inside: string) => inside.split(line).length - 1;
  const oneOf = lines.some(({ plain }) => {
    const there = times(plain, held);
    return [...plain].length >= LEAST && there > 0 && there < times(plain, whole);
  });
  if (!missing.length && !oneOf) return undefined;
  // A code field with a box for each digit has moved on, and holds something else for good reason.
  const before = bare(was ?? "");
  const sameField =
    missing.length < lines.length ||
    ([...before].length >= LEAST && held.includes(before)) ||
    [...held].length * 2 >= [...whole].length;
  if (!sameField) return undefined;
  const expected = before + whole;
  const expectedPairs = pairs(expected);
  const other =
    was !== undefined &&
    now
      .split(/\r\n|[\r\n]/)
      .map(bare)
      .some((line) => [...line].length >= LEAST && !known(line, expected, expectedPairs));
  const which = oneOf
    ? "a line"
    : typed.length > 1
      ? `line ${missing
          .slice(0, 5)
          .map(({ at }) => at)
          .join(", ")} of ${typed.length}`
      : "all of it";
  return {
    detail: `${other ? "typed_text_replaced" : "typed_text_missing"}: ${which}`,
    other,
  };
}

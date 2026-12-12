/**
 * Checking what `browser_type` left in a field, shared by the Bot browser and the extension so
 * both judge the same way. Only lengths and containment are compared: no field text is returned.
 */
const plain = (value: string) => value.replace(/\s+/g, " ").trim();

/** Whitespace-insensitive, since editors wrap lines and pad paragraphs with their own breaks. */
export function sameTypedText(read: string, wanted: string) {
  return plain(read) === plain(wanted);
}

/** How the field's text differs from the text typed (call only when they differ). */
export function typedMismatch(read: string, wanted: string): "partial" | "extra" | "different" {
  const have = plain(read);
  const want = plain(wanted);
  if (have.length < want.length && want.includes(have)) return "partial";
  if (have.length > want.length && have.includes(want)) return "extra";
  return "different";
}

/** Line breaks in the text, as an editor receives them: one line, then a break, and so on. */
export function typedLines(text: string) {
  return text.split(/\r\n|\r|\n/);
}

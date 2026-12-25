/**
 * Puts dictated text at the caret (replacing a selection), with a space between Latin words, and
 * leaves the caret after it so the next dictation continues the sentence.
 */
export function insertDictation(
  input: HTMLTextAreaElement | null,
  current: string,
  spoken: string,
  edit: (value: string) => void,
) {
  const start = input && document.activeElement === input ? input.selectionStart : current.length;
  const end = input && document.activeElement === input ? input.selectionEnd : current.length;
  const before = current.slice(0, start);
  const after = current.slice(end);
  const gap = (left: string, right: string) =>
    /[\p{L}\p{N}]$/u.test(left) && /^[A-Za-z0-9]/.test(right) ? " " : "";
  const value = `${before}${gap(before, spoken)}${spoken}${gap(spoken, after)}${after}`;
  edit(value);
  const caret = value.length - after.length;
  requestAnimationFrame(() => {
    if (!input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(caret, caret);
  });
}

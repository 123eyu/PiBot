const MAX_STDERR_CHARS = 8 * 1024;

/** Takes redacted text. Keep the first diagnostic even if the server floods the rolling tail. */
export function stderrCapture() {
  let tail = "";
  let first = "";
  let complete = false;
  return {
    add(text: string) {
      tail = (tail + text).slice(-MAX_STDERR_CHARS);
      if (complete) return;
      const combined = (first + text).trimStart();
      const newline = combined.indexOf("\n");
      first = combined.slice(
        0,
        newline < 0 ? MAX_STDERR_CHARS : Math.min(newline, MAX_STDERR_CHARS),
      );
      complete = newline >= 0 || first.length === MAX_STDERR_CHARS;
    },
    tail: () => tail,
    firstLine: () => first.trimEnd(),
  };
}

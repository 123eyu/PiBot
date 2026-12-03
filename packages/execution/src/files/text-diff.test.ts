import { describe, expect, it } from "vitest";
import { boundDiff, DIFF_LIMIT, textDiff } from "./text-diff.ts";

const signal = new AbortController().signal;

/** Apply a single-hunk zero-context unified diff (as produced by `textDiff`) back to `before`. */
function applySingleHunkDiff(before: string | null, diff: string): string | null {
  if (diff === "") return before;
  const lines = diff.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const deletedFile = lines[1] === "+++ /dev/null";
  const match = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/u.exec(lines[2] ?? "");
  if (!match) throw new Error(`invalid hunk header: ${lines[2]}`);
  const oldStart = Number(match[1]);
  const oldCount = Number(match[2]);
  const newCount = Number(match[4]);

  const removed: { text: string; noNewline: boolean }[] = [];
  const added: { text: string; noNewline: boolean }[] = [];
  let lastSide: "removed" | "added" | null = null;
  for (const line of lines.slice(3)) {
    if (line === "\\ No newline at end of file") {
      const list = lastSide === "removed" ? removed : added;
      const tail = list.at(-1);
      if (!tail) throw new Error("unexpected no-newline marker");
      tail.noNewline = true;
    } else if (line.startsWith("-")) {
      removed.push({ text: line.slice(1), noNewline: false });
      lastSide = "removed";
    } else if (line.startsWith("+")) {
      added.push({ text: line.slice(1), noNewline: false });
      lastSide = "added";
    } else {
      throw new Error(`unexpected diff line: ${line}`);
    }
  }
  expect(removed).toHaveLength(oldCount);
  expect(added).toHaveLength(newCount);

  if (deletedFile) return null;

  const splitLines = (text: string) => {
    const out: string[] = [];
    for (let i = 0; i < text.length; ) {
      const nl = text.indexOf("\n", i);
      const stop = nl < 0 ? text.length : nl + 1;
      out.push(text.slice(i, stop));
      i = stop;
    }
    return out;
  };
  const render = (entries: { text: string; noNewline: boolean }[]) =>
    entries.map((entry) => (entry.noNewline ? entry.text : `${entry.text}\n`));

  const beforeLines = splitLines(before ?? "");
  const index = oldCount === 0 ? oldStart : oldStart - 1;
  expect(beforeLines.slice(index, index + oldCount)).toEqual(render(removed));
  const nextLines = [
    ...beforeLines.slice(0, index),
    ...render(added),
    ...beforeLines.slice(index + oldCount),
  ];
  return nextLines.join("");
}

describe("textDiff", () => {
  it("aligns the hunk end on both sides when prepending text to an existing line", async () => {
    const diff = await textDiff("demo.ts", "a\nfoo\n", "a\nawait foo\n", signal);
    expect(diff).toBe(
      ["--- a/demo.ts", "+++ b/demo.ts", "@@ -2,1 +2,1 @@", "-foo", "+await foo", ""].join("\n"),
    );
    expect(applySingleHunkDiff("a\nfoo\n", diff)).toBe("a\nawait foo\n");
  });

  it("aligns the hunk end when joining two lines into one", async () => {
    const diff = await textDiff("demo.ts", "a\nfoo\nbar\n", "a\nfoobar\n", signal);
    expect(diff).toBe(
      ["--- a/demo.ts", "+++ b/demo.ts", "@@ -2,2 +2,1 @@", "-foo", "-bar", "+foobar", ""].join(
        "\n",
      ),
    );
    expect(applySingleHunkDiff("a\nfoo\nbar\n", diff)).toBe("a\nfoobar\n");
  });

  it("does not expand past line 1 when inserting a new leading line", async () => {
    const diff = await textDiff("demo.ts", "foo\n", "bar\nfoo\n", signal);
    expect(diff).toBe(["--- a/demo.ts", "+++ b/demo.ts", "@@ -0,0 +1,1 @@", "+bar", ""].join("\n"));
    expect(applySingleHunkDiff("foo\n", diff)).toBe("bar\nfoo\n");
  });

  it("keeps no-newline markers strictly at EOF when prepending to a line without a trailing newline", async () => {
    const diff = await textDiff("demo.ts", "a\nfoo", "a\nbarfoo", signal);
    expect(diff).toBe(
      [
        "--- a/demo.ts",
        "+++ b/demo.ts",
        "@@ -2,1 +2,1 @@",
        "-foo",
        "\\ No newline at end of file",
        "+barfoo",
        "\\ No newline at end of file",
        "",
      ].join("\n"),
    );
    expect(applySingleHunkDiff("a\nfoo", diff)).toBe("a\nbarfoo");
  });

  it("round-trips edits across line boundaries, CRLF, EOF newlines, creations, and deletions", async () => {
    const cases: [string | null, string | null][] = [
      ["foo\n", "foo\n"],
      ["foo\nbar\n", "await foo\nbar\n"],
      ["bar\nfoo\n", "foo\n"],
      ["a\nfoo\n", "a\nbar\nfoo\n"],
      ["a\nbar\nfoo\n", "a\nfoo\n"],
      ["a\n// foo\n", "a\nfoo\n"],
      ["a\nfoobar\n", "a\nfoo\nbar\n"],
      ["a\nfoo\nbar\n", "a\nfoobar\n"],
      ["foo", "bar\nfoo"],
      ["a\nb", "a\nb\nb"],
      ["a\nb", "a\nb\n"],
      ["a\nb\n", "a\nb"],
      ["a\r\nfoo\r\n", "a\r\nawait foo\r\n"],
      ["foo\r\n", "bar\r\nfoo\r\n"],
      ["foo\r\n", "foo\n"],
      [null, ""],
      [null, "hello\n"],
      [null, "hello"],
      ["", null],
      ["hello\n", null],
      ["", "hello"],
      ["hello", ""],
    ];
    for (const [before, after] of cases) {
      const diff = await textDiff("src/file.ts", before, after, signal);
      expect(applySingleHunkDiff(before, diff)).toBe(after);
    }
  });

  it("bounds oversized diffs cleanly without splitting surrogate pairs", async () => {
    const longLine = `${"😀".repeat(2500)}\n`;
    const diff = await textDiff("big.txt", "", longLine, signal);
    expect(diff.length).toBeLessThanOrEqual(DIFF_LIMIT);
    expect(diff).toContain("[diff truncated / 差异已截断]");
    expect(/[\uD800-\uDFFF]/u.test(diff)).toBe(false);
    expect(/[\uD800-\uDFFF]/u.test(boundDiff(longLine))).toBe(false);
  });
});

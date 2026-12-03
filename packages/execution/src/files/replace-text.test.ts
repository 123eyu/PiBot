import { describe, expect, it } from "vitest";
import { EditNotUniqueError, ExecError } from "../core/types.ts";
import { parsePatch } from "./patch-format.ts";
import { applyEdits, replaceText } from "./replace-text.ts";

const signal = new AbortController().signal;

async function applyUpdatePatch(text: string, body: string) {
  const patch = `*** Begin Patch\n*** Update File: demo.ts\n${body}\n*** End Patch\n`;
  const [file] = parsePatch(patch);
  if (file?.kind !== "update") throw new Error("expected update patch");
  return (await applyEdits(text, file.edits, signal)).toString("utf8");
}

describe("applyEdits and relaxedMatch", () => {
  it("pins *** End of File hunks to EOF even when the same lines appear earlier", async () => {
    const before = "function a() {\n  return 1;\n}\nfunction b() {\n  return 1;\n}\n";
    const after = await applyUpdatePatch(
      before,
      ["@@", "   return 1;", "-}", "+  // end", "+}", "*** End of File"].join("\n"),
    );
    expect(after).toBe(
      "function a() {\n  return 1;\n}\nfunction b() {\n  return 1;\n  // end\n}\n",
    );
  });

  it("pins *** End of File hunks when the file lacks a trailing newline and an earlier block has one", async () => {
    const after = await applyUpdatePatch(
      "a\nb\na\nb",
      ["@@", " a", "-b", "+c", "*** End of File"].join("\n"),
    );
    expect(after).toBe("a\nb\na\nc");
  });

  it("pins *** End of File hunks on CRLF files with repeated trailing blocks", async () => {
    const withNewline = await applyUpdatePatch(
      "a\r\nb\r\na\r\nb\r\n",
      ["@@", " a", "-b", "+c", "*** End of File"].join("\n"),
    );
    expect(withNewline).toBe("a\r\nb\r\na\r\nc\r\n");

    const withoutNewline = await applyUpdatePatch(
      "a\r\nb\r\na\r\nb",
      ["@@", " a", "-b", "+c", "*** End of File"].join("\n"),
    );
    expect(withoutNewline).toBe("a\r\nb\r\na\r\nc");

    const deletedTail = await applyUpdatePatch(
      "a\r\nb\r\nc\r\nb\r\n",
      ["@@", "-b", "*** End of File"].join("\n"),
    );
    expect(deletedTail).toBe("a\r\nb\r\nc\r\n");
  });

  it("rejects *** End of File hunks that only match before EOF or fail line-boundary checks", async () => {
    await expect(
      applyUpdatePatch("a\nb\nx\n", ["@@", " a", "-b", "+c", "*** End of File"].join("\n")),
    ).rejects.toMatchObject({ code: "edit_not_unique" });

    await expect(
      applyUpdatePatch("xa\nb\n", ["@@", " a", "-b", "+c", "*** End of File"].join("\n")),
    ).rejects.toMatchObject({ code: "edit_not_unique" });
  });

  it("honours an already-aborted signal on exact *** End of File matches", async () => {
    const aborted = new AbortController();
    aborted.abort(new Error("cancelled"));
    await expect(
      applyEdits(
        "a\nb\n",
        [{ old: "b\n", new: "c\n", lineBased: true, endOfFile: true }],
        aborted.signal,
      ),
    ).rejects.toThrow("cancelled");
  });

  it("accepts dedenting replacements on CRLF and no-trailing-newline files when indentation did not shift", async () => {
    const crlf = await applyUpdatePatch(
      "if (ok) {\r\n    doWork();\r\n}\r\n",
      ["@@", "-    doWork();", "+  doWork();"].join("\n"),
    );
    expect(crlf).toBe("if (ok) {\r\n  doWork();\r\n}\r\n");

    const noTrailingNewline = await applyUpdatePatch(
      "if (ok) {\n    doWork();",
      ["@@", "-    doWork();", "+  doWork();", "*** End of File"].join("\n"),
    );
    expect(noTrailingNewline).toBe("if (ok) {\n  doWork();");
  });

  it("still rejects dedenting replacements when relaxedMatch shifts indentation", async () => {
    await expect(
      applyUpdatePatch(
        "if (ok) {\n      doWork();\n}\n",
        ["@@", "-    doWork();", "+  doWork();"].join("\n"),
      ),
    ).rejects.toBeInstanceOf(ExecError);
  });

  it("counts overlapping matches accurately in EditNotUniqueError", async () => {
    await expect(
      applyEdits("a\na\na\n", [{ old: "a\na\n", new: "x\n", lineBased: true }], signal),
    ).rejects.toMatchObject({
      name: "EditNotUniqueError",
      code: "edit_not_unique",
      occurrences: 2,
    });

    let caught: unknown;
    try {
      await replaceText("aaaa", "aa", "b", false, signal);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EditNotUniqueError);
    expect((caught as EditNotUniqueError).occurrences).toBe(3);
  });
});

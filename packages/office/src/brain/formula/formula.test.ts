import { describe, expect, it } from "vitest";
import { readArchive } from "../codecs/archive.ts";
import { readContent } from "../codecs/read.ts";
import { writeContent } from "../codecs/write.ts";
import { FormulaBook } from "./engine.ts";
import { parseFormula } from "./parser.ts";

describe("parseFormula", () => {
  it("parses parenthesized sub-expressions and preserves precedence", () => {
    const book = new FormulaBook([
      {
        name: "Sheet1",
        rows: [
          [10, 20, { formula: "(A1+B1)*2" }, { formula: "((A1-2)/4)+1" }, { formula: "-(A1+B1)" }],
        ],
      },
    ]);
    const results = book.results();
    expect(results.get("Sheet1!C1")).toEqual({ value: 60, unsupported: false });
    expect(results.get("Sheet1!D1")).toEqual({ value: 3, unsupported: false });
    expect(results.get("Sheet1!E1")).toEqual({ value: -30, unsupported: false });
  });

  it("parses same-sheet ranges and quoted cross-sheet ranges", () => {
    const book = new FormulaBook([
      {
        name: "Q1's Data",
        rows: [
          [10, 2],
          [20, 3],
          [30, 5],
          [
            { formula: "SUM(A1:A3)" },
            { formula: "SUM($B$1:$B$3)" },
            { formula: "SUMPRODUCT(A1:A3, B1:B3)" },
          ],
        ],
      },
      {
        name: "Summary",
        rows: [
          [
            { formula: "SUM('Q1''s Data'!A1:'Q1''s Data'!A3)" },
            { formula: "SUM('Q1''s Data'!A1:B3)" },
          ],
        ],
      },
    ]);
    const results = book.results();
    expect(results.get("Q1's Data!A4")).toEqual({ value: 60, unsupported: false });
    expect(results.get("Q1's Data!B4")).toEqual({ value: 10, unsupported: false });
    expect(results.get("Q1's Data!C4")).toEqual({ value: 230, unsupported: false });
    expect(results.get("Summary!A1")).toEqual({ value: 60, unsupported: false });
    expect(results.get("Summary!B1")).toEqual({ value: 70, unsupported: false });
  });

  it("preserves Excel error literals instead of rewriting them to #NAME?", () => {
    expect(parseFormula("#N/A")).toEqual({ t: "err", v: "#N/A" });
    expect(parseFormula("#div/0!")).toEqual({ t: "err", v: "#DIV/0!" });

    const book = new FormulaBook([
      {
        name: "Sheet1",
        rows: [
          [
            { formula: "ISNA(#N/A)" },
            { formula: "ISNA(#DIV/0!)" },
            { formula: 'IFNA(#N/A, "missing")' },
            { formula: "IFERROR(#DIV/0!, 42)" },
            { formula: "ISERROR(#REF!)" },
          ],
        ],
      },
    ]);
    const results = book.results();
    expect(results.get("Sheet1!A1")).toEqual({ value: true, unsupported: false });
    expect(results.get("Sheet1!B1")).toEqual({ value: false, unsupported: false });
    expect(results.get("Sheet1!C1")).toEqual({ value: "missing", unsupported: false });
    expect(results.get("Sheet1!D1")).toEqual({ value: 42, unsupported: false });
    expect(results.get("Sheet1!E1")).toEqual({ value: true, unsupported: false });
  });

  it("strips _xlfn. prefixes on nested function calls", () => {
    const book = new FormulaBook([
      {
        name: "Sheet1",
        rows: [
          ["a", 10, { formula: 'IFERROR(_xlfn.XLOOKUP("b", A1:A2, B1:B2), 0)' }],
          ["b", 25, { formula: 'IFERROR(_xlfn.XLOOKUP("z", A1:A2, B1:B2), 99)' }],
          ["c", 30, { formula: '_xlfn.TEXTJOIN("-", TRUE, A1:A3)' }],
        ],
      },
    ]);
    const results = book.results();
    expect(results.get("Sheet1!C1")).toEqual({ value: 25, unsupported: false });
    expect(results.get("Sheet1!C2")).toEqual({ value: 99, unsupported: false });
    expect(results.get("Sheet1!C3")).toEqual({ value: "a-b-c", unsupported: false });
  });
});

describe("FormulaBook evaluation", () => {
  it("compares blank cells as 0, empty string, or FALSE per Excel rules", () => {
    const book = new FormulaBook([
      {
        name: "Sheet1",
        rows: [
          [
            null,
            { formula: "A1=0" },
            { formula: 'A1=""' },
            { formula: "A1=FALSE" },
            { formula: "A1>100" },
            { formula: "A1<100" },
            { formula: "A1>-5" },
            { formula: 'A1<"a"' },
            { formula: "A1<TRUE" },
            { formula: "100>A1" },
            { formula: "0=A1" },
            { formula: '""=A1' },
          ],
        ],
      },
    ]);
    const results = book.results();
    expect(results.get("Sheet1!B1")?.value).toBe(true);
    expect(results.get("Sheet1!C1")?.value).toBe(true);
    expect(results.get("Sheet1!D1")?.value).toBe(true);
    expect(results.get("Sheet1!E1")?.value).toBe(false);
    expect(results.get("Sheet1!F1")?.value).toBe(true);
    expect(results.get("Sheet1!G1")?.value).toBe(true);
    expect(results.get("Sheet1!H1")?.value).toBe(true);
    expect(results.get("Sheet1!I1")?.value).toBe(true);
    expect(results.get("Sheet1!J1")?.value).toBe(true);
    expect(results.get("Sheet1!K1")?.value).toBe(true);
    expect(results.get("Sheet1!L1")?.value).toBe(true);
  });

  it("marks every cell that calls the same unsupported function", () => {
    const book = new FormulaBook([
      {
        name: "Sheet1",
        rows: [
          [{ formula: "TODAY()" }, { formula: "TODAY()" }, { formula: "1+2" }],
          [{ formula: "A1+1" }],
        ],
      },
    ]);
    const results = book.results();
    expect(results.get("Sheet1!A1")).toEqual({ value: undefined, unsupported: true });
    expect(results.get("Sheet1!B1")).toEqual({ value: undefined, unsupported: true });
    expect(results.get("Sheet1!C1")).toEqual({ value: 3, unsupported: false });
    expect(results.get("Sheet1!A2")).toEqual({ value: undefined, unsupported: true });
    expect(book.unsupportedFunctions).toEqual(["TODAY"]);
  });

  it("enforces the recursion depth limit through range references", () => {
    const rows = Array.from({ length: 110 }, (_, index) => [
      index === 109 ? 1 : { formula: `SUM(A${index + 2}:A${index + 2})` },
    ]);
    const book = new FormulaBook([{ name: "Sheet1", rows }]);
    const results = book.results();
    expect(results.get("Sheet1!A1")).toEqual({ value: undefined, unsupported: false });
    expect(results.get("Sheet1!A100")).toEqual({ value: 1, unsupported: false });
  });

  it("returns #DIV/0! instead of NaN from AVERAGE on empty ranges", () => {
    const book = new FormulaBook([
      {
        name: "Sheet1",
        rows: [
          ["note", null, { formula: "AVERAGE(A1:B1)" }, { formula: "IFERROR(AVERAGE(A1:B1), 0)" }],
        ],
      },
    ]);
    const results = book.results();
    expect(results.get("Sheet1!C1")).toEqual({ value: undefined, unsupported: false });
    expect(results.get("Sheet1!D1")).toEqual({ value: 0, unsupported: false });
  });

  it("supports horizontal ranges in conditional aggregates and lookups, plus reverse XLOOKUP and boolean cell range_lookup", () => {
    const book = new FormulaBook([
      {
        name: "Sheet1",
        rows: [
          ["apple", "banana", "apple", "cherry"],
          [10, 20, 30, 40],
          [false, "yes", "no", "yes"],
          [
            { formula: 'SUMIF(A1:D1, "apple", A2:D2)' },
            { formula: 'SUMIFS(A2:D2, A1:D1, "apple", A3:D3, "no")' },
            { formula: 'COUNTIFS(A1:D1, "apple", A2:D2, ">15")' },
            { formula: 'AVERAGEIF(A1:D1, "apple", A2:D2)' },
          ],
          [
            { formula: 'MATCH("banana", A1:D1, 0)' },
            { formula: 'XLOOKUP("apple", A1:D1, A2:D2, 0, 0, -1)' },
            { formula: 'XLOOKUP("a*", A1:D1, A2:D2, 0, 2, -1)' },
            { formula: 'HLOOKUP("banana", A1:D2, 2, A3)' },
          ],
        ],
      },
    ]);
    const results = book.results();
    expect(results.get("Sheet1!A4")).toEqual({ value: 40, unsupported: false });
    expect(results.get("Sheet1!B4")).toEqual({ value: 30, unsupported: false });
    expect(results.get("Sheet1!C4")).toEqual({ value: 1, unsupported: false });
    expect(results.get("Sheet1!D4")).toEqual({ value: 20, unsupported: false });
    expect(results.get("Sheet1!A5")).toEqual({ value: 2, unsupported: false });
    expect(results.get("Sheet1!B5")).toEqual({ value: 30, unsupported: false });
    expect(results.get("Sheet1!C5")).toEqual({ value: 30, unsupported: false });
    expect(results.get("Sheet1!D5")).toEqual({ value: 20, unsupported: false });
  });

  it("writes computed cached values for ranges and parenthesized formulas in xlsx output", async () => {
    const bytes = await writeContent({
      kind: "xlsx",
      sheets: [
        {
          name: "Budget",
          rows: [
            ["Item", "Qty", "Price", "Total"],
            ["A", 2, 15, { formula: "(B2+1)*C2" }],
            ["B", 4, 10, { formula: "(B3+1)*C3" }],
            ["Sum", { formula: "SUM(B2:B3)" }, null, { formula: "SUM(D2:D3)" }],
          ],
        },
      ],
    });
    const parsed = readContent(await readArchive(bytes), "xlsx");
    expect(parsed.kind).toBe("xlsx");
    if (parsed.kind !== "xlsx") return;
    const rows = parsed.sheets[0]?.rows ?? [];
    expect(rows[1]?.[3]).toEqual({ formula: "(B2+1)*C2", cachedValue: 45 });
    expect(rows[2]?.[3]).toEqual({ formula: "(B3+1)*C3", cachedValue: 50 });
    expect(rows[3]?.[1]).toEqual({ formula: "SUM(B2:B3)", cachedValue: 6 });
    expect(rows[3]?.[3]).toEqual({ formula: "SUM(D2:D3)", cachedValue: 95 });
  });
});

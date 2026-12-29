import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFileTools, directoryIdentity } from "@pibot/execution";
import { expect, it, vi } from "vitest";
import type { PreparedToolView, ToolRuntime } from "../runtime/tool-runtime.ts";
import { executeFileTool } from "./file-tools.ts";

it.each(["new", "replace", "parent"])(
  "holds a %s file when speech begins during preparation",
  async (mode) => {
    const cwd = await realpath(await mkdtemp(join(tmpdir(), "pibot-voice-")));
    try {
      const path = join(cwd, mode === "parent" ? "sub/file.txt" : "file.txt");
      if (mode === "replace") await writeFile(path, "before");
      const prepared = {
        cwd,
        boundary: { roots: [await directoryIdentity(cwd)] },
        result: { path: { path } },
        call: { tool: "write_file" },
      } as unknown as PreparedToolView;
      let talking = false;
      const auditWritten = vi.fn();
      const runtime = {
        target: createFileTools(),
        assertDispatch: vi.fn(),
        writeRoots: () => [cwd],
        beforeWrite: async () => {
          talking = true;
        },
        afterSpeech: async () => (talking ? "held for speech" : undefined),
        auditWritten,
      } as unknown as ToolRuntime;
      const result = await executeFileTool(
        runtime,
        prepared,
        { tool: "write_file", args: { content: "after" } },
        {},
        new AbortController().signal,
        performance.now(),
      );
      expect(result).toEqual({ isError: true, text: "held for speech" });
      expect(auditWritten).not.toHaveBeenCalled();
      expect(await readdir(cwd)).toEqual(mode === "replace" ? ["file.txt"] : []);
      if (mode === "replace") expect(await readFile(path, "utf8")).toBe("before");
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
);

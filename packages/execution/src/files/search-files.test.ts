import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { directoryIdentity } from "../sandbox/workspace.ts";
import { searchText } from "./search-files.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function withTempRoot<T>(run: (root: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "pibot-search-files-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("searchText concurrent merge", () => {
  it("preserves walk-order matches when a later file finishes before an earlier matchNames file", async () => {
    await withTempRoot(async (dir) => {
      const sub = join(dir, "sub");
      await mkdir(sub);
      // BFS visits root files before subdirectory files on every platform/filesystem.
      await writeFile(
        join(dir, "first-needle.txt"),
        Array.from({ length: 5 }, (_, i) => `first needle ${i + 1}`).join("\n"),
      );
      // With FILE_CONCURRENCY = 16, holding first-needle.txt occupies 1 slot; the 16th file in
      // sub/ cannot start until at least one of the first 15 has completely finished and added its
      // 199 matches to state.foundTotal (strict happens-before, no timers).
      const body199 = Array.from({ length: 199 }, (_, i) => `sub needle ${i + 1}`).join("\n");
      await Promise.all(
        Array.from({ length: 16 }, (_, i) =>
          writeFile(join(sub, `batch-${String(i).padStart(2, "0")}.txt`), body199),
        ),
      );

      const identity = await directoryIdentity(dir);
      const laterFinished = deferred();
      let heldFirst = false;
      const seenBatch = new Set<string>();

      const result = await searchText({
        path: identity.canonicalPath,
        cwd: identity.canonicalPath,
        writeRoots: [],
        rootIdentities: [identity],
        query: "needle",
        matchNames: true,
        signal: new AbortController().signal,
        async authorizePath(path, kind) {
          if (kind === "file") {
            const name = basename(path);
            if (name === "first-needle.txt" && !heldFirst) {
              heldFirst = true;
              await laterFinished.promise;
            } else if (name.startsWith("batch-")) {
              seenBatch.add(name);
              // 15 slots run concurrently while first-needle.txt is held; the 16th distinct file
              // only starts after an earlier batch file has returned and bumped state.foundTotal.
              if (seenBatch.size === 16) laterFinished.resolve();
            }
          }
          return true;
        },
      });

      expect(result.truncated).toBe("results");
      expect(result.matches).toHaveLength(200);
      expect(result.matches[0]).toEqual({
        file: "first-needle.txt",
        line: 1,
        text: "first-needle.txt",
        name: true,
      });
      expect(result.matches.slice(1, 6)).toEqual(
        Array.from({ length: 5 }, (_, i) => ({
          file: "first-needle.txt",
          line: i + 1,
          text: `first needle ${i + 1}`,
        })),
      );
      expect(result.matches[6]?.file).toMatch(/^sub\/batch-\d{2}\.txt$/);
      expect(result.matches[6]?.line).toBe(1);
    });
  });

  it("keeps already-read matches when an earlier file hits byte_limit after later files spend the budget", async () => {
    await withTempRoot(async (dir) => {
      const sub = join(dir, "sub");
      await mkdir(sub);
      // 32 files * 1 MiB == MAX_READ_BYTES (32 MiB); first.txt (100 bytes) then trips byte_limit.
      await writeFile(join(dir, "first.txt"), `needle\n${"x".repeat(93)}`);
      const oneMiB = `needle\n${"a".repeat(1024 * 1024 - 7)}`;
      await Promise.all(
        Array.from({ length: 32 }, (_, i) =>
          writeFile(join(sub, `chunk-${String(i).padStart(2, "0")}.txt`), oneMiB),
        ),
      );

      const identity = await directoryIdentity(dir);
      const chunksDone = deferred();
      let heldFirst = false;
      const chunkAuths = new Map<string, number>();
      let completedChunks = 0;

      const result = await searchText({
        path: identity.canonicalPath,
        cwd: identity.canonicalPath,
        writeRoots: [],
        rootIdentities: [identity],
        query: "needle",
        // Keep the search on the JS walk so the FilePool byte_limit path runs directly.
        matchNames: true,
        signal: new AbortController().signal,
        async authorizePath(path, kind) {
          if (kind === "file") {
            const name = basename(path);
            if (name === "first.txt" && !heldFirst) {
              heldFirst = true;
              await chunksDone.promise;
            } else if (name.startsWith("chunk-")) {
              const count = (chunkAuths.get(name) ?? 0) + 1;
              chunkAuths.set(name, count);
              if (count === 2) {
                completedChunks++;
                // state.readBytes has already been incremented for this chunk before its second auth.
                if (completedChunks === 32) chunksDone.resolve();
              }
            }
          }
          return true;
        },
      });

      expect(result.truncated).toBe("byte_limit");
      expect(result.matches).toHaveLength(32);
      expect(result.matches.every((m) => m.file.startsWith("sub/chunk-") && m.line === 1)).toBe(
        true,
      );
    });
  });

  it("caps a single matchNames file at 200 total matches including the filename hit", async () => {
    await withTempRoot(async (dir) => {
      await writeFile(
        join(dir, "only-needle.txt"),
        Array.from({ length: 250 }, (_, i) => `line needle ${i + 1}`).join("\n"),
      );
      const identity = await directoryIdentity(dir);
      const result = await searchText({
        path: identity.canonicalPath,
        cwd: identity.canonicalPath,
        writeRoots: [],
        rootIdentities: [identity],
        query: "needle",
        matchNames: true,
        signal: new AbortController().signal,
        authorizePath: async () => true,
      });

      expect(result.truncated).toBe("results");
      expect(result.matches).toHaveLength(200);
      expect(result.matches[0]).toEqual({
        file: "only-needle.txt",
        line: 1,
        text: "only-needle.txt",
        name: true,
      });
      expect(result.matches[199]).toEqual({
        file: "only-needle.txt",
        line: 199,
        text: "line needle 199",
      });
    });
  });
});

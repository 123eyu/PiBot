import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { claimStarPrompt, countSuccess, finishStarPrompt, starState } from "./star-prompt.ts";

const done = { source: "chat", outcome: "done", groupId: null } as const;
let raw: string | null;
beforeEach(() => {
  raw = null;
  vi.stubGlobal("localStorage", {
    getItem: () => raw,
    setItem: (_key: string, body: string) => {
      raw = body;
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it("counts distinct successful direct tasks, persisting only until the third", () => {
  for (const outcome of ["failed", "running", "stopped"] as const)
    expect(countSuccess({ ...done, outcome, runId: outcome })).toBe(false);
  for (const source of ["routine", "subtask", "wake", "group_task"] as const)
    expect(countSuccess({ ...done, source, runId: source })).toBe(false);
  countSuccess({ ...done, runId: "x", trigger: "background_finished" });
  countSuccess({ ...done, runId: "y", groupId: "group" });
  expect(starState()).toEqual([]);
  for (const runId of ["a", "a", "b", "b"]) expect(countSuccess({ ...done, runId })).toBe(false);
  expect(claimStarPrompt()).toBe(false);
  expect(starState()).toEqual(["a", "b"]);
  expect(countSuccess({ ...done, runId: "c" })).toBe(true);
  expect(starState()).toBe("pending");
  expect(claimStarPrompt()).toBe(true);
  expect(starState()).toBe("shown");
  expect(claimStarPrompt()).toBe(false);
});

it.each(["opened", "dismissed"] as const)("does not prompt again after %s", (action) => {
  raw = JSON.stringify("pending");
  expect(claimStarPrompt()).toBe(true);
  finishStarPrompt(action);
  expect(starState()).toBe(action);
  expect(countSuccess({ ...done, runId: "d" })).toBe(false);
  expect(claimStarPrompt()).toBe(false);
});

it("keeps quiet if the local marker is corrupt or cannot be persisted", () => {
  raw = "{";
  expect(starState()).toBe("dismissed");
  vi.stubGlobal("localStorage", {
    getItem: () => JSON.stringify("pending"),
    setItem: () => {
      throw new Error("readonly");
    },
  });
  expect(claimStarPrompt()).toBe(false);
});

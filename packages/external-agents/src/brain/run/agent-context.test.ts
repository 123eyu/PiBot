import type { LocalService, ToolRunContext } from "@pibot/brain/kit";
import { describe, expect, it } from "vitest";
import { agentDenyWriteRoots, agentWorkplaceSupported } from "./agent-context.ts";

type Boundary = NonNullable<ToolRunContext["runWorkplace"]>["boundary"];

function localFor(platform: "darwin" | "linux" | "win32"): LocalService {
  return { deps: { platform } } as LocalService;
}

function boundaryOf(writeRoots: string[], denyWriteRoots: string[]): Boundary {
  return { writeRoots, denyWriteRoots } as Boundary;
}

describe("external agent workplace boundaries", () => {
  it("allows nested read-only directories inside a write root (such as a routine's previous period folder)", () => {
    const local = localFor("darwin");
    const primary = "/tmp/pibot/bots/bot-1/home";
    const previousPeriod = "/tmp/pibot/bots/bot-1/home/.pibot/out/daily-quote/2026-12-23";
    const boundary = boundaryOf([primary], [previousPeriod]);

    expect(agentWorkplaceSupported(local, boundary)).toBe(true);
    expect(agentDenyWriteRoots(local, boundary)).toEqual([previousPeriod]);
  });

  it("returns sorted, deduplicated nested denyWriteRoots and ignores unrelated read-only roots", () => {
    const local = localFor("darwin");
    const primary = "/workspace/project";
    const nestedA = "/workspace/project/.pibot/out/task/2026-12-23";
    const nestedB = "/workspace/project/reference";
    const outside = "/workspace/other-readonly";
    const boundary = boundaryOf([primary], [nestedB, outside, nestedA, nestedA]);

    expect(agentWorkplaceSupported(local, boundary)).toBe(true);
    expect(agentDenyWriteRoots(local, boundary)).toEqual([nestedA, nestedB]);
  });

  it("refuses read-only roots that equal or cover a writable root", () => {
    const local = localFor("darwin");
    expect(agentWorkplaceSupported(local, boundaryOf(["/workspace/app"], ["/workspace/app"]))).toBe(
      false,
    );
    expect(agentWorkplaceSupported(local, boundaryOf(["/workspace/app"], ["/workspace"]))).toBe(
      false,
    );
  });

  it("handles Windows case-insensitive paths consistently", () => {
    const local = localFor("win32");
    const primary = "C:\\Users\\demo\\project";
    const previousPeriod = "c:\\users\\demo\\project\\.pibot\\out\\routine\\2026-12-23";
    const boundary = boundaryOf([primary], [previousPeriod]);

    expect(agentWorkplaceSupported(local, boundary)).toBe(true);
    expect(agentDenyWriteRoots(local, boundary)).toEqual([previousPeriod]);
    expect(agentWorkplaceSupported(local, boundaryOf([primary], ["C:\\Users\\demo"]))).toBe(false);
  });
});

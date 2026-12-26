import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACP_CLIENT_PROTOCOL_VERSION } from "@pibot/acp-schemas";
import { type LocalService, resolveRunWorkplace, type ToolRunContext } from "@pibot/brain/kit";
import { type ConnectorServerStream, ExecError } from "@pibot/execution";
import { describe, expect, it, vi } from "vitest";
import { AgentSessions, type OpenInput } from "../acp/agent-sessions.ts";
import * as launch from "../acp/launch.ts";
import { agentDenyWriteRoots } from "./agent-context.ts";
import { errorCode } from "./agent-run.ts";

type Boundary = NonNullable<ToolRunContext["runWorkplace"]>["boundary"];

function localFor(platform: "darwin" | "linux" | "win32"): LocalService {
  return { deps: { platform } } as LocalService;
}

function boundaryOf(writeRoots: string[], denyWriteRoots: string[]): Boundary {
  return { writeRoots, denyWriteRoots } as Boundary;
}

const root = "/workspace/project";
const previous = `${root}/.pibot/out/task/2026-12-23`;
const reference = `${root}/reference`;

describe("run and prewarm workplace admission", () => {
  it("allows nesting only in the macOS sandbox", () => {
    const local = localFor("darwin");
    const place = boundaryOf([root], [reference, "/other", previous, previous]);
    expect(agentDenyWriteRoots(local, place, "sandbox")).toEqual([previous, reference]);
    expect(agentDenyWriteRoots(local, place, "unisolated")).toBeUndefined();
    expect(agentDenyWriteRoots(local, place, "sandbox", "Ubuntu")).toBeUndefined();
    expect(agentDenyWriteRoots(localFor("linux"), place, "sandbox")).toBeUndefined();
    expect(agentDenyWriteRoots(local, boundaryOf([root], ["/other"]), "unisolated")).toEqual([]);
    expect(
      agentDenyWriteRoots(localFor("linux"), boundaryOf([root], ["/other"]), "sandbox"),
    ).toEqual([]);
  });

  it("refuses equality or coverage of any write root even when nested in another", () => {
    const local = localFor("darwin");
    for (const denied of [root, "/workspace", reference]) {
      const place = boundaryOf([root, `${reference}/sub`], [denied]);
      expect(agentDenyWriteRoots(local, place, "sandbox")).toBeUndefined();
    }
  });

  it("refuses Windows overlaps regardless of case, isolation or WSL distro", () => {
    const local = localFor("win32");
    const place = boundaryOf(["C:\\Users\\demo\\project"], ["c:\\users\\DEMO\\project\\ref"]);
    for (const isolation of ["sandbox", "unisolated"] as const) {
      expect(agentDenyWriteRoots(local, place, isolation)).toBeUndefined();
      expect(agentDenyWriteRoots(local, place, isolation, "Ubuntu")).toBeUndefined();
    }
  });

  it("reports a folder refusal or sandbox scan limit before matching generic messages", () => {
    expect(errorCode(new ExecError("outside_workplace", "write_path_hardlink"), false)).toBe(
      "agent_folder_required",
    );
    expect(errorCode(new ExecError("isolation_scan_limit"), false)).toBe("agent_unavailable");
  });

  it("does not drop a temporary read-only folder replaced by a link before admission", async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), "pibot-agent-place-")));
    try {
      const primary = join(base, "work");
      const path = join(primary, "previous");
      await mkdir(primary);
      await symlink(base, path, "junction");
      const signal = new AbortController().signal;
      const local = {
        deps: { platform: process.platform },
        shutdown: { signal },
        tasks: { hasAuthority: () => false },
        outputMigrations: new Set([primary]),
        workplaces: {
          context: async () => ({
            boundary: {
              primaryPath: primary,
              readRoots: [primary],
              writeRoots: [primary],
              roots: [],
            },
          }),
        },
      } as unknown as LocalService;
      const context = {
        botId: "bot",
        routineWorkplace: { folderId: "work", temporaryRoots: [{ id: "prior", path }] },
      } as ToolRunContext;
      await expect(resolveRunWorkplace(local, context, signal)).rejects.toThrow(
        "workspace_boundary_changed",
      );
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

function agentStream(): ConnectorServerStream {
  let receive: (message: string) => void;
  return {
    onMessage(listener) {
      receive = listener;
      return () => {};
    },
    onClose: () => () => {},
    close: async () => {},
    stderrTail: () => "",
    diagnose: vi.fn(),
    async write(message) {
      const { id, method } = JSON.parse(message);
      const result =
        method === "initialize"
          ? { protocolVersion: ACP_CLIENT_PROTOCOL_VERSION }
          : { sessionId: "session" };
      receive(JSON.stringify({ jsonrpc: "2.0", id, result }));
    },
  };
}

it("reuses a prewarmed or kept process only with the same denyWriteRoots", async () => {
  const start = vi.spyOn(launch, "launchAgent").mockImplementation(async () => agentStream());
  const sessions = new AgentSessions(
    { platform: "linux", version: "test" } as ConstructorParameters<typeof AgentSessions>[0],
    vi.fn(),
  );
  const input = (denyWriteRoots?: string[]): OpenInput => ({
    key: { botId: "bot", conversationId: "topic" },
    agentId: "codex",
    launch: {
      agent: { id: "codex", custom: null },
      target: { kind: "program", path: "/agent", args: [] },
      cwd: root,
      writeRoots: [root],
      denyWriteRoots,
      isolation: "sandbox",
    },
    preferences: {},
    signal: new AbortController().signal,
  });
  try {
    expect(await sessions.prewarm(input())).toBe(true);
    expect(await sessions.prewarm(input([]))).toBe(false);
    const first = await sessions.open(input([previous]));
    expect(start).toHaveBeenCalledTimes(2);
    sessions.release(first.key);
    expect(await sessions.open(input([previous]))).toBe(first);
    sessions.release(first.key);
    const next = await sessions.open(input([reference]));
    expect(next.process).not.toBe(first.process);
    sessions.release(next.key);
    expect((await sessions.open(input([]))).process).not.toBe(next.process);
    expect(start).toHaveBeenCalledTimes(3);
  } finally {
    await sessions.dispose();
    start.mockRestore();
  }
});

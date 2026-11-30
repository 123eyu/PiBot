import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { CommandResult } from "../core/types.ts";
import { createExec } from "./command.ts";
import type { executeHostedCommand } from "./foreground-host.ts";
import { ProcessCleanupError } from "./process.ts";

const mocks = vi.hoisted(() => ({
  probe: vi.fn<(input: Parameters<typeof executeHostedCommand>[0]) => Promise<CommandResult>>(),
}));
vi.mock("./foreground-host.ts", () => ({ executeHostedCommand: mocks.probe }));
vi.mock("./process-tree.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./process-tree.ts")>()),
  snapshot: async () => [],
}));
vi.mock("../sandbox/sandbox-config.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sandbox/sandbox-config.ts")>()),
  createSandboxConfig: () => ({
    dependencies: async () => {},
    config: async () => ({}),
  }),
}));

it("recovers an interrupted isolation probe only after proving its process group has gone", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "pibot-probe-cleanup-"));
  const onBackgroundDrain = vi.fn();
  const group = 748_230_001;
  let groupAlive = true;
  const kill = process.kill.bind(process);
  const checkGroup = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid !== -group) return kill(pid, signal);
    expect(signal).toBe(0);
    if (groupAlive) return true;
    throw Object.assign(new Error("group exited"), { code: "ESRCH" });
  });
  const exec = createExec({
    platform: "darwin",
    env: {},
    systemHome: tempDir,
    tempDir,
    redactor: {
      redact: (text) => text,
      stream: () => ({ push: (text) => text, finish: () => "" }),
    },
    onBackgroundDrain,
  });
  const failure = new ProcessCleanupError({ group, processes: [], spawnedAt: Date.now() });
  const cleanHost = vi.fn(async () => {});
  mocks.probe
    .mockImplementationOnce(async (input) => {
      input.onCleanupUnconfirmed?.(cleanHost);
      throw failure;
    })
    .mockResolvedValueOnce({
      exitCode: 0,
      timedOut: false,
      stopped: false,
      durationMs: 10,
      logPath: "",
      truncatedOutput: "",
    });
  try {
    await expect(exec.isolationStatus()).rejects.toBe(failure);
    const probeFolder = mocks.probe.mock.calls[0]?.[0].cwd;
    expect(probeFolder).toBeDefined();
    if (!probeFolder) throw new Error("missing probe folder");
    expect(exec.commandPause()).toBe("retrying");
    await expect(exec.recheckCommandPause()).resolves.toBe("retrying");
    expect(checkGroup).toHaveBeenCalledWith(-group, 0);
    await expect(exec.isolationStatus()).rejects.toBe(failure);
    expect(mocks.probe).toHaveBeenCalledTimes(1);
    expect(cleanHost).not.toHaveBeenCalled();
    expect((await stat(probeFolder)).isDirectory()).toBe(true);

    groupAlive = false;
    await expect(exec.recheckCommandPause()).resolves.toBeNull();
    expect(onBackgroundDrain).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "recovered", remaining: 0 }),
    );
    await expect(exec.isolationStatus()).resolves.toEqual({ available: true });
    expect(mocks.probe).toHaveBeenCalledTimes(2);
    expect(cleanHost).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(stat(probeFolder)).rejects.toMatchObject({ code: "ENOENT" }));
  } finally {
    groupAlive = false;
    try {
      await exec.recheckCommandPause();
      await exec.dispose();
    } finally {
      checkGroup.mockRestore();
      await rm(tempDir, { recursive: true, force: true });
    }
  }
});

import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExecError } from "../core/types.ts";
import { externalAgentSandboxConfig } from "./external-agent-sandbox.ts";

const created: string[] = [];

async function makeTempDir() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "pibot-agent-sandbox-")));
  created.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const emptyAllowances = {
  readWrite: [],
  readOnly: [],
  machLookup: [],
  unixSockets: [],
  network: [],
};

describe.skipIf(process.platform !== "darwin")("externalAgentSandboxConfig denyWriteRoots", () => {
  it("adds nested denyWriteRoots inside bot home to filesystem.denyWrite", async () => {
    const base = await makeTempDir();
    const systemHome = join(base, "user-home");
    const dataDir = join(base, "data");
    const tempDir = join(base, "temp");
    const botHome = join(dataDir, "bots", "bot-1", "home");
    const previousPeriod = join(botHome, ".pibot", "out", "daily-quote", "2026-12-23");
    const unrelatedReadonly = join(base, "other-readonly");
    await Promise.all([
      mkdir(systemHome, { recursive: true }),
      mkdir(tempDir, { recursive: true }),
      mkdir(previousPeriod, { recursive: true }),
      mkdir(unrelatedReadonly, { recursive: true }),
    ]);

    const config = await externalAgentSandboxConfig({
      platform: "darwin",
      systemHome,
      env: {},
      dataDir,
      botId: "bot-1",
      writeRoots: [botHome],
      denyWriteRoots: [previousPeriod, unrelatedReadonly],
      readRoots: [],
      allowances: emptyAllowances,
      tempDir,
      signal: new AbortController().signal,
    });

    const allowWrite = config.filesystem.allowWrite.map((entry) =>
      typeof entry === "string" ? entry : entry.path,
    );
    const denyWrite = config.filesystem.denyWrite.map((entry) =>
      typeof entry === "string" ? entry : entry.path,
    );
    expect(allowWrite).toContain(botHome);
    expect(denyWrite).toContain(previousPeriod);
    expect(denyWrite).not.toContain(unrelatedReadonly);
  });

  it("refuses a denyWriteRoot that covers or equals a writeRoot", async () => {
    const base = await makeTempDir();
    const systemHome = join(base, "user-home");
    const dataDir = join(base, "data");
    const tempDir = join(base, "temp");
    const workspace = join(base, "workspace");
    const child = join(workspace, "sub");
    await Promise.all([
      mkdir(systemHome, { recursive: true }),
      mkdir(dataDir, { recursive: true }),
      mkdir(tempDir, { recursive: true }),
      mkdir(child, { recursive: true }),
    ]);

    await expect(
      externalAgentSandboxConfig({
        platform: "darwin",
        systemHome,
        env: {},
        dataDir,
        writeRoots: [child],
        denyWriteRoots: [workspace],
        readRoots: [],
        allowances: emptyAllowances,
        tempDir,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ name: ExecError.name, code: "outside_workplace" });
  });
});

import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  opendir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExecError } from "../core/types.ts";
import { linuxGitWriteDenies } from "../git/git-protected-paths.ts";
import { startExternalAgent } from "./external-agent-process.ts";
import { externalAgentSandboxConfig } from "./external-agent-sandbox.ts";

// Exercise both profile builders without host binaries, /proc or shared temp folders.
vi.mock("../sandbox/sandbox-config.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sandbox/sandbox-config.ts")>()),
  createSandboxDependencies: () => ({
    dependencies: async () => ({ rg: "/bin/rg", helper: "/bin/apply-seccomp" }),
  }),
}));
vi.mock("../sandbox/temp-boundary.ts", () => ({
  commandTempBoundary: async () => ({ denyRead: [], allowRead: [], denyWrite: [] }),
}));
vi.mock("../git/git-protected-paths.ts", () => ({ linuxGitWriteDenies: vi.fn(async () => []) }));
vi.mock("../git/git-init-sandbox.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../git/git-init-sandbox.ts")>()),
  gitDefaultWriteDenies: async () => [],
}));
vi.mock("./wsl-agent-process.ts", () => ({ startWslExternalAgent: vi.fn() }));
vi.mock("../connectors/connector-unisolated.ts", () => ({
  startUnisolatedConnectorServer: vi.fn(),
}));

const created: string[] = [];
const allowances = { readWrite: [], readOnly: [], machLookup: [], unixSockets: [], network: [] };

async function fixture(platform: "darwin" | "linux") {
  const base = await realpath(await mkdtemp(join(tmpdir(), "pibot-agent-sandbox-")));
  created.push(base);
  const systemHome = join(base, "user-home");
  const dataDir = join(base, "data");
  const tempDir = join(base, "temp");
  const root = join(dataDir, "bots", "bot-1", "home");
  const previous = join(root, ".pibot", "out", "daily[1]", "2026-12-23");
  const outside = join(base, "outside");
  for (const dir of [systemHome, tempDir, previous, outside]) await mkdir(dir, { recursive: true });
  const input = {
    platform,
    systemHome,
    env: {},
    dataDir,
    botId: "bot-1",
    writeRoots: [root],
    denyWriteRoots: [previous],
    readRoots: [],
    allowances,
    tempDir,
    signal: new AbortController().signal,
  };
  return { root, previous, outside, input };
}

afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe.each(["darwin", "linux"] as const)("%s external agent sandbox", (platform) => {
  it("uses SRT's literal ancestor protection without denying the next period", async () => {
    const { root, previous, outside, input } = await fixture(platform);
    const { filesystem } = await externalAgentSandboxConfig({
      ...input,
      denyWriteRoots: [previous, outside],
    });
    expect(filesystem.allowWrite).toContainEqual({ path: root, literal: true });
    expect(filesystem.denyWrite).toContainEqual({ path: previous, literal: true });
    for (const path of [outside, dirname(previous), dirname(dirname(previous)), root])
      expect(filesystem.denyWrite).not.toContainEqual({ path, literal: true });
    if (platform === "linux") {
      const scan = vi.mocked(linuxGitWriteDenies).mock.calls[0]?.[0];
      // Read, so that Git folders it points to are pinned too.
      expect(scan?.permitsRead(join(previous, ".git"))).toBe(true);
      expect(scan?.permitsRead(join(root, "other", ".git"))).toBe(true);
    }
  });

  it("refuses a deny that covers or equals any write root", async () => {
    const { root, input } = await fixture(platform);
    for (const denied of [root, dirname(root)])
      await expect(
        externalAgentSandboxConfig({ ...input, denyWriteRoots: [denied] }),
      ).rejects.toMatchObject({ code: "outside_workplace" });
  });

  it("protects a writable hard link to the previous period", async () => {
    const { root, previous, input } = await fixture(platform);
    const file = join(previous, "report");
    const alias = join(root, "alias");
    await writeFile(file, "report");
    await link(file, alias);
    await expect(externalAgentSandboxConfig(input)).rejects.toMatchObject({
      code: "outside_workplace",
      reason: "write_path_hardlink",
    });
  });

  it("starts although other files in the writable folder are hard-linked", async () => {
    const { root, input } = await fixture(platform);
    await writeFile(join(root, "a"), "a");
    await link(join(root, "a"), join(root, "b"));
    await expect(externalAgentSandboxConfig(input)).resolves.toBeDefined();
  });

  it("refuses a second name outside the scanned folders", async () => {
    const { previous, outside, input } = await fixture(platform);
    await writeFile(join(previous, "report"), "report");
    await link(join(previous, "report"), join(outside, "alias"));
    await expect(externalAgentSandboxConfig(input)).rejects.toMatchObject({
      code: "outside_workplace",
      reason: "write_path_hardlink",
    });
  });

  it("propagates a scan limit instead of launching with a partial scan", async () => {
    const { input } = await fixture(platform);
    await expect(
      externalAgentSandboxConfig({
        ...input,
        aliasFileSystem: {
          lstat,
          realpath,
          opendir: async () => {
            throw new ExecError("isolation_scan_limit");
          },
        },
      }),
    ).rejects.toMatchObject({ code: "isolation_scan_limit" });
  });

  it("refuses a denied folder linked outside the workspace", async () => {
    const { previous, outside, input } = await fixture(platform);
    await rename(previous, `${previous}-old`);
    await symlink(outside, previous, "junction");
    await expect(externalAgentSandboxConfig(input)).rejects.toMatchObject({
      code: "outside_workplace",
      reason: "workspace_root_alias",
    });
  });

  it("rechecks the denied path after a parent is replaced during the scan", async () => {
    const { previous, outside, input } = await fixture(platform);
    const parent = dirname(previous);
    await mkdir(join(outside, "2026-12-23"));
    const open = vi.fn(opendir).mockImplementationOnce(async (path) => {
      await rename(parent, `${parent}-old`);
      await symlink(outside, parent, "junction");
      return opendir(path);
    });
    await expect(
      externalAgentSandboxConfig({ ...input, aliasFileSystem: { lstat, realpath, opendir: open } }),
    ).rejects.toMatchObject(
      // macOS: the scan of the folder itself notices it. Linux: the scan of the writable folder ran
      // first, the check after the scans notices it.
      platform === "darwin"
        ? { code: "isolation_unavailable" }
        : { code: "outside_workplace", reason: "workspace_identity_changed" },
    );
  });
});

it.each([
  ["darwin", "unisolated", false],
  ["linux", "unisolated", false],
  ["linux", "sandbox", false],
  ["win32", "unisolated", false],
  ["win32", "sandbox", false],
  ["win32", "sandbox", true],
  ["win32", "unisolated", true],
  ["linux", "sandbox", true],
] as const)("refuses dispatch (%s, %s, WSL %s)", async (platform, isolation, wsl) => {
  await expect(
    startExternalAgent({
      platform,
      isolation,
      ...(wsl ? { wsl: { distro: "Ubuntu" } } : {}),
      program: { kind: "program", path: "/agent", args: [] },
      cwd: "/work",
      env: {},
      tempDir: "/temp",
      signal: new AbortController().signal,
      sandbox: {
        systemHome: "/home",
        dataDir: "/data",
        tempDir: "/temp",
        env: {},
        writeRoots: ["/work"],
        denyWriteRoots: ["/work/previous"],
        readRoots: [],
        allowances,
      },
    }),
  ).rejects.toMatchObject({ code: "outside_workplace", reason: "profile_write_root" });
});

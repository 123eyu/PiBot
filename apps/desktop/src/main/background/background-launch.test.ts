import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { launchBackground } from "./background-launch.ts";
import type { WindowsBackgroundSecurity } from "./windows-background-security.ts";
import { WindowsSecurityError } from "./windows-security-diagnostics.ts";

const mocks = vi.hoisted(() => ({
  secure: vi.fn(),
  watch: vi.fn(),
  connect: vi.fn(),
  spawn: vi.fn(),
}));
vi.mock("node:fs", async (actual) => ({
  ...(await actual<typeof import("node:fs")>()),
  watch: mocks.watch,
}));
vi.mock("node:child_process", async (actual) => ({
  ...(await actual<typeof import("node:child_process")>()),
  spawn: mocks.spawn,
}));
vi.mock("./background-directory.ts", () => ({
  assertBackgroundSocketFits: vi.fn(),
  secureDirectory: mocks.secure,
  readDescriptor: async () => {
    throw Object.assign(new Error("missing"), { code: "ENOENT" });
  },
}));
vi.mock("./background-connection.ts", () => ({ connectBackground: mocks.connect }));

const refused = new WindowsSecurityError("security_rejected", "ancestor_replaceable");
const launch = () =>
  launchBackground({
    dataDir: "test-data",
    version: "test",
    dev: true,
    owner: { file: "unused", args: [] },
    env: {},
    receive() {},
    closed() {},
    logger: { warn() {} },
    windows: {} as WindowsBackgroundSecurity,
    signal: AbortSignal.timeout(3000),
  });

describe("background startup directory trust", () => {
  afterEach(() => vi.resetAllMocks());

  it("surfaces a directory refusal before discovery or spawning", async () => {
    mocks.secure.mockRejectedValue(refused);
    await expect(launch()).rejects.toBe(refused);
    expect(mocks.watch).not.toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it("retries a timeout and permits polling only after verification", async () => {
    mocks.secure
      .mockRejectedValueOnce(new WindowsSecurityError("timeout"))
      .mockResolvedValue("verified");
    mocks.watch.mockImplementation(() => {
      throw new Error("watch unavailable");
    });
    const connection = { control: async () => ({}) };
    mocks.connect.mockResolvedValue(connection);
    await expect(launch()).resolves.toBe(connection);
    expect(mocks.secure).toHaveBeenCalledTimes(2);
    expect(mocks.watch).toHaveBeenCalledWith("verified", expect.any(Function));
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it("rechecks trust before restarting an owner that exited without a claim", async () => {
    mocks.secure.mockResolvedValueOnce("verified").mockRejectedValue(refused);
    mocks.connect.mockRejectedValue(Object.assign(new Error("missing"), { code: "ENOENT" }));
    mocks.spawn.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { unref() {} });
      queueMicrotask(() => child.emit("exit", 0));
      return child;
    });
    await expect(launch()).rejects.toBe(refused);
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    expect(mocks.secure).toHaveBeenCalledTimes(2);
  });
});

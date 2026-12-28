import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { VersionCache } from "./detect/detect.ts";
import { ExternalAgentsService, type ServiceDeps } from "./service.ts";

it("finishes queued version writes but ignores detection results arriving after shutdown", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pibot-version-test-"));
  try {
    const file = join(dir, "versions.json");
    const cache = new VersionCache(file);
    const writing = cache.set("known", "1");
    await cache.close();
    await writing;
    await cache.set("late", "2");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ known: "1" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("cancels detection and publishes no result after the service shuts down", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pibot-detect-test-"));
  try {
    const service = new ExternalAgentsService({
      dataDir: dir,
      tempDir: dir,
      platform: "darwin",
    } as ServiceDeps);
    const started = Promise.withResolvers<AbortSignal>();
    const finish = Promise.withResolvers<void>();
    const notify = vi.fn();
    vi.spyOn(service, "detect").mockImplementation(async (signal) => {
      started.resolve(signal);
      await finish.promise;
      return [];
    });
    const refresh = service.refreshDetection(notify).catch(() => undefined);
    const signal = await started.promise;
    const stopped = service.dispose();
    finish.resolve();
    await Promise.all([stopped, refresh]);
    expect(signal.aborted).toBe(true);
    expect(notify).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

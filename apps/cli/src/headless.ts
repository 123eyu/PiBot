// Own the headless brain and its exclusive data-directory claim.
import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, realpath, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { startBrain } from "@pibot/brain-app";
import type { ExecutionTarget } from "@pibot/execution";
import { requireContainerVolume } from "@pibot/execution/container-volume";
import { sameFile } from "@pibot/execution/file-identity";
import type { ExecutionLocationTarget } from "@pibot/protocol";
import { createPeer, Events, Methods, type Peer } from "@pibot/protocol";
import { appDataDirReason } from "./data-dir-guard.ts";
import { cliHost } from "./host.ts";
import { portPair } from "./port-pair.ts";
import { removeStaleClaim } from "./stale-claim.ts";

export class HeadlessError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

async function writeClaimFile(path: string, body: string) {
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(body);
    await file.sync();
    return await file.stat({ bigint: true });
  } finally {
    await file.close();
  }
}

async function writeContainerClaim(path: string, body: string) {
  const staging = `${path}.${randomUUID()}.tmp`;
  try {
    // Publish only after the metadata is complete, so a killed process never leaves a half claim.
    const identity = await writeClaimFile(staging, body);
    await link(staging, path);
    return identity;
  } finally {
    await unlink(staging).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

/** Recover only a dead owner's claim and retain exclusive ownership throughout startup. */
async function claimDirectory(dataDir: string, container: boolean) {
  if (appDataDirReason(dataDir)) throw new HeadlessError("app_data_dir");
  if (container) await requireContainerVolume(dataDir);
  else await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const root = await realpath(dataDir);
  try {
    await lstat(join(root, "background-runtime", "owner.json"));
    throw new HeadlessError("app_data_dir");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const path = join(root, "headless-owner.lock");
  const body = JSON.stringify({
    pid: process.pid,
    version: 1,
    ...(container ? { container } : {}),
  });
  const claim = () => (container ? writeContainerClaim(path, body) : writeClaimFile(path, body));
  const identity = await claim()
    .catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST" || !(await removeStaleClaim(root, path, container))) throw error;
      return claim();
    })
    .catch(() => {
      throw new HeadlessError("data_dir_busy");
    });
  const release = async () => {
    const current = await lstat(path, { bigint: true });
    if (!sameFile(current, identity) || !current.isFile())
      throw new HeadlessError("data_dir_claim_changed");
    await unlink(path);
  };
  return { root, release };
}

/** The client Peer's method table is too large for TypeScript to serialize as an inferred type. */
export interface Headless {
  client: Peer<typeof Methods, typeof Events>;
  ready: Promise<void>;
  readonly closed: boolean;
  isolationStatus(signal: AbortSignal): Promise<import("@pibot/execution").IsolationStatus>;
  stop(): Promise<void>;
}

/** Shared headless host and port lifecycle; only a certified brain stop releases the writer claim. */
export function createHeadless(
  dataDir: string,
  options?: {
    /** Docker serving must prove it holds the volume-wide lock before reclaiming its data. */
    container?: boolean;
    /** Set only by the dedicated stdio ACP entry; callers cannot set this via RPC. */
    requestSource?: "acp";
    prepare?: (
      dataDir: string,
    ) => Promise<
      Pick<Parameters<typeof startBrain>[0], "host" | "remote" | "resident" | "version">
    >;
    pickFolder?: ReturnType<typeof cliHost>["pickFolder"];
    modelRequest?: Parameters<typeof startBrain>[0]["modelRequest"];
    executionTarget?: ExecutionTarget;
    executionLocation?: {
      target: ExecutionLocationTarget;
      platform: "darwin" | "linux" | "win32";
    };
  },
): Headless {
  const [brainPort, clientPort] = portPair();
  const client = createPeer(clientPort, { methods: Methods, events: Events });
  let brain: Awaited<ReturnType<typeof startBrain>> | undefined;
  let release: (() => Promise<void>) | undefined;
  let stopped: Promise<void> | undefined;
  let closing = false;
  const ready = (async () => {
    const claimed = await claimDirectory(resolve(dataDir), options?.container === true);
    release = claimed.release;
    if (closing) return;
    let prepared: Partial<Parameters<typeof startBrain>[0]>;
    try {
      if (!options?.prepare) {
        try {
          await lstat(join(claimed.root, "resident-key"));
          throw new HeadlessError("resident_data_dir");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      prepared = (await options?.prepare?.(claimed.root)) ?? {};
    } catch (error) {
      await release();
      release = undefined;
      throw error;
    }
    if (closing) return;
    const { startBrain } = await import("@pibot/brain-app");
    if (closing) return;
    brain = await startBrain({
      port: brainPort,
      requestSource: options?.requestSource ? () => options.requestSource : undefined,
      modelRequest: options?.modelRequest,
      host: cliHost({ pickFolder: options?.pickFolder }),
      executionTarget: options?.executionTarget,
      executionLocation: options?.executionLocation,
      // pi returns canonical session filenames; a symlink spelling here would fail its stored
      // relative-path check (notably /tmp and /var on macOS).
      dataDir: claimed.root,
      version: "cli",
      platform: process.platform,
      ...(process.env.PIBOT_STALL_DETECT === "1" ? { stallDetect: true } : {}),
      ...prepared,
    });
  })();
  // An MCP client can disconnect before its first tool awaits startup.
  void ready.catch(() => undefined);
  return {
    client,
    ready,
    async isolationStatus(signal) {
      await ready;
      if (!brain || closing) throw new HeadlessError("brain_unavailable");
      return brain.isolationStatus(signal);
    },
    get closed() {
      return closing;
    },
    stop() {
      closing = true;
      stopped ??= (async () => {
        try {
          await ready.catch((error) => {
            // No claim means startup never acquired a writer. A failed brain startup after
            // acquisition remains uncertain and must retain its claim instead.
            if (release) throw error;
          });
          await brain?.stop();
          await release?.();
        } finally {
          client.dispose();
        }
      })();
      return stopped;
    },
  };
}

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AliveState, EnvManifest, OwnerProcessSnapshot } from "./types.ts";

// Avoid the default ui:drive port (9333) and common manual retest port (9336).
const RESERVED_PORTS = new Set([9333, 9336]);

export async function pickFreeLoopbackPort(
  exclude: ReadonlySet<number> = new Set(),
): Promise<number> {
  for (let attempt = 0; attempt < 25; attempt++) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.unref();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        const chosen = typeof addr === "object" && addr ? addr.port : 0;
        server.close((closeErr) => {
          if (closeErr) reject(closeErr);
          else resolve(chosen);
        });
      });
    });
    if (port >= 1024 && !RESERVED_PORTS.has(port) && !exclude.has(port)) return port;
  }
  throw new Error("Could not allocate a free loopback port on 127.0.0.1");
}

export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, filePath);
}

export async function readJsonFile<T>(filePath: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function readAliveState(aliveFile: string): Promise<AliveState | undefined> {
  const value = await readJsonFile<Partial<AliveState>>(aliveFile);
  if (value?.version !== 1 || !value.app || typeof value.app.pid !== "number") {
    return undefined;
  }
  return value as AliveState;
}

export async function readEnvManifest(envFile: string): Promise<EnvManifest | undefined> {
  const value = await readJsonFile<Partial<EnvManifest>>(envFile);
  if (value?.version !== 1 || typeof value.envDir !== "string") return undefined;
  return value as EnvManifest;
}

export async function removeAliveFile(aliveFile: string): Promise<void> {
  await rm(aliveFile, { force: true });
}

/**
 * Reads only the numeric PIDs from `<dataDir>/background-runtime/owner.json`. Never returns or
 * logs the owner's authentication token.
 */
export async function readOwnerPids(dataDir: string): Promise<OwnerProcessSnapshot | undefined> {
  const descriptorPath = join(dataDir, "background-runtime", "owner.json");
  try {
    const raw = JSON.parse(await readFile(descriptorPath, "utf8")) as {
      pid?: unknown;
      utilityPid?: unknown;
    };
    if (typeof raw.pid !== "number" || !Number.isSafeInteger(raw.pid) || raw.pid <= 0) {
      return undefined;
    }
    const utilityPid =
      typeof raw.utilityPid === "number" &&
      Number.isSafeInteger(raw.utilityPid) &&
      raw.utilityPid > 0
        ? raw.utilityPid
        : null;
    return { pid: raw.pid, utilityPid };
  } catch {
    // Missing or unreadable while owner is starting/stopping.
    return undefined;
  }
}

export async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolve(hash.digest("hex")));
  });
}

export async function probeCdpVersion(
  port: number,
  signal: AbortSignal,
): Promise<{ browser?: string; webSocketDebuggerUrl?: string } | undefined> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(1_500)]),
      redirect: "error",
    });
    if (!response.ok) return undefined;
    const body = (await response.json()) as {
      Browser?: unknown;
      webSocketDebuggerUrl?: unknown;
    };
    return {
      browser: typeof body.Browser === "string" ? body.Browser : undefined,
      webSocketDebuggerUrl:
        typeof body.webSocketDebuggerUrl === "string" ? body.webSocketDebuggerUrl : undefined,
    };
  } catch {
    // Endpoint is not accepting connections yet or process is down.
    return undefined;
  }
}

export async function waitForCdpReady(
  port: number,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<{ browser?: string; webSocketDebuggerUrl?: string } | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const version = await probeCdpVersion(port, signal);
    if (version?.webSocketDebuggerUrl) return version;
    await delay(200, undefined, { signal });
  }
  return undefined;
}

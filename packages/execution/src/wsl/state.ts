import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, win32 } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import { WslError } from "./host.ts";
import { wslPath } from "./paths.ts";

export interface WslPaths {
  runtimes: string;
  install: string;
  state: string;
}

export function wslPaths(dataDir: string): WslPaths {
  wslPath(dataDir);
  const runtimes = win32.join(dataDir, "runtimes");
  return {
    runtimes,
    install: win32.join(runtimes, "wsl"),
    state: win32.join(runtimes, "wsl-state"),
  };
}

export async function pathInfo(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new WslError("wsl_state_invalid");
  }
}

export async function privateDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await pathInfo(path))?.isDirectory()) throw new WslError("wsl_state_invalid");
}

export async function readWslState<T>(path: string, schema: z.ZodType<T>): Promise<T | undefined> {
  const info = await pathInfo(path);
  if (!info) return undefined;
  if (!info.isFile() || info.size > 8192) throw new WslError("wsl_state_invalid");
  try {
    return schema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch {
    throw new WslError("wsl_state_invalid");
  }
}

export async function saveWslState(path: string, value: object) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function withWslLock<T>(paths: WslPaths, signal: AbortSignal, use: () => Promise<T>) {
  signal.throwIfAborted();
  await privateDirectory(paths.runtimes);
  await privateDirectory(paths.state);
  const lock = join(paths.state, "lifecycle.sqlite");
  const info = await pathInfo(lock);
  if (info && !info.isFile()) throw new WslError("wsl_state_invalid");

  // SQLite's OS lock is released on process exit, so an interrupted setup can be retried.
  const db = new DatabaseSync(lock);
  try {
    try {
      db.exec("BEGIN IMMEDIATE");
    } catch (error) {
      if ((error as { errcode?: number }).errcode === 5) throw new WslError("wsl_busy");
      throw new WslError("wsl_state_invalid");
    }
    signal.throwIfAborted();
    return await use();
  } finally {
    db.close();
  }
}

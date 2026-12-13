import { copyFile, lstat, mkdir, readdir, symlink } from "node:fs/promises";
import { join } from "node:path";

const APP_LOG_DIRS = [
  { source: "gui-logs", target: "gui-logs" },
  { source: "host-logs", target: "host-logs" },
  { source: "logs", target: "brain-logs" },
] as const;

const SAFE_LOG_FILE = /\.(?:log|jsonl|txt)$/i;

/**
 * Ensures `<envDir>/logs` exists and links app log directories on POSIX so operators can inspect
 * stdout/stderr and structured logs from one folder while the test copy is running.
 */
export async function prepareLogDirectory(
  logsDir: string,
  dataDir: string,
  platform: NodeJS.Platform,
): Promise<void> {
  await mkdir(logsDir, { recursive: true, mode: 0o700 });
  if (platform === "win32") return;
  for (const entry of APP_LOG_DIRS) {
    const source = join(dataDir, entry.source);
    const linkPath = join(logsDir, entry.target);
    await mkdir(source, { recursive: true, mode: 0o700 });
    const existing = await lstat(linkPath).catch(() => undefined);
    if (!existing) {
      await symlink(source, linkPath, "dir").catch(() => {
        // Symlink creation is convenience only; collectLogs still copies files explicitly.
      });
    }
  }
}

async function copySafeLogFiles(sourceDir: string, destDir: string): Promise<number> {
  const entries = await readdir(sourceDir, { withFileTypes: true }).catch(() => []);
  let copied = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !SAFE_LOG_FILE.test(entry.name)) continue;
    await mkdir(destDir, { recursive: true, mode: 0o700 });
    await copyFile(join(sourceDir, entry.name), join(destDir, entry.name));
    copied++;
  }
  return copied;
}

export interface LogCollectionResult {
  snapshotDir: string;
  copiedFiles: number;
  sources: Record<string, number>;
}

/**
 * Copies only structured log files (`.log`, `.jsonl`, `.txt`) and `env.json` into a single
 * timestamped bundle under `<envDir>/logs/collected-<stamp>`. Never copies SQLite databases,
 * `owner.json`, or `browser-extension.json` tokens.
 */
export async function collectEnvironmentLogs(options: {
  envDir: string;
  dataDir: string;
  logsDir: string;
  envFile: string;
  label?: string;
}): Promise<LogCollectionResult> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const folderName = options.label ? `collected-${options.label}-${stamp}` : `collected-${stamp}`;
  const snapshotDir = join(options.logsDir, folderName);
  await mkdir(snapshotDir, { recursive: true, mode: 0o700 });

  const sources: Record<string, number> = {};
  let copiedFiles = 0;

  for (const entry of APP_LOG_DIRS) {
    const count = await copySafeLogFiles(
      join(options.dataDir, entry.source),
      join(snapshotDir, entry.target),
    );
    sources[entry.target] = count;
    copiedFiles += count;
  }

  let stdioCount = 0;
  for (const name of [
    "app.stdout.log",
    "app.stderr.log",
    "browser.stdout.log",
    "browser.stderr.log",
  ]) {
    const from = join(options.logsDir, name);
    try {
      const info = await lstat(from);
      if (info.isFile()) {
        await copyFile(from, join(snapshotDir, name));
        stdioCount++;
        copiedFiles++;
      }
    } catch {
      // Optional log file (e.g. when browser was disabled) may not exist.
    }
  }
  sources.stdio = stdioCount;

  try {
    const info = await lstat(options.envFile);
    if (info.isFile()) {
      await copyFile(options.envFile, join(snapshotDir, "env.json"));
      copiedFiles++;
    }
  } catch {
    // env.json may not exist if collection runs before first start.
  }

  return { snapshotDir, copiedFiles, sources };
}

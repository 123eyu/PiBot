import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import { promisify } from "node:util";
import { ExecError } from "../core/types.ts";

const execFileAsync = promisify(execFile);

/**
 * Moves a verified local file or directory to the operating system's Trash / Recycle Bin without
 * requiring Electron's `shell.trashItem` (used by headless/runner hosts and as a fallback).
 * Returns an explicit `trash_unsupported` error when the platform lacks a Trash mechanism.
 */
export async function moveToOsTrash(
  targetPath: string,
  platform: NodeJS.Platform,
  signal: AbortSignal,
): Promise<{ trashed: true }> {
  const budget = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  budget.throwIfAborted();
  if (platform === "darwin") {
    try {
      await execFileAsync(
        "/usr/bin/osascript",
        [
          "-l",
          "JavaScript",
          "-e",
          'function run(argv) { Application("Finder").delete(Path(argv[0])); }',
          targetPath,
        ],
        { signal: budget, timeout: 20_000 },
      );
      return { trashed: true };
    } catch {
      budget.throwIfAborted();
      throw new ExecError("file_failed", "unsupported_platform");
    }
  }
  if (platform === "win32") {
    let isDir = false;
    try {
      isDir = (await lstat(targetPath)).isDirectory();
    } catch {
      throw new ExecError("file_not_found");
    }
    const script = isDir
      ? "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:PIBOT_TRASH_TARGET, 'OnlyErrorDialogs', 'SendToRecycleBin')"
      : "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:PIBOT_TRASH_TARGET, 'OnlyErrorDialogs', 'SendToRecycleBin')";
    try {
      await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        signal: budget,
        timeout: 20_000,
        env: { ...process.env, PIBOT_TRASH_TARGET: targetPath },
      });
      return { trashed: true };
    } catch {
      budget.throwIfAborted();
      throw new ExecError("file_failed", "unsupported_platform");
    }
  }
  if (platform === "linux") {
    try {
      await execFileAsync("gio", ["trash", "--", targetPath], {
        signal: budget,
        timeout: 20_000,
      });
      return { trashed: true };
    } catch {
      budget.throwIfAborted();
      throw new ExecError("file_failed", "unsupported_platform");
    }
  }
  throw new ExecError("file_failed", "unsupported_platform");
}

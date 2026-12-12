import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, mkdir, readdir, rm, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";

/**
 * Chat attachments are stored under Pi Bot's own name (`<uuid>.txt`), and a page reads the name
 * of the file it is given. An upload of one hands the page a link (or, where links are not
 * possible, a copy) named as the person's file, in a folder private to the run. The folder sits
 * in Pi Bot's data folder, on the attachment's volume, and goes when the run finishes.
 */
const ROOT = "browser-uploads";
/** Leftovers of a run that never finished (a crash) are removed by a later upload. */
const STALE_MS = 24 * 60 * 60 * 1000;
const MAX_NAME_BYTES = 200;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;

export function uploadStagingDir(dataDir: string, runId: string) {
  // The run id is not a file name; its hash is.
  return join(dataDir, ROOT, createHash("sha256").update(runId).digest("hex").slice(0, 32));
}

/**
 * A name the platform can hold and a page sees as one plain file name. Separators and control
 * characters never survive; on Windows neither do `<>:"|?*`, trailing dots or spaces, nor the
 * reserved device names. Undefined when nothing usable is left.
 */
export function uploadFileName(
  name: string,
  platform: "darwin" | "linux" | "win32",
): string | undefined {
  let value = name
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/[\\/]/g, "_")
    .trim();
  if (Buffer.byteLength(value) > MAX_NAME_BYTES) {
    // Keep the extension: it is what the site checks the file type by.
    const extension = extname(value);
    const keep = Buffer.byteLength(extension) < 32 ? extension : "";
    let stem = "";
    let bytes = Buffer.byteLength(keep);
    for (const char of value.slice(0, value.length - keep.length)) {
      bytes += Buffer.byteLength(char);
      if (bytes > MAX_NAME_BYTES) break;
      stem += char;
    }
    value = stem.trim() ? stem.trim() + keep : "";
  }
  if (platform === "win32") {
    value = value.replace(/[<>:"|?*]/g, "_").replace(/[. ]+$/, "");
    if (WINDOWS_RESERVED.test(value.split(".")[0]?.trim() ?? "")) value = `_${value}`;
  }
  return value && value !== "." && value !== ".." ? value : undefined;
}

/**
 * The paths to hand the page: `files[i].name` set means stage `files[i].path` under that name.
 * Each call gets its own folder (and each file its own subfolder), so two files with one name
 * never collide. Returns the paths and the staged files, which the page's read roots must open.
 */
export async function stageUploads(
  dataDir: string,
  runId: string,
  files: readonly { path: string; name: string | null }[],
  platform: "darwin" | "linux" | "win32",
  signal: AbortSignal,
): Promise<{ paths: string[]; staged: string[] }> {
  const wanted = files.map((file) => {
    const name = file.name === null ? undefined : uploadFileName(file.name, platform);
    return name && name !== basename(file.path) ? name : undefined;
  });
  if (!wanted.some(Boolean)) return { paths: files.map((file) => file.path), staged: [] };
  await sweepStale(join(dataDir, ROOT), runId, dataDir);
  const folder = join(uploadStagingDir(dataDir, runId), randomUUID());
  const paths: string[] = [];
  const staged: string[] = [];
  for (const [index, file] of files.entries()) {
    signal.throwIfAborted();
    const name = wanted[index];
    if (!name) {
      paths.push(file.path);
      continue;
    }
    const dir = join(folder, String(index));
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const target = join(dir, name);
    try {
      await link(file.path, target);
    } catch (error) {
      // A volume without hard links (FAT, some network shares) gets a copy instead.
      if (!isLinkUnsupported(error)) throw error;
      await copyFile(file.path, target, constants.COPYFILE_EXCL);
    }
    paths.push(target);
    staged.push(target);
  }
  return { paths, staged };
}

/** The run's staged files go with it; the attachment itself is untouched. */
export function removeStagedUploads(dataDir: string, runId: string) {
  return rm(uploadStagingDir(dataDir, runId), { recursive: true, force: true });
}

function isLinkUnsupported(error: unknown) {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "EXDEV" || code === "EPERM" || code === "ENOTSUP" || code === "EOPNOTSUPP";
}

async function sweepStale(root: string, runId: string, dataDir: string) {
  const own = basename(uploadStagingDir(dataDir, runId));
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    // No staging folder yet, or one this sweep cannot read: the sweep is best effort, and each
    // run still removes its own folder when it finishes.
    return;
  }
  const now = Date.now();
  for (const entry of entries) {
    if (entry === own) continue;
    const path = join(root, entry);
    const info = await stat(path).catch(() => undefined);
    if (info && now - info.mtimeMs > STALE_MS) await rm(path, { recursive: true, force: true });
  }
}

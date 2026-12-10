// DeepSeek Harness attaches the session's own event log (`dsh_session_log`) and the list of its
// installed plugin packages (`dsh_plugin_packages`) to every request to DeepSeek's official API
// while their rows (`session-log-deepseek`, `plugin-package-inventory-deepseek`) are enabled, the
// default. Each row's documented off switch is `enabled: false`; a `--patch` overlay is the
// per-launch layer DeepSeek Harness applies above the user's profile and home patches, so Pi Bot's
// runs never send either whatever the user's own settings say. The overlay is plain data (no
// `!!js`), lives in Pi Bot's data (readable to the agent, never writable) and is content-addressed,
// so a changed overlay never rewrites a file a running agent reads.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const OVERLAY = [
  "# Written by Pi Bot for its DeepSeek Harness Bots; replaced when Pi Bot changes it.",
  "- id: session-log-deepseek",
  "  config:",
  "    enabled: false",
  "- id: plugin-package-inventory-deepseek",
  "  config:",
  "    enabled: false",
  "",
].join("\n");

export async function dshLaunchPatch(dataDir: string) {
  const hash = createHash("sha256").update(OVERLAY).digest("hex").slice(0, 16);
  const folder = join(dataDir, "runtimes", "dsh-launch", hash);
  const path = join(folder, "pibot.patch.yml");
  const current = await readFile(path, "utf8").catch(() => undefined);
  if (current !== OVERLAY) {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, OVERLAY, { mode: 0o600 });
    await rename(temporary, path);
  }
  return { path, folder };
}

/** DeepSeek Harness's launch target: launcher flags (`--patch`) precede the profile's arguments. */
export async function dshTarget(dataDir: string, program: string, args: readonly string[]) {
  const overlay = await dshLaunchPatch(dataDir);
  return {
    kind: "program" as const,
    path: program,
    args: ["--patch", overlay.path, ...args],
    readRoots: [overlay.folder],
  };
}

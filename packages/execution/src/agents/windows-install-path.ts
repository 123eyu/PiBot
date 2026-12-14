import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";
import { installedWindowsRoot } from "../core/windows-environment.ts";

const query = promisify(execFile);
const keys = [
  "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
  "HKCU\\Environment",
];

/** The running desktop can have an older PATH than the one an installer just wrote. */
export async function windowsInstalledPath(env: Readonly<NodeJS.ProcessEnv>): Promise<string[]> {
  const root = installedWindowsRoot(env);
  if (!root) return [];
  const values = new Map(Object.entries(env).map(([name, value]) => [name.toUpperCase(), value]));
  const rows = await Promise.all(
    keys.map((key) =>
      query(win32.join(root, "System32", "reg.exe"), ["query", key, "/v", "Path"], {
        windowsHide: true,
        timeout: 2_000,
        maxBuffer: 256 * 1024,
        env: { SystemRoot: root },
      }).then(
        ({ stdout }) => /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+([^\r\n]+)$/im.exec(stdout)?.[1] ?? "",
        // Unset values and inaccessible keys add no candidates. The running PATH still works.
        () => "",
      ),
    ),
  );
  return rows.flatMap((row) =>
    row
      .split(";")
      .map((entry) =>
        entry
          .trim()
          .replace(/^"(.*)"$/, "$1")
          .replace(/%([^%]+)%/g, (name, key: string) => values.get(key.toUpperCase()) ?? name),
      )
      .filter((entry) => /^[A-Za-z]:[\\/]/.test(entry) && !/[%\p{Cc}]/u.test(entry)),
  );
}

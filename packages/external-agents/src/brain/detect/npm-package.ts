import { readFile } from "node:fs/promises";
import { join, win32 } from "node:path";
import type { AgentDescriptor } from "@pibot/external-agents-contract";

export type NodePackage = NonNullable<AgentDescriptor["nodePackage"]>;

/** The package folder of an entry script (`<root>/<bin>`), compared by path segments. */
function packageRoot(entry: string, bin: string, platform: string) {
  const parts = entry.split(platform === "win32" ? /[\\/]/ : /\//);
  const tail = bin.split("/");
  if (parts.length <= tail.length) return undefined;
  const ends = tail.every((part, index) => parts[parts.length - tail.length + index] === part);
  if (!ends) return undefined;
  // Cut by length (the separators are one character each) so a drive or UNC prefix stays intact.
  return entry.slice(0, entry.length - bin.length - 1) || undefined;
}

/** The package's own name and version, or undefined when the folder is not that package. */
async function packageVersion(root: string, pkg: NodePackage, platform: string) {
  const file = platform === "win32" ? win32.join(root, "package.json") : join(root, "package.json");
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as {
      name?: unknown;
      version?: unknown;
    };
    if (parsed.name !== pkg.name) return undefined;
    return typeof parsed.version === "string" && /^[0-9][0-9A-Za-z.+-]{0,60}$/.test(parsed.version)
      ? parsed.version
      : "";
  } catch {
    // No readable package.json there: not an install of this package.
    return undefined;
  }
}

/** A compiled binary can have the same basename as the npm entry. Check the package itself. */
export async function agentNodeVersion(entry: string, pkg: NodePackage, platform: string) {
  const root = packageRoot(entry, pkg.bin, platform);
  return root ? packageVersion(root, pkg, platform) : undefined;
}

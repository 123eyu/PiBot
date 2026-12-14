import type { Platform } from "../core/types.ts";
import { containsPath, pathApi } from "../paths/paths.ts";

/** Project-scoped Docker invocation (no host mounts, no privileged mode, no docker.sock). */
export const DOCKER_PROJECT_SAFE_REASON = "docker_project_confirmation";

const UNSAFE_FLAGS = new Set([
  "--privileged",
  "--cap-add",
  "--device",
  "--pid",
  "--ipc",
  "--uts",
  "--userns",
  "--security-opt",
  "--volumes-from",
]);

function isHostNetwork(flag: string, next: string | undefined): boolean {
  if (flag === "--network=host" || flag === "--net=host") return true;
  if ((flag === "--network" || flag === "--net") && next === "host") return true;
  return false;
}

function mountSource(spec: string, style: "volume" | "mount"): string | undefined {
  if (style === "volume") {
    // Format: [host_path:]container_path[:options]. Named volumes have no path separator or dot prefix.
    const idx = spec.indexOf(":");
    if (idx <= 0) return undefined;
    // Windows drive letter C:\foo:/app needs the second colon.
    const split = /^[A-Za-z]:[\\/]/.test(spec) ? spec.indexOf(":", 2) : idx;
    if (split <= 0) return undefined;
    return spec.slice(0, split);
  }
  for (const part of spec.split(",")) {
    const [k, v] = part.split("=", 2);
    if ((k === "source" || k === "src") && v) return v;
  }
  return undefined;
}

function isNamedVolume(source: string): boolean {
  return !source.includes("/") && !source.includes("\\") && !source.startsWith(".");
}

function mountInsideRoots(
  source: string,
  cwd: string,
  workplaceRoots: readonly string[],
  platform: Platform,
): boolean {
  if (isNamedVolume(source)) return true;
  if (source.includes("docker.sock") || source.includes("..")) return false;
  const api = pathApi(platform);
  const resolved = api.resolve(cwd, source);
  return workplaceRoots.some((root) => containsPath(root, resolved, platform));
}

/**
 * Verifies whether a Docker command stays confined to the current project folder:
 * - no `--privileged`, `--network host`, `--cap-add`, `--device`, `--pid/--ipc/--uts/--userns`
 * - no `docker.sock` mount
 * - every bind mount resolves strictly inside `workplaceRoots` (never home or `/`)
 */
export function isProjectScopedDocker(
  args: readonly string[],
  cwd: string,
  workplaceRoots: readonly string[],
  platform: Platform,
): boolean {
  if (!args.length || !workplaceRoots.length) return false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    const next = args[i + 1];
    if (arg.includes("docker.sock")) return false;
    if (isHostNetwork(arg, next)) return false;
    const eq = arg.indexOf("=");
    const flagName = eq > 0 ? arg.slice(0, eq) : arg;
    if (UNSAFE_FLAGS.has(flagName)) return false;
    if (arg === "-v" || arg === "--volume") {
      if (!next) return false;
      const src = mountSource(next, "volume");
      if (src && !mountInsideRoots(src, cwd, workplaceRoots, platform)) return false;
      i++;
      continue;
    }
    if (arg.startsWith("-v=") || arg.startsWith("--volume=")) {
      const src = mountSource(arg.slice(arg.indexOf("=") + 1), "volume");
      if (src && !mountInsideRoots(src, cwd, workplaceRoots, platform)) return false;
      continue;
    }
    if (arg === "--mount") {
      if (!next) return false;
      const src = mountSource(next, "mount");
      if (src && !mountInsideRoots(src, cwd, workplaceRoots, platform)) return false;
      i++;
      continue;
    }
    if (arg.startsWith("--mount=")) {
      const src = mountSource(arg.slice("--mount=".length), "mount");
      if (src && !mountInsideRoots(src, cwd, workplaceRoots, platform)) return false;
    }
  }
  return true;
}

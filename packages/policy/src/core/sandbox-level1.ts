import type { CommandAnalysis, Platform } from "./types.ts";

/** Explicit isolation proof supplied by execution; policy never guesses isolation. */
export type CommandIsolationKind = "srt" | "wsl2" | "srt_win" | "none";

/** True when execution proved an active OS sandbox (macOS/Linux SRT, probed WSL2, or Windows srt-win). */
export function isVerifiedSandbox(isolation: CommandIsolationKind | undefined): boolean {
  return isolation === "srt" || isolation === "wsl2" || isolation === "srt_win";
}

/** Command stayed inside a verified sandbox (reversible inside the working folder). */
export const SANDBOX_CONTAINED_REASON = "sandbox_contained";
/** File or folder explicitly shared by the person in this task (read or backed-up edit). */
export const USER_REFERENCED_REASON = "user_referenced";
/** Approved on this task's preflight needs card (in memory only, expires when the task ends). */
export const TASK_PREFLIGHT_REASON = "task_preflight_granted";
/** Project-folder trust grant remembered for this Bot and exact folder. */
export const PROJECT_TRUST_REASON = "project_folder_trusted";
/** Company/private package registry discovered from the user's global package manager config. */
export const USER_GLOBAL_REGISTRY_REASON = "user_global_registry_confirmation";
/** Opening an output file generated inside the working folder needs no card. */
export const WORKPLACE_ARTIFACT_OPEN_REASON = "workplace_artifact_open";
/** Explanation step recorded when a request follows reading untrusted web or email content. */
export const AFTER_UNTRUSTED_STEP = "after_untrusted_content";

const BUILD_AND_TEST_PROGRAMS = new Set([
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "pytest",
  "vitest",
  "jest",
  "mocha",
  "tsc",
  "biome",
  "eslint",
  "prettier",
  "ruff",
  "mypy",
  "flake8",
  "black",
  "cargo",
  "go",
  "mvn",
  "gradle",
  "dotnet",
  "make",
  "cmake",
  "ninja",
]);

const BUILD_SUBCOMMANDS = new Set([
  "test",
  "build",
  "check",
  "lint",
  "format",
  "typecheck",
  "fmt",
  "clippy",
  "vet",
  "compile",
  "verify",
  "run",
  "exec",
  "i",
  "install",
  "ci",
  "add",
  "sync",
]);

function baseName(program: string, platform: Platform): string {
  const leaf = program.replaceAll("\\", "/").split("/").at(-1) ?? program;
  return platform === "win32" ? leaf.toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, "") : leaf;
}

/**
 * Used only when the person switches the Permissions setting to the middle tier
 * ("readonly_and_build": read-only, build, test, and dependency install without asking).
 */
export function isReadonlyOrBuildCommand(
  analysis: CommandAnalysis | undefined,
  platform: Platform,
): boolean {
  if (!analysis?.commands.length) return false;
  if (analysis.readonly && !analysis.incomplete) return true;
  return analysis.commands.every(({ program, args }) => {
    const name = baseName(program, platform);
    if (!BUILD_AND_TEST_PROGRAMS.has(name)) return false;
    if (["npm", "pnpm", "yarn", "bun", "cargo", "go", "dotnet"].includes(name)) {
      const sub = args.find((arg) => !arg.startsWith("-"));
      return !sub || BUILD_SUBCOMMANDS.has(sub);
    }
    return true;
  });
}

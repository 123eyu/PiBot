import { rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { execCapture } from "../test-env/platform.ts";
import type { TargetRefInfo } from "./types.ts";

async function runGit(
  cwd: string,
  args: readonly string[],
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const result = await execCapture("git", ["-C", cwd, "-c", "core.quotepath=off", ...args], {
    timeoutMs: options.timeoutMs ?? 20_000,
    signal: options.signal,
  });
  return {
    code: result.code ?? 1,
    stdout: result.stdout.trimEnd(),
    stderr: result.stderr.trimEnd(),
  };
}

function validateRefName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("--base requires a non-empty local branch or ref name.");
  }
  // Reject leading hyphens and control/whitespace characters to prevent git option injection.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Rejecting ASCII control characters in user-supplied git refs.
  if (trimmed.startsWith("-") || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    throw new Error(`Invalid --base ref "${raw}". Provide a local branch or commit ref.`);
  }
  return trimmed;
}

export async function resolveBranchTipSha(
  repoRoot: string,
  branch: string,
  signal?: AbortSignal,
): Promise<{ commitSha: string; shortSha: string; commitSubject: string }> {
  const ref = validateRefName(branch);
  const rev = await runGit(
    repoRoot,
    ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`],
    {
      signal,
    },
  );
  if (rev.code !== 0 || !rev.stdout) {
    throw new Error(
      `Local ref "${ref}" could not be resolved to a commit: ${rev.stderr || "not found"}`,
    );
  }
  const commitSha = rev.stdout.trim();
  const subject = await runGit(repoRoot, ["log", "-1", "--format=%s", commitSha], { signal });
  return {
    commitSha,
    shortSha: commitSha.slice(0, 8),
    commitSubject: subject.code === 0 ? subject.stdout.trim() : "",
  };
}

export async function resolveTargetRef(
  cwd: string,
  baseArg: string | undefined,
  options: { watch: boolean; signal?: AbortSignal },
): Promise<TargetRefInfo> {
  const topRes = await runGit(cwd, ["rev-parse", "--show-toplevel"], { signal: options.signal });
  if (topRes.code !== 0 || !topRes.stdout) {
    throw new Error(`Not inside a git repository: ${topRes.stderr || cwd}`);
  }
  const repoRoot = resolve(topRes.stdout.trim());

  const commonRes = await runGit(
    repoRoot,
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { signal: options.signal },
  );
  if (commonRes.code !== 0 || !commonRes.stdout) {
    throw new Error(`Could not resolve git common dir: ${commonRes.stderr}`);
  }
  const commonRepoRoot = resolve(dirname(commonRes.stdout.trim()));

  const branchRes = await runGit(repoRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"], {
    signal: options.signal,
  });
  const currentBranch =
    branchRes.code === 0 && branchRes.stdout ? branchRes.stdout.trim() : undefined;

  const headRes = await runGit(repoRoot, ["rev-parse", "--verify", "HEAD^{commit}"], {
    signal: options.signal,
  });
  if (headRes.code !== 0 || !headRes.stdout) {
    throw new Error(`Could not resolve current HEAD commit: ${headRes.stderr}`);
  }
  const currentHeadSha = headRes.stdout.trim();

  const branch = baseArg !== undefined ? validateRefName(baseArg) : (currentBranch ?? "HEAD");
  if (options.watch && branch === "HEAD") {
    throw new Error(
      'Cannot use --watch on a detached HEAD without --base <branch>. Pass "--base <branch>".',
    );
  }

  const tip = await resolveBranchTipSha(repoRoot, branch, options.signal);
  const statusRes = await runGit(repoRoot, ["status", "--porcelain"], { signal: options.signal });
  const workingTreeDirty = statusRes.code === 0 && statusRes.stdout.trim().length > 0;

  return {
    branch,
    commitSha: tip.commitSha,
    shortSha: tip.shortSha,
    commitSubject: tip.commitSubject,
    currentHeadSha,
    currentBranch,
    workingTreeDirty,
    repoRoot,
    commonRepoRoot,
  };
}

export async function createDetachedWorktree(
  repoRoot: string,
  commitSha: string,
  worktreeDir: string,
  signal: AbortSignal,
): Promise<void> {
  const result = await runGit(
    repoRoot,
    ["worktree", "add", "--detach", "--quiet", worktreeDir, commitSha],
    { timeoutMs: 120_000, signal },
  );
  if (result.code !== 0) {
    throw new Error(
      `Failed to create temporary detached worktree at ${worktreeDir}: ${result.stderr || result.stdout || `exit_${result.code}`}`,
    );
  }
}

export async function removeDetachedWorktree(repoRoot: string, worktreeDir: string): Promise<void> {
  // Always use a fresh bounded timeout so worktree cleanup still succeeds after run abort/timeout.
  const cleanupSignal = AbortSignal.timeout(45_000);
  let removeError: string | undefined;
  try {
    const result = await runGit(repoRoot, ["worktree", "remove", "--force", worktreeDir], {
      timeoutMs: 30_000,
      signal: cleanupSignal,
    });
    if (result.code !== 0) {
      removeError = result.stderr || result.stdout || `exit_${result.code}`;
    }
  } catch (error) {
    removeError = error instanceof Error ? error.message : String(error);
  }

  await rm(worktreeDir, { recursive: true, force: true }).catch(() => {
    // Worktree directory may already have been removed by `git worktree remove`.
  });

  try {
    await runGit(repoRoot, ["worktree", "prune"], { timeoutMs: 15_000, signal: cleanupSignal });
  } catch {
    // Prune is best-effort after directory deletion; primary removal error (if any) is surfaced below.
  }

  if (removeError) {
    // Only fail if the directory still exists after fallback deletion.
    const { existsSync } = await import("node:fs");
    if (existsSync(worktreeDir)) {
      throw new Error(`Failed to clean up temporary worktree ${worktreeDir}: ${removeError}`);
    }
  }
}

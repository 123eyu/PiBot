import { lstat, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";
import {
  type QueueProcessOptions,
  type QueueResult,
  queueCommand,
  queuePnpm,
} from "./merge-queue-command.ts";
import { replayChangedAreas } from "./merge-queue-replay.ts";
import { fail, projectRoot } from "./process.ts";

const DEV = "dev/0.3.0";
const DEV_REF = `refs/heads/${DEV}`;
const HELP = `Usage: pnpm merge-queue <local-branch>... [--build <branch>=<path>]

Branches are checked in order against a snapshot of ${DEV} and preceding clean merges.
--build may be repeated to supply existing, matching test builds. For one branch,
--build <path> also works. Replay skips a branch with no test build.
`;

function buildPaths(branches: string[], values: string[]) {
  const builds = new Map<string, string>();
  for (const value of values) {
    const qualified = branches.filter((name) => value.startsWith(`${name}=`));
    const branch = qualified.sort((a, b) => b.length - a.length)[0];
    const name = branch ?? (branches.length === 1 ? branches[0] : undefined);
    const path = branch ? value.slice(branch.length + 1) : value;
    if (!name || !path || builds.has(name))
      throw new Error("Use one --build <branch>=<path> per branch.");
    builds.set(name, resolve(projectRoot, path));
  }
  return builds;
}

function git(args: string[], options: QueueProcessOptions, hooks?: string) {
  const config = hooks
    ? [
        "-c",
        `core.hooksPath=${hooks}`,
        "-c",
        "user.name=Pi Bot Merge Queue",
        "-c",
        "user.email=merge-queue@pibot.invalid",
        "-c",
        "commit.gpgSign=false",
      ]
    : [];
  return queueCommand("git", [...config, ...args], options, true);
}

function checked(result: QueueResult) {
  if (result.code !== 0) throw new Error(result.failure);
  return result.output.trimEnd();
}

function localTip(branch: string, options: QueueProcessOptions) {
  return git(["show-ref", "--verify", "--hash", `refs/heads/${branch}`], options);
}

async function pinBranch(branch: string, options: QueueProcessOptions) {
  const valid = await git(["check-ref-format", `refs/heads/${branch}`], options);
  if (valid.code !== 0) return undefined;
  const tip = await localTip(branch, options);
  return tip.code === 0 ? tip.output.trimEnd() : undefined;
}

interface QueueState {
  base: string;
  snapshot: QueueProcessOptions;
  temporary: string;
  hooks: string;
  store: string;
  pnpmCache: string;
  buildPaths: Map<string, string>;
}

async function linkPnpmCache(worktree: string, sharedCache: string) {
  const cache = join(worktree, ".cache");
  await mkdir(cache, { recursive: true });
  if (!(await lstat(cache)).isDirectory()) throw new Error("Candidate cache is not a directory.");
  // The repo's pnpm config reads registry metadata from .cache/pnpm. The content store by
  // itself cannot satisfy pnpm's offline lockfile verification.
  await symlink(
    sharedCache,
    join(cache, "pnpm"),
    process.platform === "win32" ? "junction" : "dir",
  );
}

async function testMerge(
  queue: QueueState,
  branch: string,
  tip: string,
  accepted: string,
  index: number,
): Promise<{ head?: string; summary: string }> {
  const worktree = join(queue.temporary, `candidate-${index}`);
  const child = { ...queue.snapshot, cwd: worktree };
  const undoCheckout = { ...queue.snapshot, signal: undefined };
  const report = (line: string) => console.log(`[${branch}] ${line}`);
  let registered = false;
  let stage = "worktree";
  try {
    checked(
      await git(
        ["worktree", "add", "--detach", "--quiet", worktree, accepted],
        queue.snapshot,
        queue.hooks,
      ),
    );
    registered = true;
    stage = "merge";
    const merge = await git(
      [
        "-c",
        "rerere.enabled=false",
        "-c",
        "rerere.autoupdate=false",
        "merge",
        "--no-ff",
        "--no-commit",
        "--no-edit",
        "--no-autostash",
        tip,
      ],
      child,
      queue.hooks,
    );
    if (merge.code !== 0) {
      const files = checked(await git(["diff", "--name-only", "--diff-filter=U", "-z"], child))
        .split("\0")
        .filter(Boolean);
      if (files.length) {
        return {
          summary: `conflict\n${files.map((file) => `  ${JSON.stringify(file)}`).join("\n")}`,
        };
      }
      throw new Error(merge.failure);
    }
    const needsCommit = await git(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], child);
    if (needsCommit.code === 0)
      checked(
        await git(
          ["commit", "--quiet", "--signoff", "-m", "chore(merge): rehearse queue candidate"],
          child,
          queue.hooks,
        ),
      );
    const head = checked(await git(["rev-parse", "HEAD"], child));
    const paths = checked(
      await git(["diff", "--name-only", "--no-renames", "-z", accepted, head, "--"], child),
    )
      .split("\0")
      .filter(Boolean);
    stage = "offline dependency install";
    if (head !== queue.base) {
      report("Installing from the shared store (offline)");
      await linkPnpmCache(worktree, queue.pnpmCache);
      checked(
        await queuePnpm(
          [
            "install",
            "--frozen-lockfile",
            "--offline",
            "--ignore-scripts",
            "--store-dir",
            queue.store,
          ],
          child,
        ),
      );
    }
    stage = "check:changed";
    report(`Checking changes against ${DEV}`);
    checked(await queuePnpm(["check:changed", DEV], child));
    stage = "acceptance:replay";
    const replay = await replayChangedAreas({
      paths,
      build: queue.buildPaths.get(branch),
      sourceRoot: projectRoot,
      child,
      out: join(queue.temporary, `replay-${index}`),
      report,
    });
    if (replay) checked(replay);
    return {
      head,
      summary: replay
        ? "clean (checks and replay passed)"
        : "clean (checks passed, replay skipped)",
    };
  } catch (error) {
    child.signal?.throwIfAborted();
    const detail = error instanceof Error ? error.message : String(error);
    return {
      summary: `checks failed (${stage}: ${stripVTControlCharacters(detail).split(/[\r\n]/)[0]})`,
    };
  } finally {
    if (registered)
      checked(await git(["worktree", "remove", "--force", worktree], undoCheckout, queue.hooks));
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      build: { type: "string", multiple: true },
    },
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  if (!positionals.length) throw new Error(HELP);
  const registeredBuilds = buildPaths(positionals, values.build ?? []);
  const controller = new AbortController();
  const abort = () => controller.abort(new Error("Merge queue interrupted"));
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => {
      const key = name.toUpperCase();
      return !key.startsWith("GIT_") && key !== "PIBOT_CHECK_SLOT_LEASE";
    }),
  );
  env.VITEST_MAX_WORKERS ??= "4";
  const source = { cwd: projectRoot, env, signal: controller.signal };
  let temporary: string | undefined;
  try {
    const base = checked(await git(["show-ref", "--verify", "--hash", DEV_REF], source));
    const tips = await Promise.all(positionals.map((branch) => pinBranch(branch, source)));
    const common = checked(
      await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], source),
    );
    const cache = join(projectRoot, ".cache");
    await mkdir(cache, { recursive: true });
    temporary = await mkdtemp(join(cache, "merge-queue-"));
    const cwd = join(temporary, "repo.git");
    const hooks = join(temporary, "no-hooks");
    await mkdir(hooks);
    // A local bare snapshot owns the test refs and worktrees. Git objects can be read from
    // the source repository without allowing a candidate check to move its actual dev ref.
    checked(
      await git(
        ["clone", "--bare", "--shared", "--quiet", "--", projectRoot, cwd],
        { ...source, env: { ...source.env, GIT_ALLOW_PROTOCOL: "file" } },
        hooks,
      ),
    );
    const snapshot = { ...source, cwd };
    checked(await git(["remote", "remove", "origin"], snapshot));
    checked(await git(["update-ref", DEV_REF, base], snapshot));
    const queue = {
      base,
      snapshot,
      temporary,
      hooks,
      store: join(dirname(common), ".pnpm-store"),
      pnpmCache: join(dirname(common), ".cache", "pnpm"),
      buildPaths: registeredBuilds,
    };
    console.log(`Merge queue against ${DEV} at ${base.slice(0, 12)}`);
    let accepted = base;
    let failed = false;
    for (const [index, branch] of positionals.entries()) {
      const tip = tips[index];
      if (!tip) {
        console.log(`${JSON.stringify(branch)} — checks failed (local branch not found)`);
        failed = true;
        continue;
      }
      const result = await testMerge(queue, branch, tip, accepted, index);
      if (result.head) accepted = result.head;
      else failed = true;
      console.log(`${branch} — ${result.summary}`);
    }
    if (failed) process.exitCode = 1;
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
    if (temporary) await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch(fail);

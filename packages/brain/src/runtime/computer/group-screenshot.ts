import pathApi from "node:path";
import { ignorePlanOutputs } from "@pibot/execution";
import type { ImageContent } from "@pibot/protocol-base";
import { GroupHandoffsRepo, GroupWorkflowsRepo, RunsRepo } from "@pibot/storage";
import { z } from "zod";
import type { ToolRunContext } from "../../core/local-types.ts";
import type { LocalService } from "../../local-service.ts";

const Snapshot = z.object({
  folder: z.string(),
  delivery: z.object({ workspaceRoot: z.string() }).optional(),
  workplace: z
    .object({
      primaryFolderId: z.string().nullable(),
      folders: z.array(z.object({ id: z.string(), path: z.string() })),
    })
    .optional(),
});

/** The model cannot name this destination. It is derived from the active plan and frozen workplace. */
export async function sharePlanScreenshot(
  local: LocalService,
  context: ToolRunContext,
  name: string,
  image: ImageContent,
) {
  if (!context.groupId || !context.taskId || !context.runWorkplace) return;
  if (!/^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(name)) return;
  const db = local.deps.db;
  const handoff = new GroupHandoffsRepo(db).get(context.taskId);
  const ref = handoff?.spec.workflowStep;
  if (!ref || !handoff.baseFolder) return;
  const plans = new GroupWorkflowsRepo(db);
  const plan = plans.get(ref.workflowRunId);
  if (!plan || plan.groupId !== context.groupId) return;
  const snapshot = Snapshot.parse(plan.workflow);
  const boundary = context.runWorkplace.boundary;
  const primary = boundary.primaryPath;
  const paths = boundary.location?.platform === "win32" ? pathApi.win32 : pathApi;
  const base =
    snapshot.delivery?.workspaceRoot ??
    snapshot.workplace?.folders.find((folder) => folder.id === snapshot.workplace?.primaryFolderId)
      ?.path ??
    primary;
  const relative = paths.relative(base, snapshot.folder).split(paths.sep);
  if (
    relative.length < 3 ||
    relative[0] !== ".pibot" ||
    relative[1] !== "out" ||
    relative.some(
      (part) => !part || part === "." || part === ".." || /[\\\p{Cc}\p{Cf}]/u.test(part),
    ) ||
    paths.isAbsolute(relative.join(paths.sep)) ||
    !boundary.writeRoots.includes(primary)
  )
    return;
  if (snapshot.folder !== handoff.baseFolder) return;
  const signal = AbortSignal.any([
    local.shutdown.signal,
    context.signal ?? local.shutdown.signal,
    AbortSignal.timeout(20_000),
  ]);
  const target = local.targetFor(boundary.location);
  const assertCurrent = () => {
    signal.throwIfAborted();
    const active = local.drainedContext(context.runId);
    const run = new RunsRepo(db).get(context.runId);
    const current = plans.get(ref.workflowRunId);
    if (
      !active ||
      active.runWorkplace?.boundary !== boundary ||
      active.taskId !== context.taskId ||
      run?.botId !== context.botId ||
      run.taskId !== context.taskId ||
      run.groupId !== context.groupId ||
      !current ||
      !["running", "waiting"].includes(current.status) ||
      plans.workplaceRevoked(ref.workflowRunId) ||
      !plans
        .steps(ref.workflowRunId)
        .some(
          (step) =>
            step.stepId === ref.stepId &&
            step.taskId === context.taskId &&
            step.ownerBotId === context.botId,
        ) ||
      local.targetFor(boundary.location) !== target
    )
      throw new Error("group_screenshot_scope_changed");
  };
  assertCurrent();
  const path = paths.join(primary, ...relative, "screenshots", ref.stepId, name);
  const sharedPath = [...relative, "screenshots", ref.stepId, name].join("/");
  if (sharedPath.length > 4096) return;
  // Managed worktrees already ignore .pibot; ordinary local repositories get a local exclude.
  if (!boundary.location || boundary.location.target === "local") {
    const repository = await ignorePlanOutputs(
      primary,
      boundary.roots,
      !!boundary.readonlySource,
      signal,
      assertCurrent,
    );
    if (repository) {
      const ignored = await local.changes.reader.run(
        { op: "isIgnored", path: sharedPath },
        {
          cwd: primary,
          signal,
          maxBytes: 4096,
        },
      );
      // A tracked .gitignore may override info/exclude. Do not publish an unignored screenshot.
      if (ignored.exitCode !== 0 || ignored.overflow)
        throw new Error("group_screenshot_exclusion_unverified");
    }
  } else if (!boundary.readonlySource) {
    throw new Error("group_screenshot_remote_exclusion_unavailable");
  }
  assertCurrent();
  await target.writeBinary({
    path,
    bytes: Buffer.from(image.data, "base64"),
    maxBytes: 5 * 1024 * 1024,
    cwd: primary,
    writeRoots: [primary],
    denyWriteRoots: boundary.denyWriteRoots,
    rootIdentities: boundary.roots,
    expectedPath: path,
    signal,
    revalidate: async () => assertCurrent(),
  });
  local.approvals.audit.append({
    botId: context.botId,
    runId: context.runId,
    kind: "file.written",
    summary: "Group operation screenshot saved / 群任务操作截图已保存",
    detail: { path: sharedPath, actor: "system", reasonCode: "plan_screenshot_saved" },
  });
  return sharedPath;
}

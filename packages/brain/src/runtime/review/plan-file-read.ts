import pathApi from "node:path";
import { containsPath } from "@pibot/policy";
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

function validSegments(parts: readonly string[]) {
  return parts.every(
    (part) => part && part !== "." && part !== ".." && !/[\\\p{Cc}\p{Cf}]/u.test(part),
  );
}

/**
 * Resolves a file read during an active group plan step to its normalized `.pibot/out/...` path.
 * Only files inside the current plan's output folder — excluding this step's own deliverables and
 * exported evidence manifests — qualify as read-only delivery evidence.
 */
export function planOutputFileReadPath(
  local: LocalService,
  context: ToolRunContext,
  rawPath: string,
): string | undefined {
  if (!context.groupId || !context.taskId || !context.runWorkplace) return undefined;
  const db = local.deps.db;
  const handoff = new GroupHandoffsRepo(db).get(context.taskId);
  const ref = handoff?.spec.workflowStep;
  if (!ref || !handoff.baseFolder) return undefined;

  const plans = new GroupWorkflowsRepo(db);
  const plan = plans.get(ref.workflowRunId);
  if (
    !plan ||
    plan.groupId !== context.groupId ||
    !["running", "waiting"].includes(plan.status) ||
    plans.workplaceRevoked(ref.workflowRunId)
  )
    return undefined;

  const run = new RunsRepo(db).get(context.runId);
  if (
    run?.botId !== context.botId ||
    run.taskId !== context.taskId ||
    run.groupId !== context.groupId
  )
    return undefined;

  if (
    !plans
      .steps(ref.workflowRunId)
      .some(
        (step) =>
          step.stepId === ref.stepId &&
          step.taskId === context.taskId &&
          step.ownerBotId === context.botId,
      )
  )
    return undefined;

  const parsed = Snapshot.safeParse(plan.workflow);
  if (!parsed.success || parsed.data.folder !== handoff.baseFolder) return undefined;

  const boundary = context.runWorkplace.boundary;
  const platform = boundary.location?.platform ?? local.deps.platform;
  const paths = platform === "win32" ? pathApi.win32 : pathApi.posix;
  const primary = boundary.primaryPath;
  const frozenBase =
    parsed.data.delivery?.workspaceRoot ??
    parsed.data.workplace?.folders.find((f) => f.id === parsed.data.workplace?.primaryFolderId)
      ?.path ??
    primary;

  const planOutParts = paths
    .relative(paths.resolve(frozenBase), paths.resolve(parsed.data.folder))
    .split(paths.sep);
  if (
    planOutParts.length < 3 ||
    planOutParts[0] !== ".pibot" ||
    planOutParts[1] !== "out" ||
    !validSegments(planOutParts) ||
    paths.isAbsolute(planOutParts.join(paths.sep))
  )
    return undefined;

  const planOutDir = paths.resolve(paths.join(primary, ...planOutParts));
  const resolvedRead = paths.resolve(rawPath);
  if (!containsPath(planOutDir, resolvedRead, platform)) return undefined;

  const insidePlan = paths.relative(planOutDir, resolvedRead);
  if (
    !insidePlan ||
    insidePlan === "." ||
    insidePlan === ".." ||
    insidePlan.startsWith(`..${paths.sep}`) ||
    paths.isAbsolute(insidePlan)
  )
    return undefined;

  const subParts = insidePlan.split(paths.sep);
  if (!validSegments(subParts)) return undefined;
  // Reading the program's own exported evidence manifest is not reading an upstream output.
  if (subParts[0] === "evidence") return undefined;

  const subPosix = subParts.join("/");
  const relativePath = [...planOutParts, ...subParts].join("/");
  if (relativePath.length > 4096) return undefined;

  const samePath = (a: string, b: string) =>
    platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  const ownOutputs = [...handoff.spec.deliverables.map((item) => item.path), ...handoff.spec.files];
  // Never let a step turn reading its own deliverable into verification evidence.
  for (const own of ownOutputs) {
    const normalizedOwn = own.replaceAll("\\", "/").replace(/^\.\//, "");
    if (samePath(normalizedOwn, relativePath) || samePath(normalizedOwn, subPosix))
      return undefined;
    const ownResolved = paths.resolve(planOutDir, own);
    const ownRel = paths.relative(planOutDir, ownResolved);
    if (ownRel && !paths.isAbsolute(ownRel) && !ownRel.startsWith("..")) {
      const ownPosix = ownRel.split(paths.sep).join("/");
      if (samePath(ownPosix, subPosix)) return undefined;
    }
  }

  return relativePath;
}

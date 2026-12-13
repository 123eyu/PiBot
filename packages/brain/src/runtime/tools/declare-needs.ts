import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, parse, resolve } from "node:path";
import type { LocalToolResult } from "@pibot/agent";
import { samePathSpelling, sensitiveReadBoundary } from "@pibot/execution";
import {
  containsPath,
  expandHome,
  explainPolicyResult,
  isCloudMetadataHost,
  isLoopbackOrUnspecifiedAddress,
  nodeFileSystem,
  privateNetworkHost,
  protectedPaths,
  TASK_PREFLIGHT_REASON,
} from "@pibot/policy";
import { type ApprovalPreflightItem, DomainSchema } from "@pibot/protocol-base";
import { abortable } from "../../core/abort.ts";
import { externalRequest } from "../../core/external-request.ts";
import type { PreparedTool } from "../../core/local-types.ts";
import { authorizationSnapshot } from "./local-prepare.ts";
import { approvalContext } from "./local-run/local-run-shared.ts";
import type { LocalRun } from "./local-run.ts";

/** Only known level-2 outside programs are eligible for upfront task preflight approval. */
const ALLOWED_PREFLIGHT_PROGRAMS = new Set(["gh", "aws", "gcloud", "kubectl", "docker"]);

function normalizeDomainTarget(raw: string): string | undefined {
  let candidate = raw.trim().toLowerCase();
  if (/^https?:\/\//i.test(candidate)) {
    try {
      candidate = new URL(candidate).hostname.toLowerCase();
    } catch {
      return undefined;
    }
  }
  candidate = candidate.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const parsed = DomainSchema.safeParse(candidate);
  if (!parsed.success) return undefined;
  if (
    isCloudMetadataHost(parsed.data) ||
    isLoopbackOrUnspecifiedAddress(parsed.data) ||
    privateNetworkHost(parsed.data)
  )
    return undefined;
  return parsed.data;
}

function normalizeProgramTarget(raw: string): string | undefined {
  const cleaned = raw.trim().toLowerCase();
  if (!/^[a-z0-9._-]{1,64}$/.test(cleaned)) return undefined;
  return ALLOWED_PREFLIGHT_PROGRAMS.has(cleaned) ? cleaned : undefined;
}

/**
 * Validates level-2 task needs, raises one upfront approval card, and stores approved items
 * in memory on the current run context (expires automatically when the run finishes).
 */
export async function executeDeclareNeeds(
  run: LocalRun,
  prepared: PreparedTool,
  args: { items: ApprovalPreflightItem[] },
  signal: AbortSignal,
): Promise<LocalToolResult> {
  const { local, context } = run;
  if (context.untrustedContent?.seen) {
    return {
      isError: true,
      text: "已读取外部网页或消息内容，暂停批量预授权；接下来的每项访问将单独询问用户。 / Batch authorization is paused after reading untrusted external content; later requests will ask individually.",
    };
  }
  if (
    context.routineRunId ||
    context.routineSource ||
    context.executionTaskId ||
    externalRequest(local, context) ||
    prepared.boundary?.location?.target.startsWith("runner:")
  ) {
    return {
      isError: true,
      text: "当前运行模式不支持任务前批量确认，请按需调用具体工具由用户逐项确认。 / Preflight batch confirmation is unavailable in this run mode; call each tool as needed.",
    };
  }

  const readBoundary = await abortable(
    sensitiveReadBoundary(
      local.deps.platform,
      [local.deps.userHome, prepared.home],
      local.deps.env,
    ),
    AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  );
  const pathContext = {
    platform: local.deps.platform,
    home: local.deps.userHome,
    protectionHome: local.deps.userHome,
    cwd: prepared.cwd,
    roots: prepared.roots,
    fs: nodeFileSystem,
    signal,
  };
  const protection = await protectedPaths(pathContext, [
    local.deps.dataDir,
    ...readBoundary.denyRead,
  ]);
  const userHomeCanonical = await abortable(
    realpath(local.deps.userHome).catch(() => local.deps.userHome),
    signal,
  );

  const normalized: ApprovalPreflightItem[] = [];
  const seen = new Set<string>();
  const rejected: string[] = [];

  for (const item of args.items) {
    signal.throwIfAborted();
    if (item.kind === "domain") {
      if (prepared.settings.levels.web === "never") {
        rejected.push(`domain:${item.target} (web disabled)`);
        continue;
      }
      const domain = normalizeDomainTarget(item.target);
      if (!domain) {
        rejected.push(`domain:${item.target} (invalid or local/private host)`);
        continue;
      }
      const key = `domain:${domain}`;
      if (!seen.has(key)) {
        seen.add(key);
        normalized.push({ kind: "domain", target: domain, why: item.why });
      }
      continue;
    }
    if (item.kind === "folder") {
      if (
        prepared.settings.levels.read_file === "never" &&
        prepared.settings.levels.list_dir === "never"
      ) {
        rejected.push(`folder:${item.target} (file reading disabled)`);
        continue;
      }
      const expanded = item.target.startsWith("~")
        ? expandHome(item.target, local.deps.userHome)
        : item.target;
      const absolute = isAbsolute(expanded) ? resolve(expanded) : resolve(prepared.cwd, expanded);
      const canonical = await abortable(
        realpath(absolute).catch(() => undefined),
        AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
      );
      const info = canonical ? await stat(canonical).catch(() => undefined) : undefined;
      const root = canonical ? parse(canonical).root : "";
      const tooBroad =
        !canonical ||
        !info?.isDirectory() ||
        (!!root && samePathSpelling(canonical, root)) ||
        samePathSpelling(canonical, userHomeCanonical) ||
        samePathSpelling(canonical, dirname(userHomeCanonical));
      const isProtected =
        !canonical ||
        protection.covers(canonical) ||
        containsPath(local.deps.dataDir, canonical, local.deps.platform) ||
        readBoundary.denyRead.some(
          (entry) =>
            containsPath(entry, canonical, local.deps.platform) ||
            containsPath(canonical, entry, local.deps.platform),
        );
      if (tooBroad || isProtected) {
        rejected.push(`folder:${item.target} (protected or unavailable directory)`);
        continue;
      }
      const key = `folder:${local.deps.platform === "win32" ? canonical.toLowerCase() : canonical}`;
      if (!seen.has(key)) {
        seen.add(key);
        normalized.push({ kind: "folder", target: canonical, why: item.why });
      }
      continue;
    }
    if (item.kind === "outside_program") {
      if (prepared.settings.levels.run_command === "never") {
        rejected.push(`outside_program:${item.target} (commands disabled)`);
        continue;
      }
      const program = normalizeProgramTarget(item.target);
      if (!program) {
        rejected.push(`outside_program:${item.target} (not eligible for preflight)`);
        continue;
      }
      const key = `outside_program:${program}`;
      if (!seen.has(key)) {
        seen.add(key);
        normalized.push({ kind: "outside_program", target: program, why: item.why });
      }
    }
  }

  if (rejected.length) {
    return {
      isError: true,
      text: `以下项目不符合任务前预授权范围（受保护目录、私有地址、高风险或已禁用项不能批量预授权）：${rejected.join(", ")}。请移除后再试或按需单独请求。 / Some requested items are not eligible for preflight approval (protected paths, private hosts, privileged commands, or disabled categories): ${rejected.join(", ")}. Remove them or request individually.`,
    };
  }
  if (!normalized.length) {
    return { isError: true, text: "没有需要确认的项目 / No items to confirm." };
  }

  const allDomains = normalized.every((item) => item.kind === "domain");
  const allFolders = normalized.every((item) => item.kind === "folder");
  const category = allDomains ? "web" : allFolders ? "read_file" : "run_command";
  const facts = normalized.map((item) => ({
    kind:
      item.kind === "domain"
        ? ("network" as const)
        : item.kind === "folder"
          ? ("read" as const)
          : ("program" as const),
    value: item.why ? `${item.target} — ${item.why}` : item.target,
  }));
  const askResult = explainPolicyResult(
    {
      decision: "ask",
      reason: TASK_PREFLIGHT_REASON,
      risk: "normal",
      category,
      facts,
      canRemember: false,
    },
    "boundary",
    TASK_PREFLIGHT_REASON,
  );

  let selectedIndexes: number[] | undefined;
  const beforeAuth = authorizationSnapshot(local, context.botId, context);
  const status = await local.approvals.request(
    approvalContext(context, signal),
    prepared.call,
    askResult,
    { available: true, reason: "command_isolation_not_applicable" },
    async () => {
      if (
        context.untrustedContent?.seen ||
        authorizationSnapshot(local, context.botId, context) !== beforeAuth
      ) {
        return explainPolicyResult(
          { ...askResult, decision: "deny", reason: "changed", canRemember: false },
          "boundary",
          "changed",
        );
      }
      return askResult;
    },
    undefined,
    undefined,
    undefined,
    {
      preflightItems: normalized,
      onPreflightApproved: (indexes) => {
        selectedIndexes = indexes;
      },
    },
  );

  if (status !== "allowed") {
    return {
      isError: true,
      text: "用户未批准本次任务前准备请求；接下来需要相关访问时会按常规单独询问。 / The user declined or did not answer the preflight request; later actions will ask individually as needed.",
    };
  }

  const approvedSet = selectedIndexes
    ? new Set(selectedIndexes.filter((i) => i >= 0 && i < normalized.length))
    : undefined;
  const approved = approvedSet ? normalized.filter((_, idx) => approvedSet.has(idx)) : normalized;
  const skipped = approvedSet ? normalized.filter((_, idx) => !approvedSet.has(idx)) : [];

  if (approved.length) {
    const existing = context.taskPreflightGrants ?? [];
    const existingKeys = new Set(existing.map((entry) => `${entry.kind}:${entry.target}`));
    for (const item of approved) {
      const key = `${item.kind}:${item.target}`;
      if (!existingKeys.has(key)) {
        existingKeys.add(key);
        existing.push({ kind: item.kind, target: item.target });
      }
    }
    context.taskPreflightGrants = existing;
  }

  return {
    text: JSON.stringify({
      approved: approved.map(({ kind, target }) => ({ kind, target })),
      ...(skipped.length ? { skipped: skipped.map(({ kind, target }) => ({ kind, target })) } : {}),
      scope: "current_task_only",
    }),
  };
}

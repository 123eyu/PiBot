import { createHash } from "node:crypto";
import type { LocalService } from "@pibot/brain/kit";
import { routineSelectionFor } from "@pibot/brain/kit";
import { siteCovers } from "@pibot/policy";
import type { Routine, RoutineCheckKind } from "@pibot/protocol";

export interface CheckPolicyOwner {
  botId: string;
  routineId?: string;
  routine?: Routine;
  workplace?: Routine["workplace"];
}

export interface CommandCheckAuthorization {
  allowed: boolean;
  reasonCode: string;
  policySteps: string[];
  cwd?: string;
  botHome?: string;
  rootIdentities?: Array<{
    canonicalPath: string;
    device: string | null;
    inode: string | null;
  }>;
}

function sourceDigest(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return createHash("sha256").update(parsed.href).digest("hex");
  } catch {
    return createHash("sha256").update(url).digest("hex");
  }
}

/**
 * Evaluates web/feed/status check access through the exact same policy rules as `web_fetch`
 * (permission level, Bot grants, public `web_read` grant, private-network refusal, plus any
 * routine domain preauthorization or routine auto-approve).
 */
export async function authorizeWebCheckUrl(
  local: LocalService,
  owner: CheckPolicyOwner,
  checkKind: Exclude<RoutineCheckKind, "command">,
  url: string,
  domain: string,
  signal: AbortSignal,
): Promise<{ allowed: boolean; reasonCode: string; policySteps: string[] }> {
  const policy = await local.getPolicy(signal);
  const settings = local.permissions.effective(owner.botId);
  const permissionSources = local.permissions.sources(owner.botId);
  const grants = local.grants(owner.botId);
  const place = await local.workplaces.context(owner.botId, signal);
  const result = await policy.evaluate({
    botId: owner.botId,
    request: { category: "web", url, fetch: true },
    settings,
    permissionSources,
    workplace: place.value,
    boundary: place.boundary,
    grants,
    signal,
  });
  const policySteps = result.explanation.map((step) => step.code);

  if (result.decision === "allow") {
    return { allowed: true, reasonCode: result.reason, policySteps };
  }

  if (result.decision === "ask" && result.risk === "normal") {
    const preauthMatch = owner.routine?.preauth.some(
      (entry) =>
        !entry.revokedAt &&
        entry.operation.category === "web" &&
        (entry.operation.scope.kind === "domain" || entry.operation.scope.kind === "submit") &&
        siteCovers(entry.operation.scope.domain, domain),
    );
    if (preauthMatch) {
      return {
        allowed: true,
        reasonCode: "routine_preauth",
        policySteps: [...policySteps, "routine_preauth"],
      };
    }
    if (owner.routine?.autoApprove === true) {
      return {
        allowed: true,
        reasonCode: "routine_auto_approve",
        policySteps: [...policySteps, "routine_auto_approve"],
      };
    }
  }

  local.approvals.audit.append({
    botId: owner.botId,
    kind: "routine.check.blocked",
    summary: "Routine check blocked by policy / 例行检查被权限策略拦截",
    detail: {
      ...(owner.routineId ? { routineId: owner.routineId } : {}),
      source: "routine",
      actor: "system",
      category: "web",
      checkKind,
      checkOutcome: "blocked",
      domain: domain.slice(0, 253),
      decision: "deny",
      reasonCode: result.reason.slice(0, 80),
      policySteps,
    },
  });
  return { allowed: false, reasonCode: result.reason, policySteps };
}

/** Audits an allowed web/feed/status check fetch with the same granularity as `web_fetch`. */
export function auditWebCheckFetched(
  local: LocalService,
  owner: CheckPolicyOwner,
  checkKind: Exclude<RoutineCheckKind, "command">,
  url: string,
  domain: string,
  bytesRead: number,
  durationMs: number,
) {
  local.approvals.audit.append({
    botId: owner.botId,
    kind: "web.fetched",
    summary: "Routine check fetched web target / 例行检查抓取网页",
    detail: {
      ...(owner.routineId ? { routineId: owner.routineId } : {}),
      source: "routine",
      actor: "system",
      category: "web",
      checkKind,
      domain: domain.slice(0, 253),
      sourceDigest: sourceDigest(url),
      contentLength: Math.max(0, bytesRead),
      durationMs: Math.max(0, Math.round(durationMs)),
    },
  });
}

/**
 * Evaluates a command check through `packages/policy` and verifies sandbox availability.
 * Command checks NEVER run outside the sandbox and NEVER receive network or workplace write access.
 */
export async function authorizeCommandCheck(
  local: LocalService,
  owner: CheckPolicyOwner,
  command: string,
  signal: AbortSignal,
): Promise<CommandCheckAuthorization> {
  const isolation = await local.target.isolationStatus(signal);
  if (!isolation.available) {
    local.approvals.audit.append({
      botId: owner.botId,
      kind: "routine.check.blocked",
      summary: "Command check requires command sandbox / 命令检查需要沙箱隔离",
      detail: {
        ...(owner.routineId ? { routineId: owner.routineId } : {}),
        source: "routine",
        actor: "system",
        category: "run_command",
        checkKind: "command",
        checkOutcome: "blocked",
        command: local.deps.redactor.redact(command).slice(0, 500),
        decision: "deny",
        reasonCode: "check_command_sandbox_unavailable",
      },
    });
    return {
      allowed: false,
      reasonCode: "check_command_sandbox_unavailable",
      policySteps: ["sandbox_unavailable"],
    };
  }

  const selection = owner.routine
    ? routineSelectionFor(local, {
        botId: owner.botId,
        workplace: owner.routine.workplace,
        triggers: owner.routine.triggers,
      })
    : owner.workplace
      ? routineSelectionFor(local, {
          botId: owner.botId,
          workplace: owner.workplace,
          triggers: [],
        })
      : undefined;

  const place = await local.workplaces.context(owner.botId, signal, selection);
  const policy = await local.getPolicy(signal);
  const settings = local.permissions.effective(owner.botId);
  const permissionSources = local.permissions.sources(owner.botId);
  const grants = local.grants(owner.botId);
  const result = await policy.evaluate({
    botId: owner.botId,
    request: { category: "run_command", command, cwd: place.cwd },
    settings,
    permissionSources,
    workplace: place.value,
    boundary: place.boundary,
    grants,
    commandIsolation: async () => true,
    signal,
  });
  const policySteps = result.explanation.map((step) => step.code);

  // Never bypass an explicit policy denial or a dangerous-risk classification.
  // Normal-risk commands configured explicitly by the user (in the editor or via confirmation card)
  // are permitted inside the read-only, network-disabled sandbox.
  const permitted =
    result.decision === "allow" || (result.decision === "ask" && result.risk === "normal");

  if (!permitted) {
    local.approvals.audit.append({
      botId: owner.botId,
      kind: "routine.check.blocked",
      summary: "Command check blocked by policy / 命令检查被权限策略拦截",
      detail: {
        ...(owner.routineId ? { routineId: owner.routineId } : {}),
        source: "routine",
        actor: "system",
        category: "run_command",
        checkKind: "command",
        checkOutcome: "blocked",
        command: local.deps.redactor.redact(command).slice(0, 500),
        cwd: place.cwd,
        risk: result.risk,
        decision: "deny",
        reasonCode: result.reason.slice(0, 80),
        policySteps,
      },
    });
    return { allowed: false, reasonCode: result.reason, policySteps };
  }

  return {
    allowed: true,
    reasonCode: result.reason,
    policySteps,
    cwd: place.cwd,
    botHome: place.value.home,
    rootIdentities: place.boundary.roots.map((root) => ({
      canonicalPath: root.path,
      device: root.device ?? null,
      inode: root.inode ?? null,
    })),
  };
}

/** Audits every command check run with facts only (never command output or diffs). */
export function auditCommandCheckRun(
  local: LocalService,
  owner: CheckPolicyOwner,
  input: {
    command: string;
    cwd: string;
    exitCode: number | null;
    timedOut: boolean;
    durationMs: number;
    outcome: "unchanged" | "changed" | "baseline" | "failed";
    policySteps: string[];
  },
) {
  local.approvals.audit.append({
    botId: owner.botId,
    kind: "routine.check.command",
    summary: "Routine command check executed / 已执行例行命令检查",
    detail: {
      ...(owner.routineId ? { routineId: owner.routineId } : {}),
      source: "routine",
      actor: "system",
      category: "run_command",
      checkKind: "command",
      checkOutcome: input.outcome,
      command: local.deps.redactor.redact(input.command).slice(0, 500),
      cwd: input.cwd,
      exitCode: input.exitCode,
      timedOut: input.timedOut,
      durationMs: Math.max(0, Math.round(input.durationMs)),
      policySteps: input.policySteps,
    },
  });
}

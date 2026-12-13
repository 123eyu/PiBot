import { createHash } from "node:crypto";
import { isIP } from "node:net";
import type { LocalService } from "@pibot/brain/kit";
import { routineSelectionFor } from "@pibot/brain/kit";
import { siteCovers } from "@pibot/policy";
import type { Routine, RoutineCheckAccess, RoutineCheckKind } from "@pibot/protocol";
import { resolveCheckHost } from "./access.ts";
import { checkOrigin } from "./origin.ts";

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
 * Judges a web/feed/status check URL with the same policy as `web_fetch` (permission level, Bot
 * grants, public `web_read` grant, private-network refusal). `covered` is an "ask" the routine
 * already answers (domain pre-authorization or routine auto-approve); `askable` is an "ask" of
 * normal risk, the only kind the check's access card may answer.
 */
export async function evaluateWebCheck(
  local: LocalService,
  owner: CheckPolicyOwner,
  url: string,
  domain: string,
  signal: AbortSignal,
  privateOrigin?: { origin: string; approved: boolean },
) {
  const policy = await local.getPolicy(signal);
  const settings = local.permissions.effective(owner.botId);
  const permissionSources = local.permissions.sources(owner.botId);
  const grants = local.grants(owner.botId);
  const place = await local.workplaces.context(owner.botId, signal);
  const pibotServiceEndpoints = local.pibotServiceEndpoints();
  const result = await policy.evaluate({
    botId: owner.botId,
    // A confirmed local-network origin is judged like the Bot browser's private-origin card
    // (same classification, hard denials and deny-wins); everything else like `web_fetch`.
    request: privateOrigin
      ? {
          category: "web",
          url,
          privateNetwork: { approved: privateOrigin.approved ? [privateOrigin.origin] : [] },
        }
      : { category: "web", url, fetch: true },
    ...(privateOrigin
      ? {
          resolveHost: async (host: string, current: AbortSignal) =>
            (await resolveCheckHost(new URL(`http://${host}`), current)).map((address) => ({
              address,
              family: isIP(address),
            })),
        }
      : {}),
    ...(pibotServiceEndpoints.length ? { pibotServiceEndpoints } : {}),
    settings,
    permissionSources,
    workplace: place.value,
    boundary: place.boundary,
    grants,
    signal,
  });
  const askable = result.decision === "ask" && result.risk === "normal";
  const preauth =
    askable &&
    !!owner.routine?.preauth.some(
      (entry) =>
        !entry.revokedAt &&
        entry.operation.category === "web" &&
        (entry.operation.scope.kind === "domain" || entry.operation.scope.kind === "submit") &&
        siteCovers(entry.operation.scope.domain, domain),
    );
  const autoApprove = askable && !preauth && owner.routine?.autoApprove === true;
  return { result, askable, preauth, autoApprove, covered: preauth || autoApprove };
}

/**
 * Evaluates web/feed/status check access through the exact same policy rules as `web_fetch`,
 * plus any routine domain preauthorization, routine auto-approve, or the background-reading
 * answer saved on the check's access card (only for its own origin; never over a deny).
 */
export async function authorizeWebCheckUrl(
  local: LocalService,
  owner: CheckPolicyOwner,
  checkKind: Exclude<RoutineCheckKind, "command">,
  url: string,
  domain: string,
  signal: AbortSignal,
  access?: RoutineCheckAccess,
): Promise<{ allowed: boolean; reasonCode: string; policySteps: string[] }> {
  const origin = checkOrigin(new URL(url));
  const onAccess = access?.origin === origin;
  const judged = await evaluateWebCheck(
    local,
    owner,
    url,
    domain,
    signal,
    onAccess && access.local ? { origin, approved: true } : undefined,
  );
  const { result } = judged;
  const policySteps = result.explanation.map((step) => step.code);

  if (result.decision === "allow") {
    return { allowed: true, reasonCode: result.reason, policySteps };
  }
  if (judged.preauth)
    return {
      allowed: true,
      reasonCode: "routine_preauth",
      policySteps: [...policySteps, "routine_preauth"],
    };
  if (judged.autoApprove)
    return {
      allowed: true,
      reasonCode: "routine_auto_approve",
      policySteps: [...policySteps, "routine_auto_approve"],
    };
  if (judged.askable && onAccess && access.background)
    return {
      allowed: true,
      reasonCode: "routine_check_access",
      policySteps: [...policySteps, "routine_check_access"],
    };
  // An "ask" nobody answered for this routine: the failure notice offers the access card.
  const reasonCode = judged.askable ? "check_access_required" : result.reason;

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
      reasonCode: reasonCode.slice(0, 80),
      policySteps,
    },
  });
  return { allowed: false, reasonCode, policySteps };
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
  privateNetwork = false,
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
      // A read of the local-network origin the person confirmed for this routine.
      ...(privateNetwork ? { reasonCode: "routine_check_local_network" } : {}),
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
  const platform = place.boundary.location?.platform ?? local.deps.platform;
  const result = await policy.evaluate({
    botId: owner.botId,
    request: { category: "run_command", command, cwd: place.cwd },
    settings,
    permissionSources,
    workplace: place.value,
    boundary: place.boundary,
    grants,
    commandIsolation: async () => true,
    isolation: platform === "win32" ? "none" : isolation.available ? "srt" : "none",
    sensitiveFolder: place.value.folders.some((folder) => folder.sensitive === true),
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

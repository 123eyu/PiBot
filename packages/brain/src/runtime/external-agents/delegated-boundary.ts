import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { releasedDataDir } from "@pibot/execution";
import {
  containsPath,
  explainPolicyResult,
  LISTED_OUTSIDE_SANDBOX_REASON,
  OUTSIDE_SANDBOX_REASON,
  type PolicyResult,
} from "@pibot/policy";
import { abortable } from "../../core/abort.ts";
import type { ToolRunContext } from "../../core/local-types.ts";
import type { LocalService } from "../../local-service.ts";

export function requiresOutsideExecution(result: PolicyResult) {
  return (
    result.reason === OUTSIDE_SANDBOX_REASON ||
    result.reason === LISTED_OUTSIDE_SANDBOX_REASON ||
    result.reason === "local_service_once" ||
    result.reason === "system_service_once" ||
    result.facts.some(
      (fact) =>
        fact.kind === "warning" &&
        ["outside_sandbox_login", "outside_sandbox_tls", "sandbox_outside_auto"].includes(
          fact.value,
        ),
    )
  );
}

export function refuseDelegated(result: PolicyResult, reason: string): PolicyResult {
  const denied = { ...result, decision: "deny" as const, reason, canRemember: false };
  delete denied.grantScope;
  return explainPolicyResult(denied, "boundary", reason);
}

/** App-managed state does not become an approvable file just because ACP describes it as one. */
export async function delegatedDataProtected(
  local: LocalService,
  context: ToolRunContext,
  result: PolicyResult,
  signal: AbortSignal,
  commandCwd?: string,
) {
  if (result.category === "read_ai_config" || result.secretUses?.length) return true;
  const paths = result.facts
    .filter((fact) => fact.kind === "read" || fact.kind === "write" || fact.kind === "cwd")
    .map((fact) => fact.value);
  if (result.path) paths.push(result.path.path);
  if (commandCwd) paths.push(commandCwd);
  if (!paths.length) return false;
  const { dataDir, platform } = local.deps;
  const data = await abortable(
    realpath(dataDir),
    AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
  );
  // The existing per-Bot and per-group work folders are deliberately writable. Their
  // siblings store credentials, sessions, other Bots and the app's own configuration.
  const within = (root: string, path: string) => containsPath(root, path, platform);
  const protectedBy = (root: string, path: string) => {
    const homes = [
      join(root, "bots", context.botId, "home"),
      ...(context.groupId ? [join(root, "groups", context.groupId, "home")] : []),
    ];
    return within(root, path) && !homes.some((home) => within(home, path));
  };
  const released = releasedDataDir();
  return paths.some(
    (path) =>
      protectedBy(data, path) ||
      protectedBy(dataDir, path) ||
      (released !== undefined && within(released, path)),
  );
}

import type { WslFailure } from "./host.ts";
import { WslError } from "./host.ts";

export interface WslAuditEvent {
  action:
    | "download"
    | "import"
    | "initialize"
    | "unregister"
    | "self_test"
    | "select_commands"
    | "clear_commands"
    | "decline_setup"
    | "enable_feature";
  source: "managed" | "existing";
  outcome: "started" | "passed" | "failed" | "cancelled";
  reason?: WslFailure;
  failedChecks?: readonly string[];
}

export type WslAudit = (event: WslAuditEvent) => void | Promise<void>;

export async function auditWslAction<T>(
  audit: WslAudit,
  action: WslAuditEvent["action"],
  source: WslAuditEvent["source"],
  signal: AbortSignal,
  run: () => Promise<T>,
  failedChecks?: (result: T) => readonly string[],
): Promise<T> {
  signal.throwIfAborted();
  await audit({ action, source, outcome: "started" });
  let result: T;
  try {
    result = await run();
  } catch (error) {
    await audit({
      action,
      source,
      outcome: signal.aborted ? "cancelled" : "failed",
      reason: error instanceof WslError ? error.reason : undefined,
    });
    throw error;
  }
  const checks = failedChecks?.(result);
  await audit({
    action,
    source,
    outcome: checks?.length ? "failed" : "passed",
    failedChecks: checks,
  });
  return result;
}

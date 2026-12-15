import { auditFilters, auditGroup, auditKinds } from "@pibot/client-core";
import type { AuditCountBucket, AuditKind } from "@pibot/protocol";
import type { ActivityEntry } from "./activity.ts";

export const activityTypes = [...auditFilters, "blocked", "computer", "background"] as const;
export type ActivityType = (typeof activityTypes)[number];
const key = "pibot.audit.type.v1";

const BLOCKED_AUDIT_KINDS: ReadonlySet<AuditKind> = new Set([
  "policy.denied",
  "routine.check.blocked",
  "routine.step.blocked",
  "tool.journal.replay_blocked",
  "group.workflow.step_blocked",
]);

export function isBlockedActivity(entry: ActivityEntry): boolean {
  if (entry.type !== "audit") return false;
  if (BLOCKED_AUDIT_KINDS.has(entry.entry.kind)) return true;
  return entry.entry.kind === "approval.resolved" && entry.entry.detail.decision === "deny";
}

export function isActivityType(value: unknown): value is ActivityType {
  return activityTypes.some((type) => type === value);
}
export function readActivityType(): ActivityType {
  try {
    const value = localStorage.getItem(key);
    return isActivityType(value) ? value : "all";
  } catch {
    // A blocked local preference cache must not prevent opening the records page.
    return "all";
  }
}
export function saveActivityType(value: ActivityType) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // This preference is optional and local; do not fall back to synced brain settings.
  }
}
export function activityTypeCounts(
  buckets: AuditCountBucket[],
  routineRuns: number,
  showInternal: boolean,
): Record<ActivityType, number> {
  const counts = Object.fromEntries(activityTypes.map((type) => [type, 0])) as Record<
    ActivityType,
    number
  >;
  for (const bucket of buckets) {
    if (bucket.source !== "audit") {
      counts[bucket.source] += bucket.count;
      continue;
    }
    if (!bucket.kind) continue;
    // The count query already decided "internal" from the full record (the quiet-record rules
    // look at detail fields a bucket does not carry), so only the group is projected here.
    if (bucket.internal && !showInternal) continue;
    if (BLOCKED_AUDIT_KINDS.has(bucket.kind)) {
      counts.blocked += bucket.count;
    }
    const entry = {
      kind: bucket.kind,
      detail: bucket.category ? { category: bucket.category } : {},
    };
    for (const filter of auditFilters) {
      const kinds = auditKinds(filter);
      // Same two steps as the pager: its kind streams first, then the single group projection.
      // The kind prefilter also keeps category-dependent groups (denied send) on one side.
      if (
        (kinds.includes(undefined) || kinds.includes(bucket.kind)) &&
        (filter === "all" || auditGroup(entry) === filter)
      )
        counts[filter] += bucket.count;
    }
  }
  counts.all += routineRuns;
  counts.scheduling += routineRuns;
  return counts;
}

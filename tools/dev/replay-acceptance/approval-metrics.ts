import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

interface ApprovalMix {
  category: string;
  reasonCode: string | null;
  policyCodes: string[];
  cards: number;
}

export interface ApprovalMetrics {
  cards: number;
  answered: number;
  waitMs: number;
  openWaitMs: number;
  mix: ApprovalMix[];
}

/** Read from a disposable scenario's database before teardown. Never select audit summaries or tool input. */
export function readApprovalMetrics(dataDir: string, observedUntil = Date.now()): ApprovalMetrics {
  const db = new DatabaseSync(join(dataDir, "pibot.db"), { readOnly: true });
  try {
    const rows = db
      .prepare(`
      SELECT json_extract(requested.detail, '$.category') AS category,
             json_extract(requested.detail, '$.reasonCode') AS reasonCode,
             json_extract(requested.detail, '$.policySteps') AS policyCodes,
             requested.at AS requestedAt,
             MIN(resolved.at) AS resolvedAt
      FROM audit_log AS requested
      LEFT JOIN audit_log AS resolved
        ON resolved.kind = 'approval.resolved' AND resolved.at >= requested.at
        AND json_extract(resolved.detail, '$.approvalId') = json_extract(requested.detail, '$.approvalId')
      WHERE requested.kind = 'approval.requested'
      GROUP BY requested.id
    `)
      .all();
    let answered = 0;
    let waitMs = 0;
    let openWaitMs = 0;
    const mix = new Map<string, ApprovalMix>();
    for (const row of rows) {
      const category = code(row.category) ?? "unrecorded";
      const reasonCode = code(row.reasonCode);
      const policyCodes =
        typeof row.policyCodes === "string" ? arrayOfCodes(JSON.parse(row.policyCodes)) : [];
      const key = JSON.stringify([category, reasonCode, policyCodes]);
      const bucket = mix.get(key) ?? { category, reasonCode, policyCodes, cards: 0 };
      bucket.cards += 1;
      mix.set(key, bucket);

      const requestedAt = timestamp(row.requestedAt);
      if (row.resolvedAt === null) {
        openWaitMs += Math.max(0, observedUntil - requestedAt);
      } else {
        answered += 1;
        waitMs += Math.max(0, timestamp(row.resolvedAt) - requestedAt);
      }
    }
    return {
      cards: rows.length,
      answered,
      waitMs,
      openWaitMs,
      mix: [...mix.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, bucket]) => bucket),
    };
  } finally {
    db.close();
  }
}

function code(value: unknown) {
  return typeof value === "string" && /^[a-z][a-z0-9_.-]{0,79}$/i.test(value) ? value : null;
}

function arrayOfCodes(value: unknown) {
  return Array.isArray(value) ? value.map(code).filter((item) => item !== null) : [];
}

function timestamp(value: unknown) {
  const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(ms)) throw new Error("approval_audit_timestamp_invalid");
  return ms;
}

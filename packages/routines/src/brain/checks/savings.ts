import type { DatabaseSync } from "node:sqlite";
import type { AgentRuntime, ModelInfo } from "@pibot/agent";
import { BudgetSnapshotSchema, type Routine, type RoutineCheckSummary } from "@pibot/protocol";
import { BotsRepo } from "@pibot/storage";

// Conservative single-wake token assumption used only when a routine has no settled priced runs
// yet and the Bot's model publishes positive metered input/output rates in the catalog.
const ESTIMATED_WAKE_INPUT_TOKENS = 2_000;
const ESTIMATED_WAKE_OUTPUT_TOKENS = 400;

function averageObservedRunCostUsd(db: DatabaseSync, routineId: string): number | null {
  const rows = db
    .prepare(
      `SELECT eb.snapshot_json AS snapshotJson
       FROM routine_runs rr
       JOIN execution_budgets eb ON eb.root_run_id = rr.run_id
       WHERE rr.routine_id = ? AND rr.run_id IS NOT NULL
         AND rr.status IN ('done', 'failed', 'timeout', 'cancelled')
       ORDER BY rr.finished_at DESC, rr.id DESC
       LIMIT 20`,
    )
    .all(routineId);
  let sum = 0;
  let count = 0;
  for (const row of rows) {
    try {
      const snapshot = BudgetSnapshotSchema.parse(JSON.parse(String(row.snapshotJson)));
      const pricedRequests = Math.max(0, snapshot.requests - snapshot.unknownCostRequests);
      if (pricedRequests > 0 && snapshot.knownCostUsd > 0) {
        sum += snapshot.knownCostUsd;
        count++;
      }
    } catch {
      // Malformed budget rows are skipped rather than failing the routine listing.
    }
  }
  return count > 0 ? sum / count : null;
}

function catalogWakeCostUsd(
  db: DatabaseSync,
  botId: string,
  modelsByKey: ReadonlyMap<string, ModelInfo>,
): number | null {
  const bot = new BotsRepo(db).get(botId);
  if (!bot?.modelProvider || !bot.modelId) return null;
  const model = modelsByKey.get(`${bot.modelProvider}:${bot.modelId}`);
  if (!model) return null;
  const input =
    typeof model.cost.input === "number" &&
    Number.isFinite(model.cost.input) &&
    model.cost.input > 0
      ? model.cost.input
      : 0;
  const output =
    typeof model.cost.output === "number" &&
    Number.isFinite(model.cost.output) &&
    model.cost.output > 0
      ? model.cost.output
      : 0;
  if (input === 0 && output === 0) return null;
  return (ESTIMATED_WAKE_INPUT_TOKENS * input + ESTIMATED_WAKE_OUTPUT_TOKENS * output) / 1_000_000;
}

/**
 * Estimates weekly USD saved by skipped check-first probes without making any model or network
 * calls. Returns null whenever model pricing is unknown or zero (e.g. local/free models) so the
 * UI cleanly omits the amount instead of inventing a price.
 */
export async function estimateWeeklySavingsUsd(
  db: DatabaseSync,
  runtime: AgentRuntime | undefined,
  routine: Pick<Routine, "id" | "botId">,
  summary: RoutineCheckSummary,
  cachedModels?: ReadonlyMap<string, ModelInfo>,
): Promise<number | null> {
  const week = summary.week;
  if (!week) return null;
  const skipped = Math.max(0, week.checks - week.wakes);
  if (skipped <= 0) return null;

  const observed = averageObservedRunCostUsd(db, routine.id);
  if (observed !== null && observed > 0) return Number((skipped * observed).toFixed(4));

  const models = cachedModels ?? (await loadModelsByKey(runtime));
  const perWake = catalogWakeCostUsd(db, routine.botId, models);
  if (perWake === null || perWake <= 0) return null;
  return Number((skipped * perWake).toFixed(4));
}

export async function loadModelsByKey(
  runtime: AgentRuntime | undefined,
): Promise<Map<string, ModelInfo>> {
  const map = new Map<string, ModelInfo>();
  if (!runtime) return map;
  try {
    const models = await runtime.listModels({ includeRetired: true });
    for (const model of models) {
      map.set(`${model.provider}:${model.id}`, model);
    }
  } catch {
    // If catalog metadata cannot be read, omit the estimated dollar amount cleanly.
  }
  return map;
}

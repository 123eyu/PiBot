import type { MethodResults } from "@pibot/protocol";

type Projections = { [K in keyof MethodResults]?: (value: MethodResults[K]) => void };

/**
 * Strip run-origin fields for older mobile clients that did not negotiate `runOrigin: 1`
 * in `devices.self`, so strict result schemas on those clients keep validating cleanly.
 */
const results: Projections = {
  "chat.runs": (rows) => {
    for (const run of rows) {
      delete run.origin;
      delete run.originDeviceId;
      delete run.originLabel;
      delete run.originBotId;
      delete run.originRoutineId;
    }
  },
  "runs.receipt": (receipt) => {
    delete receipt.origin;
    delete receipt.runnerDevice;
  },
  "audit.list": (rows) => {
    for (const { detail } of rows) {
      delete detail.origin;
      delete detail.originDeviceId;
      delete detail.originDeviceName;
      delete detail.originLabel;
      delete detail.originBotId;
      delete detail.originRoutineId;
    }
  },
};

export function projectLegacyOriginResult<K extends keyof MethodResults>(
  method: K,
  value: MethodResults[K],
): void {
  results[method]?.(value);
}

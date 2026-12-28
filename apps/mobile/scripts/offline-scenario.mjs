// The phone and a temporary desktop share an in-memory link and a scripted local model.
import { startOfflineDesktop } from "../../../packages/remote/dev/offline-desktop.ts";
import { OFFLINE_SCRIPT, runOfflineScenario } from "../src/dev/offline-scenario.ts";

const desktop = await startOfflineDesktop(OFFLINE_SCRIPT);
let report;
try {
  report = await runOfflineScenario(desktop);
} finally {
  await desktop.stop();
}
console.log(JSON.stringify(report));

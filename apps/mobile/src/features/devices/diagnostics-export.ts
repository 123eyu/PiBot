import * as Clipboard from "expo-clipboard";
import Constants from "expo-constants";
import { randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { isAvailableAsync, shareAsync } from "expo-sharing";
import { Platform } from "react-native";
import type { MobileDiagnosticsSummary } from "../../runtime/open-metrics.ts";
import { fixedCode } from "../../transport/diagnostics.ts";

/** Strictly redacted JSON payload: fixed reason codes and numbers only, never content or keys. */
export function formatRedactedDiagnostics(summary: MobileDiagnosticsSummary) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      platform: Platform.OS,
      appVersion: Constants.expoConfig?.version ?? "unknown",
      openMetrics: {
        samples: summary.open.samples,
        lastReadableMs: summary.open.lastReadableMs,
        avgReadableMs: summary.open.avgReadableMs,
        lastUsableMs: summary.open.lastUsableMs,
        avgUsableMs: summary.open.avgUsableMs,
      },
      linkSummary: {
        windowMs: summary.link.windowMs,
        connects: summary.link.connects,
        reconnects: summary.link.reconnects,
        resumes: summary.link.resumes,
        pathSwitches: summary.link.pathSwitches,
        disconnects: summary.disconnects,
        avgReconnectMs: summary.link.avgReconnectMs,
        maxReconnectMs: summary.link.maxReconnectMs,
        reasons: summary.link.reasons
          .filter((item) => fixedCode(item.reason))
          .map(({ outcome, reason, count }) => ({ outcome, reason, count })),
        transitions: summary.link.transitions
          .filter((item) => fixedCode(item.reason))
          .map(({ outcome, reason, count }) => ({ outcome, reason, count })),
      },
    },
    null,
    2,
  );
}

/** Exports the redacted diagnostics summary as a local file via the system share sheet (or clipboard fallback). */
export async function exportDiagnosticsLog(
  summary: MobileDiagnosticsSummary,
): Promise<"shared" | "copied"> {
  const payload = formatRedactedDiagnostics(summary);
  if (!(await isAvailableAsync())) {
    await Clipboard.setStringAsync(payload);
    return "copied";
  }
  const folder = new Directory(Paths.cache, `pibot-diag-${randomUUID()}`);
  try {
    folder.create();
    const file = new File(folder, "pibot-mobile-diagnostics.json");
    file.create();
    await file.write(payload);
    await shareAsync(file.uri, {
      mimeType: "application/json",
      UTI: "public.json",
    });
    return "shared";
  } finally {
    try {
      if (folder.exists) folder.delete();
    } catch {
      // Cache cleanup failure is harmless; only redacted numbers and codes were written.
    }
  }
}

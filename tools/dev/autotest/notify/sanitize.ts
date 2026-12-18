import type { AutotestReport, NotificationPayload } from "../types.ts";

/**
 * Strips control characters (including NUL, CR, LF, tabs) and caps length so notification text
 * stays single-line and safe to display on every OS notification backend.
 */
export function sanitizeNotificationText(raw: string, maxLength: number): string {
  const cleaned = raw
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Explicitly removing ASCII control chars before OS notification delivery.
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLength - 1))}…`;
}

export function buildFailureNotification(report: AutotestReport): NotificationPayload {
  const title = sanitizeNotificationText(`Pi Bot autotest FAILED (${report.branch})`, 80);
  const parts = [`${report.shortSha}`];
  if (report.failedStage === "replay" && report.replay.summary) {
    const { passed, failed, total } = report.replay.summary;
    parts.push(`replay ${passed}/${total} passed, ${failed} failed`);
  } else if (report.failedStage) {
    parts.push(`stage=${report.failedStage}`);
  }
  if (report.failureReason) {
    parts.push(report.failureReason);
  }
  parts.push(`report: ${report.reportDir}`);
  const body = sanitizeNotificationText(parts.join(" | "), 220);
  return { title, body };
}

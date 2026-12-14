/**
 * Permission bypass is never offered. Its scheduling tools are off (owner 2026-12-02): CronCreate and ScheduleWakeup only live as long
 * as the session, so a "daily reminder" silently stops, and RemoteTrigger creates a task in
 * Anthropic's cloud, which would send the user's request out. Reminders and recurring work go
 * through Pi Bot's routines (routine_propose over the `pibot` bridge) instead.
 */
export const CLAUDE_NATIVE_SESSION_OPTIONS = {
  allowDangerouslySkipPermissions: false,
  disallowedTools: ["CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "RemoteTrigger"],
} as const;

// Claude’s sandbox cannot nest inside Pi Bot’s sandbox.
export const CLAUDE_SESSION_OPTIONS = {
  ...CLAUDE_NATIVE_SESSION_OPTIONS,
  sandbox: { enabled: false },
} as const;

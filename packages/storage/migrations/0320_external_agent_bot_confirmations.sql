-- On macOS and Linux each agent Bot is confirmed separately (subject bot:<botId>:<agentId>), so
-- widen the subject check; existing per-agent and custom confirmations are kept as they are.
CREATE TABLE external_agent_confirmations_next (
  subject TEXT PRIMARY KEY CHECK (
    subject IN ('codex', 'claude', 'cursor', 'opencode', 'antigravity', 'dsh', 'copilot', 'kimi', 'qwen', 'cline')
    OR subject LIKE 'custom:%'
    OR subject LIKE 'bot:%'
  ),
  confirmed_at TEXT NOT NULL
);
INSERT INTO external_agent_confirmations_next (subject, confirmed_at)
SELECT subject, confirmed_at FROM external_agent_confirmations ORDER BY rowid;
DROP TABLE external_agent_confirmations;
ALTER TABLE external_agent_confirmations_next RENAME TO external_agent_confirmations;

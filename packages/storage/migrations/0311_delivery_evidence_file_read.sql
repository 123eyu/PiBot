-- pibot:rebuild-referenced-tables
-- Widen delivery_evidence.kind so plan-output file reads (including screenshots read via
-- read_file) can be recorded as verifiable this-run observations.
CREATE TABLE delivery_evidence_next (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  root_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('command','screenshot','file_read','review','unverified')),
  source_id TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  created_at TEXT NOT NULL,
  UNIQUE(root_run_id,kind,source_id)
);
INSERT INTO delivery_evidence_next (
  id, bot_id, conversation_id, root_run_id, run_id, kind, source_id, payload_json, created_at
)
SELECT
  id, bot_id, conversation_id, root_run_id, run_id, kind, source_id, payload_json, created_at
FROM delivery_evidence
ORDER BY rowid;
DROP TABLE delivery_evidence;
ALTER TABLE delivery_evidence_next RENAME TO delivery_evidence;
CREATE INDEX delivery_evidence_scope ON delivery_evidence(bot_id,conversation_id,created_at DESC,id DESC);
CREATE INDEX delivery_evidence_conversation ON delivery_evidence(conversation_id);

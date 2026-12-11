-- pibot:compatible
-- One Bot messaging another (message_bot) and one Bot reading another Bot's direct chats
-- (read_bot_chats). New tables only, so the previous release ignores them.
-- bot_messages: one row per message_bot call. `chain_json` lists the Bot ids from the Bot that
-- started the exchange to the recipient, so depth and cycles are checked from records, never from
-- model text. `summary` is a short redacted excerpt of the reply; never the full message or reply.
CREATE TABLE IF NOT EXISTS bot_messages (
  id TEXT PRIMARY KEY,
  from_bot_id TEXT NOT NULL,
  from_run_id TEXT NOT NULL,
  from_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  from_conversation_id TEXT,
  tool_call_id TEXT NOT NULL,
  to_bot_id TEXT NOT NULL,
  to_name TEXT NOT NULL,
  to_conversation_id TEXT,
  to_run_id TEXT,
  chain_json TEXT NOT NULL CHECK(json_valid(chain_json)),
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('working','done','failed','stopped')),
  summary TEXT NOT NULL DEFAULT '',
  cost_usd REAL,
  unknown_cost_requests INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE(from_run_id, tool_call_id)
);
CREATE INDEX IF NOT EXISTS bot_messages_run ON bot_messages(from_run_id);
CREATE INDEX IF NOT EXISTS bot_messages_message ON bot_messages(from_message_id, created_at);
CREATE INDEX IF NOT EXISTS bot_messages_to_conversation ON bot_messages(to_conversation_id);
CREATE INDEX IF NOT EXISTS bot_messages_pair ON bot_messages(from_bot_id, to_bot_id, created_at);
CREATE INDEX IF NOT EXISTS bot_messages_open ON bot_messages(status) WHERE status='working';

-- bot_chat_reads: one row per read_bot_chats page of a topic, shown in that topic as
-- "Read by Bot <reader>". Counts and names only, never what was read.
CREATE TABLE IF NOT EXISTS bot_chat_reads (
  id TEXT PRIMARY KEY,
  reader_bot_id TEXT NOT NULL,
  reader_name TEXT NOT NULL,
  reader_run_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_count INTEGER NOT NULL CHECK(message_count >= 0),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_chat_reads_conversation ON bot_chat_reads(conversation_id, created_at);

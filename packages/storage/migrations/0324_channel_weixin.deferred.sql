-- pibot:deferred channel_accounts
-- Lets channel_accounts hold WeChat. Startup never runs this file: it runs once, when someone first
-- connects WeChat (runDeferredMigration), so everybody else can still open their data with a release
-- that does not know it. SQLite cannot widen a CHECK in place, so the table is rebuilt with every
-- column and index it has; the old table is dropped, never renamed, so references to it stay as
-- written.
--
-- A database may or may not have run this file. A later migration that touches channel_accounts must
-- work with both shapes. If it adds a column, add the column at the end here too: SELECT * below
-- fails, and changes nothing, when the number of columns differs. It copies by position, so never
-- reorder or rename columns.
CREATE TABLE channel_accounts_new (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL CHECK (platform IN ('telegram','feishu','dingtalk','wecom','slack','discord','weixin')),
  label TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  -- Platform cursor for catching up after a restart (e.g. Telegram update offset).
  cursor TEXT,
  created_at TEXT NOT NULL,
  -- The platform identity binds a saved cursor to the bot that produced it.
  platform_account_id TEXT DEFAULT NULL
);
INSERT INTO channel_accounts_new SELECT * FROM channel_accounts;
DROP TABLE channel_accounts;
ALTER TABLE channel_accounts_new RENAME TO channel_accounts;
-- One Pi per platform.
CREATE UNIQUE INDEX channel_accounts_platform ON channel_accounts(platform);

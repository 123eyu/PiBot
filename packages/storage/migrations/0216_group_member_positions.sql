-- pibot:rebuild-referenced-tables
CREATE TABLE group_members_new (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  bot_id TEXT NOT NULL REFERENCES bots(id),
  position INTEGER NOT NULL CHECK(position >= 0),
  joined_at TEXT NOT NULL,
  left_at TEXT,
  PRIMARY KEY(group_id, bot_id)
);

INSERT INTO group_members_new(group_id, bot_id, position, joined_at, left_at)
SELECT group_id, bot_id, position, joined_at, left_at FROM group_members;
DROP TABLE group_members;
ALTER TABLE group_members_new RENAME TO group_members;

CREATE INDEX group_members_bot ON group_members(bot_id);
CREATE UNIQUE INDEX group_members_active_position ON group_members(group_id, position) WHERE left_at IS NULL;
CREATE TRIGGER group_members_protect_coordinator BEFORE UPDATE OF left_at ON group_members
WHEN NEW.left_at IS NOT NULL AND EXISTS(SELECT 1 FROM groups WHERE id=NEW.group_id AND coordinator_bot_id=NEW.bot_id)
BEGIN SELECT RAISE(ABORT,'Cannot remove coordinator'); END;

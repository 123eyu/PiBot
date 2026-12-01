-- Temporary dispatch directory overrides bind only to the opened topic; they must not
-- replace the Bot's or group's prior folder selection for subsequent topics.
ALTER TABLE conversations ADD COLUMN dispatch_workplace INTEGER NOT NULL DEFAULT 0
  CHECK (dispatch_workplace IN (0, 1));

CREATE TABLE group_dispatch_workplace_baseline (
  group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
  folders TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(folders)),
  primary_folder_id TEXT
);

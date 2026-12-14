-- Keep existing rows and provenance while allowing DeepSeek Harness discovery.
ALTER TABLE skills RENAME COLUMN origin_tool TO old_origin_tool;
ALTER TABLE skills ADD COLUMN origin_tool TEXT
  CHECK (origin_tool IS NULL OR origin_tool IN ('claude-code','codex','cursor','pi','opencode','dsh'));
UPDATE skills SET origin_tool = old_origin_tool WHERE old_origin_tool IS NOT NULL;
ALTER TABLE skills DROP COLUMN old_origin_tool;
ALTER TABLE plugin_installations RENAME COLUMN origin_tool TO old_origin_tool;
ALTER TABLE plugin_installations ADD COLUMN origin_tool TEXT
  CHECK (origin_tool IS NULL OR origin_tool IN ('claude-code','codex','cursor','pi','opencode','dsh'));
UPDATE plugin_installations SET origin_tool = old_origin_tool WHERE old_origin_tool IS NOT NULL;
ALTER TABLE plugin_installations DROP COLUMN old_origin_tool;

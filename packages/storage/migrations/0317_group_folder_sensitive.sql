-- pibot:compatible
-- Folder permissions follow the registered path across a group's topic switches.
CREATE TABLE group_sensitive_folders (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  location TEXT NOT NULL,
  path TEXT NOT NULL,
  PRIMARY KEY (group_id, location, path)
);

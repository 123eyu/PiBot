-- pibot:compatible
-- Marks a working folder as sensitive so automatic package and code-host allowlists stay off.
-- Additive column with a 0 default so older desktop builds continue working unchanged.

ALTER TABLE working_folders ADD COLUMN sensitive INTEGER NOT NULL DEFAULT 0
  CHECK (sensitive IN (0, 1));

-- Preserve Bot rowids, foreign keys and triggers while widening the nullable preference.
ALTER TABLE bots RENAME COLUMN thinking_preference TO old_thinking_preference;
ALTER TABLE bots ADD COLUMN thinking_preference TEXT
  CHECK (thinking_preference IS NULL OR thinking_preference IN ('off','low','medium','high','xhigh','max'));
UPDATE bots SET thinking_preference = old_thinking_preference WHERE old_thinking_preference IS NOT NULL;
ALTER TABLE bots DROP COLUMN old_thinking_preference;

-- pibot:compatible
-- Record what started each Dream run ('schedule', 'idle', or 'manual') so summaries and logs
-- explain why a run happened. Older rows stay NULL and render without a trigger label.
ALTER TABLE memory_dream_runs ADD COLUMN trigger TEXT
  CHECK(trigger IS NULL OR trigger IN ('schedule','idle','manual'));

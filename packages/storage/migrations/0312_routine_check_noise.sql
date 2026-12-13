-- pibot:compatible
-- Stores bounded auto-detected and user-managed noise rules plus consecutive small-change
-- suggestion state for web check-first routines. Additive nullable column with NULL default
-- so older desktop builds keep working unchanged.

ALTER TABLE routine_check_state ADD COLUMN noise_json TEXT DEFAULT NULL
  CHECK(noise_json IS NULL OR json_valid(noise_json));

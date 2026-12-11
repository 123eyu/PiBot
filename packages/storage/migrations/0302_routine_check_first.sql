-- pibot:compatible
-- Check-first routine detector configuration, local-only state (bounded snapshots and seen IDs),
-- and per-day check counters. All changes are additive (nullable column with NULL default plus
-- two new tables), so older desktop builds and older mobile clients keep working unchanged.

ALTER TABLE routines ADD COLUMN check_json TEXT DEFAULT NULL
  CHECK(check_json IS NULL OR json_valid(check_json));

CREATE TABLE IF NOT EXISTS routine_check_state (
  routine_id TEXT PRIMARY KEY REFERENCES routines(id) ON DELETE CASCADE,
  check_hash TEXT NOT NULL,
  fingerprint TEXT DEFAULT NULL,
  snapshot_text TEXT DEFAULT NULL,
  seen_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(seen_ids_json)),
  last_checked_at TEXT DEFAULT NULL,
  last_changed_at TEXT DEFAULT NULL,
  last_outcome TEXT DEFAULT NULL
    CHECK(last_outcome IS NULL OR last_outcome IN ('unchanged','changed','failed','baseline')),
  last_error_code TEXT DEFAULT NULL,
  last_error_message TEXT DEFAULT NULL,
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK(consecutive_failures >= 0),
  failure_notified_at TEXT DEFAULT NULL,
  failure_dismissed_at TEXT DEFAULT NULL,
  backoff_until TEXT DEFAULT NULL,
  next_check_at TEXT DEFAULT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS routine_check_state_next
  ON routine_check_state(next_check_at);

CREATE INDEX IF NOT EXISTS routine_check_state_failure
  ON routine_check_state(failure_notified_at)
  WHERE failure_notified_at IS NOT NULL AND failure_dismissed_at IS NULL;

CREATE TABLE IF NOT EXISTS routine_check_daily (
  routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
  day_key TEXT NOT NULL,
  checks INTEGER NOT NULL DEFAULT 0 CHECK(checks >= 0),
  changes INTEGER NOT NULL DEFAULT 0 CHECK(changes >= 0),
  wakes INTEGER NOT NULL DEFAULT 0 CHECK(wakes >= 0),
  failures INTEGER NOT NULL DEFAULT 0 CHECK(failures >= 0),
  total_duration_ms INTEGER NOT NULL DEFAULT 0 CHECK(total_duration_ms >= 0),
  PRIMARY KEY (routine_id, day_key)
);

CREATE INDEX IF NOT EXISTS routine_check_daily_day
  ON routine_check_daily(day_key, routine_id);

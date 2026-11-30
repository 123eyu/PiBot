ALTER TABLE groups RENAME COLUMN auto_round_limit TO old_auto_round_limit;
ALTER TABLE groups ADD COLUMN auto_round_limit INTEGER NOT NULL DEFAULT 20 CHECK(auto_round_limit BETWEEN 1 AND 30);
UPDATE groups SET auto_round_limit = old_auto_round_limit;
ALTER TABLE groups DROP COLUMN old_auto_round_limit;

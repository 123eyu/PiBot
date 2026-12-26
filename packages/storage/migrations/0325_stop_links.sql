-- pibot:compatible
-- A stop looks up everything that works for the stopped run before it ends anything. Without these
-- indexes that lookup reads the whole history, and a stop gets slower with every task.
CREATE INDEX IF NOT EXISTS runs_automatic_children ON runs(parent_run_id, id) WHERE automatic=1;
CREATE INDEX IF NOT EXISTS run_recovery_automatic ON run_recovery(root_run_id, run_id)
  WHERE resumed_from IS NULL;
CREATE INDEX IF NOT EXISTS background_commands_owner ON background_commands(run_id, id);

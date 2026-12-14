-- pibot:compatible
-- Local consent stays out of portable Bot and team permissions.
ALTER TABLE bots ADD COLUMN sandbox_command_mode TEXT
  CHECK (sandbox_command_mode IN ('readonly_and_build', 'ask'));

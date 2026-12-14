-- pibot:compatible
-- Pin the built-in default Pi once on existing installs so it stays at the top of the sidebar
-- above other Bots and groups. Compatible migrations run once per database, so unpinning Pi
-- afterwards is preserved.

INSERT INTO sidebar_entries(conversation_key, bot_id, pinned_at)
SELECT 'dm:' || id, id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM bots
WHERE is_main = 1 AND archived_at IS NULL
ON CONFLICT(conversation_key) DO UPDATE SET
  pinned_at = COALESCE(sidebar_entries.pinned_at, excluded.pinned_at);

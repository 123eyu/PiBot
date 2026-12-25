-- pibot:compatible
-- What only this release knows about a "needs you" card: its own kind (`user_step`) and what it asks
-- for. 0.3.0 reads `detail` with a strict schema, so there the card stays one it can show, and this
-- column, which it never selects, says what it really is.
ALTER TABLE chat_notices ADD COLUMN extra TEXT CHECK(extra IS NULL OR json_valid(extra));
-- Cards written by builds between the two releases.
UPDATE chat_notices SET
  extra = json_patch(json_object('message', 'user_step'), json_object('ask', json_extract(detail, '$.ask'))),
  detail = json_set(json_remove(detail, '$.ask'), '$.message', 'window_other')
WHERE kind = 'computer_handoff' AND json_extract(detail, '$.message') = 'user_step';

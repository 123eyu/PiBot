-- pibot:compatible
-- What a card says about a step that leaves this computer. The previous release reads the card's
-- own record with a strict schema and could no longer open a chat with such a card in it.
CREATE TABLE IF NOT EXISTS approval_outward (
  approval_id TEXT PRIMARY KEY REFERENCES approvals(id) ON DELETE CASCADE,
  detail TEXT NOT NULL CHECK (json_valid(detail))
);
-- Test builds kept it in the card itself and used one error code of their own; both made the chat
-- unreadable for the previous release, and the code is gone from this one too. The other places
-- that hold the code are free text to both and stay as they are.
INSERT OR IGNORE INTO approval_outward(approval_id, detail)
  SELECT id, CASE WHEN status='pending' THEN json_extract(request,'$.outward')
    ELSE json_remove(json_extract(request,'$.outward'),'$.fields') END
  FROM approvals WHERE json_valid(request) AND json_type(request,'$.outward')='object';
UPDATE approvals SET request=json_remove(request,'$.outward')
  WHERE json_valid(request) AND json_type(request,'$.outward') IS NOT NULL;
UPDATE messages SET error_code='agent_external_request' WHERE error_code='agent_spoken_message';
UPDATE runs SET error_code='agent_external_request' WHERE error_code='agent_spoken_message';

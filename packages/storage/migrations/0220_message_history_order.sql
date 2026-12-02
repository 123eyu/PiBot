-- pibot:step message-history-order
-- pibot:compatible
-- Keep conversation history in execution-turn order when queued runs wait behind an active turn
-- (e.g. a user follow-up sent while an approval card is pending, or multiple @mentions in a group).
-- Columns are nullable with NULL defaults so older builds can still read and write messages safely,
-- untouched rows incur zero migration writes, and created_at/content are never altered.
ALTER TABLE messages ADD COLUMN history_at TEXT;
ALTER TABLE messages ADD COLUMN history_after INTEGER;

CREATE INDEX IF NOT EXISTS messages_conversation_history
  ON messages(conversation_id, COALESCE(history_at, created_at), COALESCE(history_after, 0));

CREATE TRIGGER IF NOT EXISTS runs_message_order_start
AFTER UPDATE OF status, started_at ON runs
WHEN OLD.started_at IS NULL AND NEW.started_at IS NOT NULL
BEGIN
  UPDATE messages
  SET
    history_at = CASE WHEN NEW.started_at > tail.at THEN NEW.started_at ELSE tail.at END,
    history_after = CASE WHEN NEW.started_at > tail.at THEN NULL ELSE tail.after + 1 END
  FROM (
    SELECT COALESCE(m.history_at, m.created_at) AS at, COALESCE(m.history_after, 0) AS after, m.rowid AS row
    FROM messages m
    WHERE m.conversation_id = NEW.conversation_id
      AND m.id <> NEW.message_id
      AND (
        NEW.user_message_id IS NULL
        OR m.id <> NEW.user_message_id
        OR EXISTS (
          SELECT 1 FROM runs o
          WHERE o.conversation_id = NEW.conversation_id
            AND o.user_message_id = NEW.user_message_id
            AND o.rowid < NEW.rowid
        )
        OR EXISTS (
          SELECT 1 FROM messages later
          WHERE later.conversation_id = NEW.conversation_id
            AND later.role = 'assistant'
            AND later.rowid > m.rowid
            AND later.rowid < (SELECT a.rowid FROM messages a WHERE a.id = NEW.message_id)
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM runs q
        WHERE q.conversation_id = NEW.conversation_id
          AND q.status = 'queued'
          AND q.id <> NEW.id
          AND (
            q.message_id = m.id
            OR (
              q.user_message_id = m.id
              AND m.role = 'user'
              AND NOT EXISTS (
                SELECT 1 FROM runs o2
                WHERE o2.conversation_id = NEW.conversation_id
                  AND o2.user_message_id = q.user_message_id
                  AND o2.rowid < q.rowid
              )
              AND NOT EXISTS (
                SELECT 1 FROM messages later2
                WHERE later2.conversation_id = NEW.conversation_id
                  AND later2.role = 'assistant'
                  AND later2.rowid > m.rowid
                  AND later2.rowid < (SELECT a2.rowid FROM messages a2 WHERE a2.id = q.message_id)
              )
            )
          )
      )
    ORDER BY COALESCE(m.history_at, m.created_at) DESC, COALESCE(m.history_after, 0) DESC, m.rowid DESC
    LIMIT 1
  ) AS tail
  WHERE messages.conversation_id = NEW.conversation_id
    AND messages.import_id IS NULL
    AND (
      messages.id = NEW.message_id
      OR (
        NEW.user_message_id IS NOT NULL
        AND messages.id = NEW.user_message_id
        AND messages.role = 'user'
        AND NOT EXISTS (
          SELECT 1 FROM runs o
          WHERE o.conversation_id = NEW.conversation_id
            AND o.user_message_id = NEW.user_message_id
            AND o.rowid < NEW.rowid
        )
        AND NOT EXISTS (
          SELECT 1 FROM messages later
          WHERE later.conversation_id = NEW.conversation_id
            AND later.role = 'assistant'
            AND later.rowid > messages.rowid
            AND later.rowid < (SELECT a.rowid FROM messages a WHERE a.id = NEW.message_id)
        )
      )
    )
    AND (
      (tail.at, tail.after, tail.row) > (COALESCE(messages.history_at, messages.created_at), COALESCE(messages.history_after, 0), messages.rowid)
      OR (NEW.started_at > tail.at AND messages.history_after IS NOT NULL)
    );

  UPDATE messages
  SET
    history_at = tail.at,
    history_after = tail.after + 1
  FROM (
    SELECT COALESCE(m.history_at, m.created_at) AS at, COALESCE(m.history_after, 0) AS after
    FROM messages m
    WHERE m.conversation_id = NEW.conversation_id
      AND NOT EXISTS (
        SELECT 1 FROM runs q
        WHERE q.conversation_id = NEW.conversation_id
          AND q.status = 'queued'
          AND (
            q.message_id = m.id
            OR (
              q.user_message_id = m.id
              AND m.role = 'user'
              AND NOT EXISTS (
                SELECT 1 FROM runs o
                WHERE o.conversation_id = NEW.conversation_id
                  AND o.user_message_id = q.user_message_id
                  AND o.rowid < q.rowid
              )
              AND NOT EXISTS (
                SELECT 1 FROM messages later
                WHERE later.conversation_id = NEW.conversation_id
                  AND later.role = 'assistant'
                  AND later.rowid > m.rowid
                  AND later.rowid < (SELECT a.rowid FROM messages a WHERE a.id = q.message_id)
              )
            )
          )
      )
    ORDER BY COALESCE(m.history_at, m.created_at) DESC, COALESCE(m.history_after, 0) DESC, m.rowid DESC
    LIMIT 1
  ) AS tail
  WHERE EXISTS (
      SELECT 1 FROM runs q
      WHERE q.conversation_id = NEW.conversation_id AND q.status = 'queued'
    )
    AND messages.conversation_id = NEW.conversation_id
    AND messages.import_id IS NULL
    AND EXISTS (
      SELECT 1 FROM runs q
      WHERE q.conversation_id = NEW.conversation_id
        AND q.status = 'queued'
        AND (
          q.message_id = messages.id
          OR (
            q.user_message_id = messages.id
            AND messages.role = 'user'
            AND NOT EXISTS (
              SELECT 1 FROM runs o
              WHERE o.conversation_id = NEW.conversation_id
                AND o.user_message_id = q.user_message_id
                AND o.rowid < q.rowid
            )
            AND NOT EXISTS (
              SELECT 1 FROM messages later
              WHERE later.conversation_id = NEW.conversation_id
                AND later.role = 'assistant'
                AND later.rowid > messages.rowid
                AND later.rowid < (SELECT a.rowid FROM messages a WHERE a.id = q.message_id)
            )
          )
        )
    )
    AND (COALESCE(messages.history_at, messages.created_at), COALESCE(messages.history_after, 0)) <= (tail.at, tail.after);
END;

CREATE TRIGGER IF NOT EXISTS runs_message_order_finish_queued
AFTER UPDATE OF status, finished_at ON runs
WHEN OLD.status = 'queued' AND OLD.started_at IS NULL AND NEW.status IN ('done','error','aborted') AND NEW.finished_at IS NOT NULL
BEGIN
  UPDATE messages
  SET
    history_at = CASE WHEN NEW.finished_at > tail.at THEN NEW.finished_at ELSE tail.at END,
    history_after = CASE WHEN NEW.finished_at > tail.at THEN NULL ELSE tail.after + 1 END
  FROM (
    SELECT COALESCE(m.history_at, m.created_at) AS at, COALESCE(m.history_after, 0) AS after, m.rowid AS row
    FROM messages m
    WHERE m.conversation_id = NEW.conversation_id
      AND m.id <> NEW.message_id
      AND (
        NEW.user_message_id IS NULL
        OR m.id <> NEW.user_message_id
        OR EXISTS (
          SELECT 1 FROM runs o
          WHERE o.conversation_id = NEW.conversation_id
            AND o.user_message_id = NEW.user_message_id
            AND o.rowid < NEW.rowid
        )
        OR EXISTS (
          SELECT 1 FROM messages later
          WHERE later.conversation_id = NEW.conversation_id
            AND later.role = 'assistant'
            AND later.rowid > m.rowid
            AND later.rowid < (SELECT a.rowid FROM messages a WHERE a.id = NEW.message_id)
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM runs q
        WHERE q.conversation_id = NEW.conversation_id
          AND q.status = 'queued'
          AND q.id <> NEW.id
          AND (
            q.message_id = m.id
            OR (
              q.user_message_id = m.id
              AND m.role = 'user'
              AND NOT EXISTS (
                SELECT 1 FROM runs o2
                WHERE o2.conversation_id = NEW.conversation_id
                  AND o2.user_message_id = q.user_message_id
                  AND o2.rowid < q.rowid
              )
              AND NOT EXISTS (
                SELECT 1 FROM messages later2
                WHERE later2.conversation_id = NEW.conversation_id
                  AND later2.role = 'assistant'
                  AND later2.rowid > m.rowid
                  AND later2.rowid < (SELECT a2.rowid FROM messages a2 WHERE a2.id = q.message_id)
              )
            )
          )
      )
    ORDER BY COALESCE(m.history_at, m.created_at) DESC, COALESCE(m.history_after, 0) DESC, m.rowid DESC
    LIMIT 1
  ) AS tail
  WHERE messages.conversation_id = NEW.conversation_id
    AND messages.import_id IS NULL
    AND (
      messages.id = NEW.message_id
      OR (
        NEW.user_message_id IS NOT NULL
        AND messages.id = NEW.user_message_id
        AND messages.role = 'user'
        AND NOT EXISTS (
          SELECT 1 FROM runs o
          WHERE o.conversation_id = NEW.conversation_id
            AND o.user_message_id = NEW.user_message_id
            AND o.rowid < NEW.rowid
        )
        AND NOT EXISTS (
          SELECT 1 FROM messages later
          WHERE later.conversation_id = NEW.conversation_id
            AND later.role = 'assistant'
            AND later.rowid > messages.rowid
            AND later.rowid < (SELECT a.rowid FROM messages a WHERE a.id = NEW.message_id)
        )
      )
    )
    AND (
      (tail.at, tail.after, tail.row) > (COALESCE(messages.history_at, messages.created_at), COALESCE(messages.history_after, 0), messages.rowid)
      OR (NEW.finished_at > tail.at AND messages.history_after IS NOT NULL)
    );

  UPDATE messages
  SET
    history_at = tail.at,
    history_after = tail.after + 1
  FROM (
    SELECT COALESCE(m.history_at, m.created_at) AS at, COALESCE(m.history_after, 0) AS after
    FROM messages m
    WHERE m.conversation_id = NEW.conversation_id
      AND NOT EXISTS (
        SELECT 1 FROM runs q
        WHERE q.conversation_id = NEW.conversation_id
          AND q.status = 'queued'
          AND (
            q.message_id = m.id
            OR (
              q.user_message_id = m.id
              AND m.role = 'user'
              AND NOT EXISTS (
                SELECT 1 FROM runs o
                WHERE o.conversation_id = NEW.conversation_id
                  AND o.user_message_id = q.user_message_id
                  AND o.rowid < q.rowid
              )
              AND NOT EXISTS (
                SELECT 1 FROM messages later
                WHERE later.conversation_id = NEW.conversation_id
                  AND later.role = 'assistant'
                  AND later.rowid > m.rowid
                  AND later.rowid < (SELECT a.rowid FROM messages a WHERE a.id = q.message_id)
              )
            )
          )
      )
    ORDER BY COALESCE(m.history_at, m.created_at) DESC, COALESCE(m.history_after, 0) DESC, m.rowid DESC
    LIMIT 1
  ) AS tail
  WHERE EXISTS (
      SELECT 1 FROM runs q
      WHERE q.conversation_id = NEW.conversation_id AND q.status = 'queued'
    )
    AND messages.conversation_id = NEW.conversation_id
    AND messages.import_id IS NULL
    AND EXISTS (
      SELECT 1 FROM runs q
      WHERE q.conversation_id = NEW.conversation_id
        AND q.status = 'queued'
        AND (
          q.message_id = messages.id
          OR (
            q.user_message_id = messages.id
            AND messages.role = 'user'
            AND NOT EXISTS (
              SELECT 1 FROM runs o
              WHERE o.conversation_id = NEW.conversation_id
                AND o.user_message_id = q.user_message_id
                AND o.rowid < q.rowid
            )
            AND NOT EXISTS (
              SELECT 1 FROM messages later
              WHERE later.conversation_id = NEW.conversation_id
                AND later.role = 'assistant'
                AND later.rowid > messages.rowid
                AND later.rowid < (SELECT a.rowid FROM messages a WHERE a.id = q.message_id)
            )
          )
        )
    )
    AND (COALESCE(messages.history_at, messages.created_at), COALESCE(messages.history_after, 0)) <= (tail.at, tail.after);
END;

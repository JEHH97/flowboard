-- Phase 0 backend stabilization.
-- Upgrades a database created with only 0001_init.sql without losing data:
-- fractional ordering stays double precision, card labels move from a JSON
-- array of names to a card_labels join table, and cards/columns gain an
-- optimistic-concurrency version.

-- Normalize existing positions so fractional gaps are clean and positive.
UPDATE columns AS c
SET "order" = ranked.rn * 1024
FROM (
  SELECT id, row_number() OVER (
    PARTITION BY board_id ORDER BY "order", id
  ) AS rn
  FROM columns
) AS ranked
WHERE c.id = ranked.id;

UPDATE cards AS c
SET "order" = ranked.rn * 1024
FROM (
  SELECT id, row_number() OVER (
    PARTITION BY column_id ORDER BY "order", updated_at, id
  ) AS rn
  FROM cards
) AS ranked
WHERE c.id = ranked.id;

ALTER TABLE columns
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
ALTER TABLE cards
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS card_labels (
  card_id uuid NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  label_id uuid NOT NULL REFERENCES board_labels(id) ON DELETE CASCADE,
  PRIMARY KEY (card_id, label_id)
);

-- Backfill: create any board label referenced by the legacy JSON names,
-- then link cards to labels. Unknown names get a neutral default color.
INSERT INTO board_labels (board_id, name, color)
SELECT DISTINCT col.board_id, label_name, '#dce7f5'
FROM cards AS c
JOIN columns AS col ON col.id = c.column_id
CROSS JOIN LATERAL jsonb_array_elements_text(
  CASE WHEN jsonb_typeof(c.labels) = 'array' THEN c.labels ELSE '[]'::jsonb END
) AS label_name
WHERE length(trim(label_name)) > 0
ON CONFLICT (board_id, name) DO NOTHING;

INSERT INTO card_labels (card_id, label_id)
SELECT DISTINCT c.id, bl.id
FROM cards AS c
JOIN columns AS col ON col.id = c.column_id
CROSS JOIN LATERAL jsonb_array_elements_text(
  CASE WHEN jsonb_typeof(c.labels) = 'array' THEN c.labels ELSE '[]'::jsonb END
) AS label_name
JOIN board_labels AS bl
  ON bl.board_id = col.board_id AND bl.name = label_name
ON CONFLICT DO NOTHING;

ALTER TABLE cards DROP COLUMN IF EXISTS labels;

CREATE INDEX IF NOT EXISTS boards_workspace_id_idx
  ON boards (workspace_id);
CREATE INDEX IF NOT EXISTS memberships_board_id_idx
  ON memberships (board_id);
CREATE INDEX IF NOT EXISTS invitations_board_id_idx
  ON invitations (board_id);
CREATE INDEX IF NOT EXISTS columns_board_order_idx
  ON columns (board_id, "order");
CREATE INDEX IF NOT EXISTS cards_column_order_idx
  ON cards (column_id, "order");
CREATE INDEX IF NOT EXISTS cards_assignee_id_idx
  ON cards (assignee_id);
CREATE INDEX IF NOT EXISTS card_labels_label_id_idx
  ON card_labels (label_id);
CREATE INDEX IF NOT EXISTS refresh_sessions_user_id_idx
  ON refresh_sessions (user_id);

ALTER TABLE columns
  ADD CONSTRAINT columns_order_positive CHECK ("order" > 0);
ALTER TABLE cards
  ADD CONSTRAINT cards_order_positive CHECK ("order" > 0);
ALTER TABLE columns
  ADD CONSTRAINT columns_version_positive CHECK (version >= 1);
ALTER TABLE cards
  ADD CONSTRAINT cards_version_positive CHECK (version >= 1);

-- Phase 3d archive / trash.
-- Archiving is a soft state, not a delete: cards and columns gain
-- archived_at / archived_by and disappear from the active board while
-- keeping their fractional order, comments, checklist and labels, so
-- restoring puts them back exactly where they were. archived_by is
-- SET NULL so the record survives account deletion. Permanent
-- deletion is only possible from the archived list and keeps using
-- the existing card.deleted / column.deleted activity actions; the
-- new archived/restored actions join the log in the same migration
-- so a mutation and its activity entry commit together from the
-- first deploy.

ALTER TABLE cards
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_by uuid
    REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE columns
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_by uuid
    REFERENCES users(id) ON DELETE SET NULL;

-- Active-board reads filter on archived_at IS NULL per column/board;
-- the trash list reads the archived slice newest first.
CREATE INDEX IF NOT EXISTS cards_column_archived_idx
  ON cards (column_id, archived_at, "order" ASC, id ASC);
CREATE INDEX IF NOT EXISTS cards_archived_at_idx
  ON cards (archived_at DESC, id DESC)
  WHERE archived_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS columns_board_archived_idx
  ON columns (board_id, archived_at, "order" ASC, id ASC);
CREATE INDEX IF NOT EXISTS columns_archived_at_idx
  ON columns (archived_at DESC, id DESC)
  WHERE archived_at IS NOT NULL;

-- Widen the activity action enum (constraint name from 0004/0006).
ALTER TABLE board_activity
  DROP CONSTRAINT IF EXISTS board_activity_action_check;
ALTER TABLE board_activity
  ADD CONSTRAINT board_activity_action_check CHECK (
    action IN (
      'card.created', 'card.updated', 'card.moved', 'card.deleted',
      'card.archived', 'card.restored',
      'column.created', 'column.updated', 'column.moved',
      'column.deleted', 'column.archived', 'column.restored',
      'board.updated', 'label.created', 'label.deleted',
      'member.joined',
      'comment.created', 'comment.updated', 'comment.deleted',
      'checklist.created', 'checklist.completed',
      'checklist.reopened', 'checklist.updated', 'checklist.deleted'
    )
  );

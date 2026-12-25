-- Phase 3c card checklists: one checklist per card.
-- An item belongs to a card (cascade: deleting the card deletes its
-- checklist) and carries a denormalised board_id so board-scoped
-- progress aggregates and permission checks never join through
-- columns. Order is fractional, exactly like cards and columns, with
-- a version for optimistic concurrency on toggle/rename/move.
-- done_by/done_at remember who completed an item; done_by is SET NULL
-- so history survives account deletion. The activity log learns the
-- checklist actions in the same migration so an item mutation and
-- its activity entry can commit together from the first deploy.

CREATE TABLE IF NOT EXISTS checklist_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  card_id uuid NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (
    char_length(title) BETWEEN 1 AND 200 AND btrim(title) <> ''
  ),
  done boolean NOT NULL DEFAULT false,
  done_by uuid REFERENCES users(id) ON DELETE SET NULL,
  done_at timestamptz,
  "order" double precision NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS checklist_items_card_order_idx
  ON checklist_items (card_id, "order" ASC, id ASC);

CREATE INDEX IF NOT EXISTS checklist_items_board_idx
  ON checklist_items (board_id);

-- Widen the activity enums. Constraint names are the ones Postgres
-- generated for the inline CHECKs in 0004; dropping by name keeps the
-- migration idempotent on re-runs against an already-widened table.
ALTER TABLE board_activity
  DROP CONSTRAINT IF EXISTS board_activity_entity_type_check;
ALTER TABLE board_activity
  ADD CONSTRAINT board_activity_entity_type_check CHECK (
    entity_type IN (
      'card', 'column', 'board', 'label', 'member', 'comment', 'checklist'
    )
  );

ALTER TABLE board_activity
  DROP CONSTRAINT IF EXISTS board_activity_action_check;
ALTER TABLE board_activity
  ADD CONSTRAINT board_activity_action_check CHECK (
    action IN (
      'card.created', 'card.updated', 'card.moved', 'card.deleted',
      'column.created', 'column.updated', 'column.moved', 'column.deleted',
      'board.updated', 'label.created', 'label.deleted', 'member.joined',
      'comment.created', 'comment.updated', 'comment.deleted',
      'checklist.created', 'checklist.completed', 'checklist.reopened',
      'checklist.updated', 'checklist.deleted'
    )
  );

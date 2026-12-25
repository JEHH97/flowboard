-- Phase 3a board activity log.
-- One row per board mutation, written in the same transaction as the
-- mutation itself. entity_id deliberately has no foreign key: history
-- must survive the card/column/label it describes being deleted.
-- metadata is a flat render snapshot (titles and names as they were at
-- mutation time) so entries never need fragile joins to display.
-- seq is the realtime sequence of the activity.created event that
-- follows the mutation event; seeded history has no event, hence NULL.
-- Retention is indefinite for now; the log dies with its board.

CREATE TABLE IF NOT EXISTS board_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  actor_name text,
  entity_type text NOT NULL CHECK (
    entity_type IN ('card', 'column', 'board', 'label', 'member')
  ),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (
    action IN (
      'card.created', 'card.updated', 'card.moved', 'card.deleted',
      'column.created', 'column.updated', 'column.moved', 'column.deleted',
      'board.updated', 'label.created', 'label.deleted', 'member.joined'
    )
  ),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  seq bigint CHECK (seq IS NULL OR seq >= 1),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS board_activity_board_created_idx
  ON board_activity (board_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS board_activity_entity_created_idx
  ON board_activity (entity_id, created_at DESC, id DESC);

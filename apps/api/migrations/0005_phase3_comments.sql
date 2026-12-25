-- Phase 3b card comments with structured mentions.
-- A comment belongs to a card (cascade: deleting the card deletes its
-- conversation) and carries a denormalised board_id so board-scoped
-- queries, counts and permission checks never need a join through
-- columns. Mentions are structured rows validated against board
-- membership at write time; the body stays plain text and the
-- "@Display Name" occurrence is matched at render time, so no raw
-- HTML or markdown is ever stored. The activity log learns the three
-- comment actions in the same migration so a comment mutation and its
-- activity entry can commit together from the first deploy.

CREATE TABLE IF NOT EXISTS card_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  card_id uuid NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (
    char_length(body) BETWEEN 1 AND 2000 AND btrim(body) <> ''
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz
);

CREATE INDEX IF NOT EXISTS card_comments_card_created_idx
  ON card_comments (card_id, created_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS card_comments_board_idx
  ON card_comments (board_id);

-- The per-author anti-spam window counts recent comments by author.
CREATE INDEX IF NOT EXISTS card_comments_author_created_idx
  ON card_comments (author_id, created_at DESC);

CREATE TABLE IF NOT EXISTS comment_mentions (
  comment_id uuid NOT NULL REFERENCES card_comments(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (comment_id, user_id)
);

CREATE INDEX IF NOT EXISTS comment_mentions_user_idx
  ON comment_mentions (user_id);

-- Widen the activity enums. Constraint names are the ones Postgres
-- generated for the inline CHECKs in 0004; dropping by name keeps the
-- migration idempotent on re-runs against an already-widened table.
ALTER TABLE board_activity
  DROP CONSTRAINT IF EXISTS board_activity_entity_type_check;
ALTER TABLE board_activity
  ADD CONSTRAINT board_activity_entity_type_check CHECK (
    entity_type IN ('card', 'column', 'board', 'label', 'member', 'comment')
  );

ALTER TABLE board_activity
  DROP CONSTRAINT IF EXISTS board_activity_action_check;
ALTER TABLE board_activity
  ADD CONSTRAINT board_activity_action_check CHECK (
    action IN (
      'card.created', 'card.updated', 'card.moved', 'card.deleted',
      'column.created', 'column.updated', 'column.moved', 'column.deleted',
      'board.updated', 'label.created', 'label.deleted', 'member.joined',
      'comment.created', 'comment.updated', 'comment.deleted'
    )
  );

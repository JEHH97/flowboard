-- Phase 3e board templates.
-- Templates themselves are predefined, versioned definitions in code
-- (packages/shared), so they need no tables: creating a board from a
-- template seeds ordinary columns, labels and sample cards in the same
-- transaction as the board. The only schema change is widening the
-- activity action enum with board.created, so a board's history starts
-- with its creation (and the template it came from, when any) in the
-- same migration that ships the feature.

ALTER TABLE board_activity
  DROP CONSTRAINT IF EXISTS board_activity_action_check;
ALTER TABLE board_activity
  ADD CONSTRAINT board_activity_action_check CHECK (
    action IN (
      'card.created', 'card.updated', 'card.moved', 'card.deleted',
      'card.archived', 'card.restored',
      'column.created', 'column.updated', 'column.moved',
      'column.deleted', 'column.archived', 'column.restored',
      'board.created', 'board.updated',
      'label.created', 'label.deleted',
      'member.joined',
      'comment.created', 'comment.updated', 'comment.deleted',
      'checklist.created', 'checklist.completed',
      'checklist.reopened', 'checklist.updated', 'checklist.deleted'
    )
  );

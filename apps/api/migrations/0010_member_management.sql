-- Member management (post-v2.0.0): role changes, removals, leaving
-- and invitation revocation join the activity log. Membership and
-- invitation rows already exist (0001), and revoking an invitation
-- deletes its row rather than keeping token material for audit, so
-- the only schema change is widening the activity enums — the same
-- pattern every phase since 3a has used.

ALTER TABLE board_activity
  DROP CONSTRAINT IF EXISTS board_activity_entity_type_check;
ALTER TABLE board_activity
  ADD CONSTRAINT board_activity_entity_type_check CHECK (
    entity_type IN (
      'card', 'column', 'board', 'label', 'member', 'invitation',
      'comment', 'checklist', 'automation'
    )
  );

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
      'member.joined', 'member.role_changed', 'member.removed',
      'member.left', 'invitation.revoked',
      'comment.created', 'comment.updated', 'comment.deleted',
      'checklist.created', 'checklist.completed',
      'checklist.reopened', 'checklist.updated', 'checklist.deleted',
      'automation.created', 'automation.updated', 'automation.deleted',
      'automation.disabled', 'automation.moved', 'automation.assigned',
      'automation.labeled', 'automation.archived'
    )
  );

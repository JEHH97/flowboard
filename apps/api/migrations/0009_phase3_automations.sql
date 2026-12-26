-- Phase 3f board automations: user-defined "when X, do Y" rules.
-- One rule = one trigger + optional conditions + one action, stored
-- as JSONB validated by the shared Zod schemas on every write (the
-- shape evolves by extending discriminated unions, not by adding
-- columns per trigger/action kind). References inside the JSON
-- (columns, labels, people) are validated against the board at
-- create/edit time and re-checked at run time: a reference that
-- disappears disables the rule with a human-readable reason instead
-- of breaking the mutation that triggered it.
-- position is the deterministic evaluation order (creation order).
-- created_by is SET NULL so rules survive account deletion.

CREATE TABLE IF NOT EXISTS board_automations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  trigger jsonb NOT NULL,
  conditions jsonb NOT NULL DEFAULT '{"columnId": null, "labelId": null}'::jsonb,
  action jsonb NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  disabled_reason text CHECK (
    disabled_reason IS NULL OR char_length(disabled_reason) <= 300
  ),
  position double precision NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS board_automations_board_position_idx
  ON board_automations (board_id, position ASC, created_at ASC, id ASC);

-- Widen the activity enums: rule CRUD, engine disable, and the four
-- execution verbs join the log in the same migration so a rule and
-- its history commit together from the first deploy.
ALTER TABLE board_activity
  DROP CONSTRAINT IF EXISTS board_activity_entity_type_check;
ALTER TABLE board_activity
  ADD CONSTRAINT board_activity_entity_type_check CHECK (
    entity_type IN (
      'card', 'column', 'board', 'label', 'member', 'comment',
      'checklist', 'automation'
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
      'member.joined',
      'comment.created', 'comment.updated', 'comment.deleted',
      'checklist.created', 'checklist.completed',
      'checklist.reopened', 'checklist.updated', 'checklist.deleted',
      'automation.created', 'automation.updated', 'automation.deleted',
      'automation.disabled', 'automation.moved', 'automation.assigned',
      'automation.labeled', 'automation.archived'
    )
  );

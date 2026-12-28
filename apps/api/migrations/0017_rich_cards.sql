create table if not exists checklists (
  id uuid primary key default gen_random_uuid(),
  card_id uuid not null references cards(id) on delete cascade,
  board_id uuid not null references boards(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 100),
  position double precision not null default 1024,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists checklists_card_position_idx on checklists(card_id, position, id);
create index if not exists checklists_board_idx on checklists(board_id);
alter table checklist_items add column if not exists checklist_id uuid references checklists(id) on delete cascade;
create index if not exists checklist_items_checklist_idx on checklist_items(checklist_id, "order", id);
-- Backfill one default group per card that already has items.
insert into checklists (card_id, board_id, title, position)
select distinct ci.card_id, ci.board_id, 'Checklist', 1024
from checklist_items ci
where ci.checklist_id is null
  and not exists (select 1 from checklists c where c.card_id = ci.card_id);
update checklist_items ci
set checklist_id = c.id
from checklists c
where c.card_id = ci.card_id and ci.checklist_id is null;

create table if not exists card_dependencies (
  board_id uuid not null references boards(id) on delete cascade,
  card_id uuid not null references cards(id) on delete cascade,
  depends_on_card_id uuid not null references cards(id) on delete cascade,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (card_id, depends_on_card_id),
  check (card_id <> depends_on_card_id)
);
create index if not exists card_dependencies_board_idx on card_dependencies(board_id);
create index if not exists card_dependencies_depends_idx on card_dependencies(depends_on_card_id);

create table if not exists custom_fields (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references boards(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  type text not null check (type in ('text','number','select','date')),
  options jsonb not null default '[]'::jsonb,
  position double precision not null default 1024,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists custom_fields_board_name_unique on custom_fields(board_id, lower(name));
create index if not exists custom_fields_board_position_idx on custom_fields(board_id, position, id);

create table if not exists card_custom_values (
  card_id uuid not null references cards(id) on delete cascade,
  field_id uuid not null references custom_fields(id) on delete cascade,
  board_id uuid not null references boards(id) on delete cascade,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (card_id, field_id)
);
create index if not exists card_custom_values_board_idx on card_custom_values(board_id);
create index if not exists card_custom_values_field_idx on card_custom_values(field_id);

create table if not exists card_attachments (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references boards(id) on delete cascade,
  card_id uuid not null references cards(id) on delete cascade,
  file_name text not null check (char_length(file_name) between 1 and 255),
  content_type text not null check (char_length(content_type) between 1 and 120),
  size_bytes integer not null check (size_bytes >= 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text not null unique,
  uploaded_by uuid references users(id) on delete set null,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists card_attachments_card_idx on card_attachments(card_id, created_at);
create index if not exists card_attachments_board_idx on card_attachments(board_id);
create index if not exists card_attachments_expiry_idx on card_attachments(expires_at) where expires_at is not null;

alter table board_activity drop constraint if exists board_activity_action_check;
alter table board_activity drop constraint if exists board_activity_entity_type_check;
alter table board_activity add constraint board_activity_action_check check (action in (
  'card.created','card.updated','card.moved','card.deleted','card.archived','card.restored',
  'column.created','column.updated','column.moved','column.deleted','column.archived','column.restored',
  'board.created','board.updated','label.created','label.deleted','member.joined','member.role_changed',
  'member.removed','member.left','invitation.revoked','ownership.requested','ownership.transferred','ownership.cancelled',
  'comment.created','comment.updated','comment.deleted','checklist.created','checklist.completed',
  'checklist.reopened','checklist.updated','checklist.deleted','automation.created','automation.updated',
  'automation.deleted','automation.disabled','automation.moved','automation.assigned','automation.labeled','automation.archived',
  'attachment.created','attachment.deleted','dependency.created','dependency.deleted',
  'custom_field.created','custom_field.updated','custom_field.deleted'
));
alter table board_activity add constraint board_activity_entity_type_check check (entity_type in (
  'card','column','board','label','member','invitation','comment','checklist','automation',
  'attachment','dependency','custom_field'
));

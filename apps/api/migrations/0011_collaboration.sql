alter table columns add column if not exists wip_limit integer;
alter table columns add constraint columns_wip_limit_check check (wip_limit is null or (wip_limit >= 1 and wip_limit <= 10000));
alter table cards add column if not exists priority text not null default 'none';
alter table cards add column if not exists start_date timestamptz;
alter table cards add constraint cards_priority_check check (priority in ('none','low','medium','high','urgent'));
alter table cards add constraint cards_date_order_check check (start_date is null or due_date is null or start_date <= due_date);
create index if not exists cards_priority_idx on cards(priority);
create index if not exists cards_due_date_idx on cards(due_date) where archived_at is null;

create table if not exists notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  board_id uuid references boards(id) on delete cascade,
  card_id uuid references cards(id) on delete cascade,
  actor_id uuid references users(id) on delete set null,
  actor_name text,
  type text not null check (type in ('mention','assigned','comment','due_soon','due_overdue','ownership','automation','system')),
  title text not null,
  body text not null default '',
  group_key text not null,
  dedupe_key text,
  count integer not null default 1 check (count >= 1),
  read_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists notifications_user_unread_idx on notifications(user_id, read_at, updated_at desc, id desc);
create unique index if not exists notifications_dedupe_idx on notifications(user_id, dedupe_key) where dedupe_key is not null;
create index if not exists notifications_group_idx on notifications(user_id, group_key, read_at);

create table if not exists ownership_transfers (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references boards(id) on delete cascade,
  from_user_id uuid not null references users(id) on delete cascade,
  to_user_id uuid not null references users(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','cancelled','expired')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index if not exists ownership_transfers_pending_board_idx on ownership_transfers(board_id) where status = 'pending';
create index if not exists ownership_transfers_to_idx on ownership_transfers(to_user_id, status, expires_at);

create table if not exists user_preferences (
  user_id uuid primary key references users(id) on delete cascade,
  locale text not null default 'en' check (locale in ('en','es')),
  onboarding_dismissed boolean not null default false,
  onboarding_steps jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table board_activity drop constraint if exists board_activity_action_check;
alter table board_activity drop constraint if exists board_activity_entity_type_check;
alter table board_activity add constraint board_activity_action_check check (action in (
  'card.created','card.updated','card.moved','card.deleted','card.archived','card.restored',
  'column.created','column.updated','column.moved','column.deleted','column.archived','column.restored',
  'board.created','board.updated','label.created','label.deleted','member.joined','member.role_changed',
  'member.removed','member.left','invitation.revoked','ownership.requested','ownership.transferred','ownership.cancelled',
  'comment.created','comment.updated','comment.deleted','checklist.created','checklist.completed',
  'checklist.reopened','checklist.updated','checklist.deleted','automation.created','automation.updated',
  'automation.deleted','automation.disabled','automation.moved','automation.assigned','automation.labeled','automation.archived'
));
alter table board_activity add constraint board_activity_entity_type_check check (entity_type in (
  'card','column','board','label','member','invitation','comment','checklist','automation'
));

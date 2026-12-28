create table if not exists user_templates (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references users(id) on delete cascade,
  board_id uuid references boards(id) on delete cascade,
  scope text not null default 'private' check (scope in ('private','board')),
  kind text not null check (kind in ('board','card','checklist')),
  name text not null,
  description text not null default '',
  payload jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists user_templates_owner_idx on user_templates(owner_id, updated_at desc);
create index if not exists user_templates_board_idx on user_templates(board_id, scope, updated_at desc);

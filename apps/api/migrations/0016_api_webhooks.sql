create table if not exists api_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  token_hash text not null unique,
  scopes text[] not null default array['read'],
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists api_tokens_user_idx on api_tokens(user_id, created_at desc);

create table if not exists webhooks (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references boards(id) on delete cascade,
  created_by uuid references users(id) on delete set null,
  url text not null,
  secret text not null,
  events text[] not null default array['*'],
  enabled boolean not null default true,
  last_status integer,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists webhooks_board_idx on webhooks(board_id, enabled);

create table if not exists card_buttons (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references boards(id) on delete cascade,
  name text not null,
  action jsonb not null,
  position double precision not null default 1024,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists card_buttons_board_idx on card_buttons(board_id, position);

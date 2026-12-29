create table if not exists board_event_log (
  board_id uuid not null references boards(id) on delete cascade,
  seq bigint not null,
  event jsonb not null,
  created_at timestamptz not null default now(),
  primary key (board_id, seq)
);
create index if not exists board_event_log_created_idx on board_event_log(created_at);

create table if not exists jobs (
  id uuid primary key default gen_random_uuid(),
  type text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','running','done','failed')),
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  run_at timestamptz not null default now(),
  locked_at timestamptz,
  locked_by text,
  last_error text,
  dedupe_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists jobs_ready_idx on jobs(status, run_at, created_at);
create unique index if not exists jobs_dedupe_idx on jobs(dedupe_key) where dedupe_key is not null and status in ('pending','running');

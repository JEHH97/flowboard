create table if not exists card_links (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references boards(id) on delete cascade,
  card_id uuid not null references cards(id) on delete cascade,
  url text not null check (url ~ '^https?://'),
  title text not null default '',
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists card_links_card_idx on card_links(card_id, created_at);
create index if not exists card_links_board_idx on card_links(board_id);

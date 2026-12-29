-- Ephemeral demo sandboxes: each demo session is its own user row
-- with an expiry; logout/TTL deletes the user and everything it owns.
alter table users add column if not exists demo_expires_at timestamptz;
create index if not exists users_demo_expires_idx
  on users(demo_expires_at) where demo_expires_at is not null;

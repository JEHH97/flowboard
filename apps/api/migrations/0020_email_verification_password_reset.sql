-- Email ownership verification and password reset.
alter table users add column if not exists email_verified_at timestamptz;
alter table users alter column password_hash drop not null;

-- Demo identities are not mailbox accounts and never enter these flows.
update users
set email_verified_at = now()
where email_verified_at is null
  and (demo_expires_at is not null
    or email = 'demo@flowboard.dev'
    or email like '%@demo.flowboard.dev');

create table if not exists auth_email_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  purpose text not null check (purpose in ('verify_email', 'password_reset')),
  email text not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists auth_email_tokens_user_purpose_created_idx
  on auth_email_tokens (user_id, purpose, created_at desc);
create index if not exists auth_email_tokens_expires_idx
  on auth_email_tokens (expires_at);

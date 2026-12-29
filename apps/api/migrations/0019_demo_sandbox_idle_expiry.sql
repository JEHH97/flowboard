-- Demo sandbox expiry becomes idle-based: 2 hours without
-- authenticated activity, 8 hours maximum from creation.
-- demo_expires_at stays the effective expiry the reaper reads.
alter table users add column if not exists demo_last_activity_at timestamptz;
alter table users add column if not exists demo_absolute_expires_at timestamptz;

-- Backfill sandboxes created under the old 24 h absolute TTL:
-- creation was demo_expires_at - 24 h, so the absolute cap is
-- demo_expires_at - 16 h and the idle deadline demo_expires_at - 22 h.
update users
set demo_absolute_expires_at = demo_expires_at - interval '16 hours',
    demo_last_activity_at = demo_expires_at - interval '24 hours',
    demo_expires_at = demo_expires_at - interval '22 hours'
where demo_expires_at is not null
  and demo_absolute_expires_at is null;

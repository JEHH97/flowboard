-- Phase 2 scalable realtime.
-- boards.realtime_seq is the per-board event sequence, incremented in the
-- same transaction as each board mutation so event order always matches
-- commit order across API instances. Clients resync from a snapshot when
-- they detect a sequence gap.
-- consumed_socket_tickets makes WebSocket tickets single-use across
-- instances: the first instance to insert the jti wins, every replay
-- (same or another instance) conflicts and is rejected.

ALTER TABLE boards
  ADD COLUMN IF NOT EXISTS realtime_seq bigint NOT NULL DEFAULT 0;

ALTER TABLE boards
  ADD CONSTRAINT boards_realtime_seq_nonnegative CHECK (realtime_seq >= 0);

CREATE TABLE IF NOT EXISTS consumed_socket_tickets (
  jti uuid PRIMARY KEY,
  board_id uuid NOT NULL,
  user_id uuid NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS consumed_socket_tickets_expires_idx
  ON consumed_socket_tickets (expires_at);

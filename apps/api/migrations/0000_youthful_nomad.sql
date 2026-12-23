-- Initial marker migration for Drizzle
-- This migration is intentionally minimal

CREATE TABLE IF NOT EXISTS _drizzle_migrations (
  id SERIAL PRIMARY KEY,
  hash TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

INSERT INTO _drizzle_migrations (hash) VALUES ('init');

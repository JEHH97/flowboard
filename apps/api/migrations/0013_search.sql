create extension if not exists pg_trgm;
create index if not exists cards_title_trgm_idx on cards using gin (title gin_trgm_ops);
create index if not exists cards_description_trgm_idx on cards using gin ((coalesce(description, '')) gin_trgm_ops);
create index if not exists boards_name_trgm_idx on boards using gin (name gin_trgm_ops);

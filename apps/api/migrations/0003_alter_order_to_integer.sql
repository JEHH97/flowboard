-- Alter order column to integer for better performance
ALTER TABLE columns ALTER COLUMN order TYPE INTEGER USING order::INTEGER;
ALTER TABLE cards ALTER COLUMN order TYPE INTEGER USING order::INTEGER;

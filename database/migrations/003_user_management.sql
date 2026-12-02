ALTER TABLE siae_hra.users
  ADD COLUMN display_name text CHECK (char_length(display_name) BETWEEN 1 AND 120),
  ADD COLUMN deleted_at timestamptz,
  ADD CONSTRAINT users_deleted_inactive CHECK (deleted_at IS NULL OR NOT active);

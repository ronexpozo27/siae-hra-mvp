ALTER TABLE siae_hra.users
  ADD COLUMN IF NOT EXISTS access_start_date date NOT NULL DEFAULT ((now() AT TIME ZONE 'America/Lima')::date)
    CHECK (access_start_date >= DATE '1000-01-01'),
  ADD COLUMN IF NOT EXISTS access_end_date date CHECK (access_end_date >= access_start_date);

CREATE OR REPLACE FUNCTION siae_hra.effective_access(enabled boolean, starts date, ends date, today date)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT enabled AND starts <= today AND (ends IS NULL OR ends >= today)
$$;

ALTER TABLE siae_hra.audit_events DROP CONSTRAINT IF EXISTS audit_events_action_check;
ALTER TABLE siae_hra.audit_events ADD CONSTRAINT audit_events_action_check CHECK (action IN (
  'login', 'logout', 'recovery', 'session', 'navigate', 'access', 'list', 'search', 'read',
  'manual_query', 'automatic_query', 'provider_a', 'provider_b', 'create', 'update', 'delete', 'retry',
  'access_period', 'access_renewal'
));

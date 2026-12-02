CREATE TABLE siae_hra.audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id uuid,
  role text CHECK (role IN ('ADMIN_TI', 'MEDICO', 'ENFERMERIA')),
  module text NOT NULL CHECK (module IN ('auth', 'home', 'users', 'patients', 'hc', 'lab', 'img',
    'insurance', 'prescriptions', 'orders', 'pharmacy', 'audit')),
  action text NOT NULL CHECK (action IN ('login', 'logout', 'recovery', 'session', 'navigate',
    'access', 'list', 'search', 'read', 'manual_query', 'automatic_query', 'provider_a', 'provider_b',
    'create', 'update', 'delete', 'retry')),
  reference text CHECK (reference ~ '^[0-9a-f]{64}$'),
  outcome text NOT NULL CHECK (outcome IN ('success', 'denied', 'invalid', 'not_found', 'conflict',
    'integration_error', 'error', 'available', 'absent')),
  correlation_id uuid NOT NULL,
  CHECK ((actor_id IS NULL) = (role IS NULL))
);

CREATE INDEX audit_events_recent_idx ON siae_hra.audit_events (occurred_at DESC, id DESC);
CREATE INDEX audit_events_module_recent_idx ON siae_hra.audit_events (module, occurred_at DESC, id DESC);

CREATE FUNCTION siae_hra.reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La bitácora de auditoría es de solo anexado.' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER audit_events_append_only
BEFORE UPDATE OR DELETE OR TRUNCATE ON siae_hra.audit_events
FOR EACH STATEMENT EXECUTE FUNCTION siae_hra.reject_audit_mutation();

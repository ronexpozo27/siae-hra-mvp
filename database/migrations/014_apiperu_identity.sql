ALTER TABLE siae_hra.patients
  DROP CONSTRAINT IF EXISTS patients_identity_source_check,
  ADD CONSTRAINT patients_identity_source_check
    CHECK (identity_source IN ('manual', 'stub', 'A', 'B', 'endpoint', 'endpoint-stub', 'apiperu'));

ALTER TABLE siae_hra.audit_events ADD COLUMN IF NOT EXISTS identity_trace jsonb;

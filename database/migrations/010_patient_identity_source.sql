ALTER TABLE siae_hra.patients
  DROP CONSTRAINT patients_identity_source_check,
  ADD CONSTRAINT patients_identity_source_check
    CHECK (identity_source IN ('manual', 'stub', 'A', 'B', 'endpoint', 'endpoint-stub'));

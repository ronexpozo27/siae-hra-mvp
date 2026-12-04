ALTER TABLE siae_hra.patients ADD COLUMN IF NOT EXISTS insurance_at_registration jsonb
  CHECK (insurance_at_registration IS NULL OR jsonb_typeof(insurance_at_registration) = 'object');

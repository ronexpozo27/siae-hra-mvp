CREATE TABLE siae_hra.prescriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES siae_hra.patients(id) ON DELETE RESTRICT,
  registered_by uuid NOT NULL REFERENCES siae_hra.users(id) ON DELETE RESTRICT,
  prescriber text NOT NULL CHECK (char_length(btrim(prescriber)) BETWEEN 1 AND 160),
  medication text NOT NULL CHECK (char_length(btrim(medication)) BETWEEN 1 AND 1000),
  instructions text NOT NULL CHECK (char_length(btrim(instructions)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE INDEX prescriptions_patient_idx ON siae_hra.prescriptions (patient_id);
CREATE INDEX prescriptions_visible_idx ON siae_hra.prescriptions (created_at DESC, id DESC) WHERE deleted_at IS NULL;

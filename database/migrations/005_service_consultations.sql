CREATE TABLE siae_hra.consultations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service text NOT NULL CHECK (service IN ('hc', 'lab', 'img', 'insurance')),
  subject_key text CHECK (subject_key ~ '^[0-9a-f]{64}$'),
  patient_id uuid REFERENCES siae_hra.patients(id),
  actor_id uuid NOT NULL REFERENCES siae_hra.users(id),
  result_summary text NOT NULL CHECK (result_summary IN ('Disponible', 'No disponible', 'Error de integración')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX consultations_recent_idx ON siae_hra.consultations (service, created_at DESC, id DESC);

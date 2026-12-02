CREATE TABLE siae_hra.patients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dni text NOT NULL UNIQUE CHECK (dni ~ '^[0-9]{8}$'),
  names text NOT NULL CHECK (char_length(names) BETWEEN 1 AND 160),
  surnames text NOT NULL CHECK (char_length(surnames) BETWEEN 1 AND 160),
  birth_date date NOT NULL,
  sex text NOT NULL CHECK (sex IN ('M', 'F')),
  phone text,
  severity text NOT NULL CHECK (severity IN ('Leve', 'Medio', 'Grave')),
  condition text NOT NULL DEFAULT 'Internado' CHECK (condition IN ('Internado', 'En alta')),
  identity_source text NOT NULL DEFAULT 'manual' CHECK (identity_source IN ('manual', 'stub', 'A', 'B')),
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CHECK ((identity_source IN ('A', 'B')) = (verified_at IS NOT NULL))
);
CREATE INDEX patients_active_severity_condition_idx
  ON siae_hra.patients (severity, condition) WHERE deleted_at IS NULL;

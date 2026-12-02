CREATE TABLE siae_hra.pharmacy_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES siae_hra.patients(id),
  actor_id uuid NOT NULL REFERENCES siae_hra.users(id),
  section text NOT NULL CHECK (section IN ('Triaje', 'Tópico de medicina', 'Tópico de cirugía', 'Observación',
    'Sala de reanimación', 'Pediatría', 'Otra sección')),
  room text NOT NULL CHECK (char_length(btrim(room)) BETWEEN 1 AND 100),
  bed text NOT NULL CHECK (char_length(btrim(bed)) BETWEEN 1 AND 100),
  medication text NOT NULL CHECK (char_length(btrim(medication)) BETWEEN 1 AND 100),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 9999),
  reference text NOT NULL DEFAULT '' CHECK (char_length(reference) <= 160),
  priority text NOT NULL CHECK (priority IN ('Normal', 'Urgente')),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
  status text NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'atendida', 'cancelada')),
  idempotency_key uuid NOT NULL UNIQUE,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  subject_key text CHECK (subject_key ~ '^[0-9a-f]{64}$'),
  external_id uuid UNIQUE,
  pending_action text DEFAULT 'send' CHECK (pending_action IN ('send', 'update', 'delete')),
  pending_patch jsonb,
  sync_failed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CHECK ((pending_action IS NOT DISTINCT FROM 'update') = (pending_patch IS NOT NULL)),
  CHECK ((pending_action IS NOT DISTINCT FROM 'send') = (external_id IS NULL)),
  CHECK (external_id IS NULL OR subject_key IS NOT NULL),
  CHECK (NOT sync_failed OR pending_action IS NOT NULL)
);

CREATE INDEX pharmacy_requests_patient_idx ON siae_hra.pharmacy_requests (patient_id);
CREATE INDEX pharmacy_requests_visible_idx ON siae_hra.pharmacy_requests (created_at DESC, id DESC) WHERE deleted_at IS NULL;

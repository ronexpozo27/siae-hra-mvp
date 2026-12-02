CREATE TABLE siae_hra.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES siae_hra.patients(id),
  actor_id uuid NOT NULL REFERENCES siae_hra.users(id),
  destination text NOT NULL CHECK (destination IN ('lab', 'blood', 'img', 'pharmacy')),
  detail text NOT NULL CHECK (char_length(btrim(detail)) BETWEEN 1 AND 2000),
  priority text NOT NULL CHECK (priority IN ('Normal', 'Urgente')),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
  status text NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'atendida', 'cancelada')),
  idempotency_key uuid NOT NULL UNIQUE,
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  subject_key text CHECK (subject_key ~ '^[0-9a-f]{64}$'),
  external_id uuid UNIQUE,
  pending_action text DEFAULT 'send' CHECK (pending_action IN ('send', 'status', 'delete')),
  desired_status text CHECK (desired_status IN ('pendiente', 'atendida', 'cancelada')),
  sync_failed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CHECK ((pending_action IS NOT DISTINCT FROM 'status') = (desired_status IS NOT NULL)),
  CHECK ((pending_action IS NOT DISTINCT FROM 'send') = (external_id IS NULL)),
  CHECK (external_id IS NULL OR subject_key IS NOT NULL),
  CHECK (NOT sync_failed OR pending_action IS NOT NULL)
);

CREATE INDEX orders_patient_idx ON siae_hra.orders (patient_id);
CREATE INDEX orders_visible_idx ON siae_hra.orders (created_at DESC, id DESC) WHERE deleted_at IS NULL;

CREATE TABLE siae_hra.order_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES siae_hra.orders(id),
  actor_id uuid NOT NULL REFERENCES siae_hra.users(id),
  action text NOT NULL CHECK (action IN ('create', 'edit', 'delete', 'send', 'status', 'retry')),
  outcome text NOT NULL CHECK (outcome IN ('recorded', 'confirmed', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX order_events_order_idx ON siae_hra.order_events (order_id, id);

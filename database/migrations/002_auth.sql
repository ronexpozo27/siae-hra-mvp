CREATE TABLE siae_hra.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9_.-]{1,64}$'),
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('ADMIN_TI', 'MEDICO', 'ENFERMERIA')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE siae_hra.sessions (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid NOT NULL REFERENCES siae_hra.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  revoked_at timestamptz
);

CREATE INDEX sessions_user_id_idx ON siae_hra.sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON siae_hra.sessions (expires_at);

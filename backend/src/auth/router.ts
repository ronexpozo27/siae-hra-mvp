import { randomBytes } from 'node:crypto';
import express, { Router, type ErrorRequestHandler, type Request } from 'express';
import type { Pool } from 'pg';
import type { SessionUser } from '../access/modules';
import { withRedis } from '../infrastructure';
import { normalizeUsername, verifyPassword } from './passwords';
import { cookieName, type createSessions } from './session';

const scope = { httpOnly: true, sameSite: 'strict' as const, path: '/' };
const invalid = { error: 'Usuario o contraseña incorrectos.' };
const unauthenticated = { error: 'Sesión no válida.' };
const unavailable = { error: 'Autenticación no disponible.' };
const defaultTtl = 8 * 60 * 60;
const rateWindow = 15 * 60;
const rateScript = `
  local attempts = redis.call('INCR', KEYS[1])
  if attempts == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
  return attempts
`;

type PasswordUser = SessionUser & { password_hash: string };

function authOrigin(value: string | undefined): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.origin !== value) return;
    if (url.protocol === 'https:') return value;
    if (process.env.NODE_ENV !== 'production' && url.protocol === 'http:'
      && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return value;
  } catch {
    return;
  }
}

function localOrigin(request: Request): string | undefined {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '')) return;
  const host = request.get('host');
  if (host && /^(localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/i.test(host)) {
    return `http://${host.toLowerCase()}`;
  }
}

export function requestHasTrustedOrigin(request: Request): boolean {
  const origin = authOrigin(process.env.APP_ORIGIN) ??
    (!process.env.APP_ORIGIN && process.env.NODE_ENV !== 'production' ? localOrigin(request) : undefined);
  return Boolean(origin && request.get('origin') === origin);
}

function publicUser(user: SessionUser): SessionUser {
  return { id: user.id, username: user.username, role: user.role, ...(user.displayName ? { displayName: user.displayName } : {}) };
}

export function authRouter(database: Pool, sessions: ReturnType<typeof createSessions>): Router {
  const router = Router();
  const { digest, tokenHash } = sessions;
  const configuredOrigin = authOrigin(process.env.APP_ORIGIN);
  const localAllowed = !process.env.APP_ORIGIN && process.env.NODE_ENV !== 'production';
  const cookieOptions = { ...scope, secure: configuredOrigin?.startsWith('https:') ?? false };
  const ttl = Number(process.env.SESSION_TTL_SECONDS ?? defaultTtl);
  const validTtl = Number.isInteger(ttl) && ttl >= 1 && ttl <= defaultTtl;

  async function allowAttempt(request: Request, action: string, username: string | undefined): Promise<boolean> {
    const address = request.socket.remoteAddress ?? 'unknown';
    const addressKey = 'siae:auth:rate:' + digest(`${action}:address:${address}`);
    const accountKey = 'siae:auth:rate:' + digest(`${action}:account:${username ?? '-'}`);
    const [addressCount, accountCount] = await withRedis(client => Promise.all(
      [addressKey, accountKey].map(key => client.eval(rateScript, {
        keys: [key],
        arguments: [String(rateWindow)],
      })),
    ));
    return Number(addressCount) <= 120 && Number(accountCount) <= 8;
  }

  router.use((request, response, next) => {
    response.set('Cache-Control', 'no-store');
    const origin = configuredOrigin ?? (localAllowed ? localOrigin(request) : undefined);
    if (!sessions.configured || !origin || !validTtl) {
      response.status(503).json(unavailable);
      return;
    }
    if (request.method === 'POST' && request.get('origin') !== origin) {
      response.status(403).json({ error: 'Origen no permitido.' });
      return;
    }
    if (request.method === 'POST' && !request.is('application/json')) {
      response.status(400).json({ error: 'Se requiere un cuerpo JSON.' });
      return;
    }
    next();
  });
  router.use(express.json({ limit: '4kb' }));

  router.post('/login', async (request, response) => {
    const username = normalizeUsername(request.body?.username);
    const password: unknown = request.body?.password;
    if (!(await allowAttempt(request, 'login', username))) {
      response.set('Retry-After', String(rateWindow)).status(429).json({ error: 'Demasiados intentos. Intenta más tarde.' });
      return;
    }
    if (!username || typeof password !== 'string' || !password || Buffer.byteLength(password, 'utf8') > 256) {
      response.status(401).json(invalid);
      return;
    }

    const { rows: [user] } = await database.query<PasswordUser>(
      'SELECT id, username, role, display_name AS "displayName", password_hash FROM siae_hra.users WHERE username = $1 AND deleted_at IS NULL AND siae_hra.effective_access(active, access_start_date, access_end_date, $2::date)',
      [username, sessions.today()],
    );
    if (!(await verifyPassword(password, user?.password_hash)) || !user) {
      response.status(401).json(invalid);
      return;
    }

    const token = randomBytes(32).toString('base64url');
    const inserted = await database.query(`
      WITH eligible AS (
        SELECT id FROM siae_hra.users WHERE id = $2 AND deleted_at IS NULL AND password_hash = $5 AND role = $6
          AND siae_hra.effective_access(active, access_start_date, access_end_date, $7::date) FOR SHARE
      ), previous AS (
        UPDATE siae_hra.sessions SET revoked_at = now()
        WHERE token_hash = $4 AND revoked_at IS NULL AND EXISTS (SELECT 1 FROM eligible)
      )
      INSERT INTO siae_hra.sessions (token_hash, user_id, expires_at)
      SELECT $1, id, now() + $3::integer * interval '1 second' FROM eligible
    `, [digest('session:' + token), user.id, ttl, tokenHash(request), user.password_hash, user.role, sessions.today()]);
    if (!inserted.rowCount) {
      response.status(401).json(invalid);
      return;
    }

    response.locals.user = publicUser(user);
    response.cookie(cookieName, token, { ...cookieOptions, maxAge: ttl * 1000 });
    response.json({ user: publicUser(user) });
  });

  router.get('/me', async (request, response) => {
    const user = await sessions.read(request);
    if (user) {
      response.locals.user = user;
      response.json({ user: publicUser(user) });
      return;
    }
    response.status(401).json(unauthenticated);
  });

  router.post('/logout', async (request, response) => {
    const hash = tokenHash(request);
    if (!hash || !(await sessions.read(request))) {
      response.clearCookie(cookieName, cookieOptions);
      response.status(401).json(unauthenticated);
      return;
    }
    const { rows: [user] } = await database.query<SessionUser>(`
      UPDATE siae_hra.sessions s SET revoked_at = now() FROM siae_hra.users u
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND s.user_id = u.id
        AND siae_hra.effective_access(u.active, u.access_start_date, u.access_end_date, $2::date)
      RETURNING u.id, u.username, u.role
    `, [hash, sessions.today()]);
    response.clearCookie(cookieName, cookieOptions);
    if (!user) {
      response.status(401).json(unauthenticated);
      return;
    }
    response.locals.user = user;
    await withRedis(client => client.set('siae:auth:revoked:' + hash, '1', { EX: defaultTtl })).catch(() => undefined);
    response.sendStatus(204);
  });

  router.post('/recovery', async (request, response) => {
    const username = normalizeUsername(request.body?.username);
    if (!(await allowAttempt(request, 'recovery', username))) {
      response.set('Retry-After', String(rateWindow)).status(429).json({ error: 'Demasiados intentos. Intenta más tarde.' });
      return;
    }
    if (!username) {
      response.status(400).json({ error: 'Indica un usuario válido.' });
      return;
    }
    response.status(202).json({ message: 'Solicitud simulada. Contacta al administrador TI.' });
  });

  const handleError: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) {
      next(new Error('Autenticación no disponible.'));
      return;
    }
    const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined;
    if (status === 400 || status === 413 || status === 415) {
      response.status(400).json({ error: 'Solicitud inválida.' });
      return;
    }
    response.status(503).json(unavailable);
  };
  router.use(handleError);
  return router;
}

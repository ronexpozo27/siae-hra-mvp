import { createHmac, randomBytes } from 'node:crypto';
import express, { Router, type ErrorRequestHandler, type Request } from 'express';
import type { Pool } from 'pg';
import { withRedis } from '../infrastructure';
import { normalizeUsername, verifyPassword } from './passwords';

const cookieName = 'siae_session';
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

type User = { id: string; username: string; role: 'ADMIN_TI' | 'MEDICO' | 'ENFERMERIA' };
type PasswordUser = User & { password_hash: string };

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

function sessionToken(request: Request): string | undefined {
  const matches = request.get('cookie')?.split(';').map(value => value.trim())
    .filter(value => value.startsWith(cookieName + '='));
  const token = matches?.length === 1 ? matches[0].slice(cookieName.length + 1) : undefined;
  if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) return token;
}

function publicUser(user: User): User {
  return { id: user.id, username: user.username, role: user.role };
}

export function authRouter(database: Pool): Router {
  const router = Router();
  const secret = process.env.SESSION_SECRET ?? '';
  const secureSecret = /^[0-9a-f]{64}$/i.test(secret);
  const configuredOrigin = authOrigin(process.env.APP_ORIGIN);
  const localAllowed = !process.env.APP_ORIGIN && process.env.NODE_ENV !== 'production';
  const cookieOptions = { ...scope, secure: configuredOrigin?.startsWith('https:') ?? false };
  const ttl = Number(process.env.SESSION_TTL_SECONDS ?? defaultTtl);
  const validTtl = Number.isInteger(ttl) && ttl >= 1 && ttl <= defaultTtl;

  function digest(value: string): string {
    return createHmac('sha256', Buffer.from(secret, 'hex')).update(value).digest('hex');
  }

  function tokenHash(request: Request): string | undefined {
    const token = sessionToken(request);
    if (token) return digest('session:' + token);
  }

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
    if (!secureSecret || !origin || !validTtl) {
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
      'SELECT id, username, role, password_hash FROM siae_hra.users WHERE username = $1 AND active',
      [username],
    );
    if (!(await verifyPassword(password, user?.password_hash)) || !user) {
      response.status(401).json(invalid);
      return;
    }

    const token = randomBytes(32).toString('base64url');
    await database.query(`
      WITH previous AS (
        UPDATE siae_hra.sessions SET revoked_at = now()
        WHERE token_hash = $4 AND revoked_at IS NULL
      )
      INSERT INTO siae_hra.sessions (token_hash, user_id, expires_at)
      VALUES ($1, $2, now() + $3::integer * interval '1 second')
    `, [digest('session:' + token), user.id, ttl, tokenHash(request)]);

    response.cookie(cookieName, token, { ...cookieOptions, maxAge: ttl * 1000 });
    response.json({ user: publicUser(user) });
  });

  router.get('/me', async (request, response) => {
    const hash = tokenHash(request);
    if (hash) {
      const revoked = await withRedis(client => client.get('siae:auth:revoked:' + hash)).catch(() => null);
      if (!revoked) {
        const { rows: [user] } = await database.query<User>(`
          SELECT u.id, u.username, u.role
          FROM siae_hra.sessions s JOIN siae_hra.users u ON s.user_id = u.id
          WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.active
        `, [hash]);
        if (user) {
          response.json({ user: publicUser(user) });
          return;
        }
      }
    }
    response.status(401).json(unauthenticated);
  });

  router.post('/logout', async (request, response) => {
    const hash = tokenHash(request);
    if (!hash) {
      response.status(401).json(unauthenticated);
      return;
    }
    const { rowCount } = await database.query(`
      UPDATE siae_hra.sessions SET revoked_at = now()
      WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()
    `, [hash]);
    response.clearCookie(cookieName, cookieOptions);
    if (!rowCount) {
      response.status(401).json(unauthenticated);
      return;
    }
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

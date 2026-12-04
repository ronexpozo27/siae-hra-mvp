import express, { Router, type ErrorRequestHandler } from 'express';
import type { Pool } from 'pg';
import { roleLabels, type SessionUser } from '../access/modules';
import { hashPassword, normalizeUsername } from '../auth/passwords';
import { requestHasTrustedOrigin } from '../auth/router';
import { calendarDate } from '../auth/access-period';
import { auditAccessPeriod, auditReference } from '../audit/recorder';
import type { createSessions } from '../auth/session';

const columns = 'id, username, coalesce(display_name, username) AS "displayName", role, active, access_start_date::text AS "accessStartDate", access_end_date::text AS "accessEndDate"';
const roles = Object.keys(roleLabels);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const filters = ['q', 'role', 'active'];
const fields = ['displayName', 'role', 'password', 'active', 'accessStartDate', 'accessEndDate'];

class UserError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function bodyObject(input: unknown, allowed: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).length === 0 || Object.keys(input).some(key => !allowed.includes(key))) {
    throw new UserError(400, 'Datos de usuario inválidos.');
  }
  return input as Record<string, unknown>;
}

function parseFields(body: Record<string, unknown>) {
  const { displayName, role, active, password } = body;
  if ('displayName' in body && (typeof displayName !== 'string' || !displayName.trim()
    || displayName.trim().length > 120 || /[\p{Cc}]/u.test(displayName))) {
    throw new UserError(400, 'Nombre inválido.');
  }
  if ('role' in body && (typeof role !== 'string' || !roles.includes(role))) {
    throw new UserError(400, 'Rol inválido.');
  }
  if ('active' in body && typeof active !== 'boolean') throw new UserError(400, 'Estado inválido.');
  if ('password' in body && (typeof password !== 'string' || password.length < 12
    || Buffer.byteLength(password, 'utf8') > 256)) throw new UserError(400, 'Contraseña inválida.');
  const { accessStartDate, accessEndDate } = body;
  const hasPeriod = 'accessStartDate' in body || 'accessEndDate' in body;
  if (hasPeriod && (!calendarDate(accessStartDate) || (accessEndDate !== null
    && (!calendarDate(accessEndDate) || accessEndDate < accessStartDate)))) {
    throw new UserError(400, 'Indica un período de acceso válido.');
  }
  return {
    period: hasPeriod ? { start: accessStartDate as string, end: accessEndDate as string | null } : undefined,
    displayName: typeof displayName === 'string' ? displayName.trim() : undefined,
    role: role as SessionUser['role'] | undefined,
    active: active as boolean | undefined,
    password: password as string | undefined,
  };
}

type AccessRow = { active: boolean; accessStartDate: string; accessEndDate: string | null };
function withStatus<T extends AccessRow>(user: T, today: string) {
  const { accessStartDate, accessEndDate, active } = user;
  const daysLeft = accessEndDate === null ? Infinity : (Date.parse(accessEndDate) - Date.parse(today)) / 86_400_000;
  const accessStatus = !active ? 'Suspendido' : accessStartDate > today ? 'Pendiente de inicio'
    : daysLeft < 0 ? 'Vencido' : daysLeft <= 7 ? 'Por vencer' : 'Activo';
  return { ...user, accessStatus };
}

export function usersRouter(pool: Pool, sessions: ReturnType<typeof createSessions>): Router {
  const router = Router();
  router.use((request, response, next) => {
    if (['POST', 'PATCH', 'DELETE'].includes(request.method) && !requestHasTrustedOrigin(request)) {
      response.status(403).json({ error: 'Origen no permitido.' });
      return;
    }
    if (['POST', 'PATCH'].includes(request.method) && !request.is('application/json')) {
      response.status(400).json({ error: 'Se requiere un cuerpo JSON.' });
      return;
    }
    next();
  });
  router.use(express.json({ limit: '4kb' }));
  router.param('id', (_request, response, next, id: string) => {
    if (!uuid.test(id)) {
      response.status(400).json({ error: 'Identificador de usuario inválido.' });
      return;
    }
    next();
  });

  router.get('/', async (request, response) => {
    const { q = '', role, active } = request.query;
    if (Object.keys(request.query).some(key => !filters.includes(key)) || typeof q !== 'string' || q.length > 120
      || (role !== undefined && (typeof role !== 'string' || !roles.includes(role)))
      || (active !== undefined && active !== 'true' && active !== 'false')) {
      throw new UserError(400, 'Filtros inválidos.');
    }
    const { rows } = await pool.query(`
      SELECT ${columns} FROM siae_hra.users
      WHERE deleted_at IS NULL AND ($1::text IS NULL OR role = $1)
        AND ($2::boolean IS NULL OR active = $2)
        AND (strpos(lower(username), lower($3)) > 0 OR strpos(lower(coalesce(display_name, username)), lower($3)) > 0)
      ORDER BY username
    `, [role, active, q.trim()]);
    response.json({ users: rows.map(user => withStatus(user, sessions.today())) });
  });

  router.get('/:id', async (request, response) => {
    const { rows: [user] } = await pool.query(`
      SELECT ${columns} FROM siae_hra.users WHERE id = $1 AND deleted_at IS NULL
    `, [request.params.id]);
    if (!user) throw new UserError(404, 'Usuario no encontrado.');
    response.json({ user: withStatus(user, sessions.today()) });
  });

  router.post('/', async (request, response) => {
    const body = bodyObject(request.body, ['username', ...fields]);
    const username = normalizeUsername(body.username);
    const input = parseFields(body);
    if (!username || !input.displayName || !input.role || !input.password) throw new UserError(400, 'Completa los campos obligatorios.');
    const hash = await hashPassword(input.password);
    const { rows: [user] } = await pool.query(`
      INSERT INTO siae_hra.users (username, display_name, role, password_hash, active, access_start_date, access_end_date)
      SELECT $1, $2, $3, $4, $5, coalesce($7::date, $9::date), $8::date
      FROM siae_hra.users actor JOIN siae_hra.sessions s ON s.user_id = actor.id
      WHERE s.token_hash = $6 AND s.revoked_at IS NULL AND s.expires_at > now()
        AND actor.deleted_at IS NULL AND actor.role = 'ADMIN_TI'
        AND siae_hra.effective_access(actor.active, actor.access_start_date, actor.access_end_date, $9::date)
      FOR SHARE OF actor
      RETURNING ${columns}
    `, [username, input.displayName, input.role, hash, input.active ?? true, sessions.tokenHash(request),
      input.period?.start, input.period?.end, sessions.today()]);
    if (!user) throw new UserError(401, 'Sesión no válida.');
    auditReference(response, user.id);
    response.status(201).json({ user: withStatus(user, sessions.today()) });
  });

  const change: express.RequestHandler = async (request, response) => {
    const remove = request.method === 'DELETE';
    const id = request.params.id;
    const input = parseFields(remove ? { active: false } : bodyObject(request.body, fields));
    const hash = input.password === undefined ? undefined : await hashPassword(input.password);
    const actor = response.locals.user as SessionUser;
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      await client.query('LOCK TABLE siae_hra.users IN SHARE ROW EXCLUSIVE MODE');
      const today = sessions.today();
      const { rowCount: authorized } = await client.query(`
        SELECT 1 FROM siae_hra.users u JOIN siae_hra.sessions s ON u.id = s.user_id
        WHERE u.id = $1 AND u.deleted_at IS NULL AND u.role = 'ADMIN_TI'
          AND siae_hra.effective_access(u.active, u.access_start_date, u.access_end_date, $3::date)
          AND s.token_hash = $2 AND s.revoked_at IS NULL AND s.expires_at > now()
      `, [actor.id, sessions.tokenHash(request), today]);
      if (!authorized) throw new UserError(401, 'Sesión no válida.');
      const { rows: [current] } = await client.query<AccessRow & { role: string }>(
        `SELECT ${columns} FROM siae_hra.users WHERE id = $1 AND deleted_at IS NULL`, [id],
      );
      if (!current) throw new UserError(404, 'Usuario no encontrado.');
      const roleChanged = input.role !== undefined && input.role !== current.role;
      const deactivate = input.active === false && current.active;
      if (actor.id === id && (remove || roleChanged || input.active === false)) {
        throw new UserError(409, 'Protección de la cuenta administrativa actual.');
      }
      const periodChanged = input.period !== undefined
        && (input.period.start !== current.accessStartDate || input.period.end !== current.accessEndDate);
      const nextStart = input.period?.start ?? current.accessStartDate;
      const nextEnd = input.period ? input.period.end : current.accessEndDate;
      const remainsIndefiniteAdmin = !remove && !deactivate && !roleChanged && nextStart <= today && nextEnd === null;
      if (current.active && current.role === 'ADMIN_TI' && current.accessStartDate <= today
        && (current.accessEndDate === null || current.accessEndDate >= today)
        && !remainsIndefiniteAdmin && (remove || deactivate || roleChanged || periodChanged)) {
        const { rowCount } = await client.query(
          `SELECT 1 FROM siae_hra.users WHERE id <> $1 AND active AND role = 'ADMIN_TI'
            AND deleted_at IS NULL AND access_start_date <= $2::date AND access_end_date IS NULL LIMIT 1`, [id, today],
        );
        if (!rowCount) throw new UserError(409, 'Debe quedar un administrador activo con acceso indefinido.');
      }
      const { rows: [user] } = await client.query(`
        UPDATE siae_hra.users SET display_name = coalesce($2, display_name), role = coalesce($3, role),
          active = coalesce($4, active), password_hash = coalesce($5, password_hash),
          access_start_date = coalesce($7::date, access_start_date),
          access_end_date = CASE WHEN $7::date IS NULL THEN access_end_date ELSE $8::date END,
          deleted_at = CASE WHEN $6::boolean THEN now() ELSE deleted_at END, updated_at = now()
        WHERE id = $1 RETURNING ${columns}
      `, [id, input.displayName, input.role, input.active, hash, remove, input.period?.start, input.period?.end]);
      if (remove || deactivate || roleChanged || hash || periodChanged) {
        await client.query('UPDATE siae_hra.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [id]);
      }
      await client.query('COMMIT');
      if (periodChanged) auditAccessPeriod(response, current.accessEndDate !== null
        && (nextEnd === null || nextEnd > current.accessEndDate));
      if (remove) response.sendStatus(204);
      else response.json({ user: withStatus(user, sessions.today()) });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
  router.patch('/:id', change);
  router.delete('/:id', change);

  const handleError: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) { next(new Error('Gestión de usuarios no disponible.')); return; }
    if (error instanceof UserError) response.status(error.status).json({ error: error.message });
    else if (typeof error === 'object' && error && 'code' in error && error.code === '23505') {
      response.status(409).json({ error: 'El usuario ya existe.' });
    } else if (typeof error === 'object' && error && 'status' in error && [400, 413, 415].includes(Number(error.status))) {
      response.status(400).json({ error: 'Solicitud inválida.' });
    } else response.status(503).json({ error: 'Gestión de usuarios no disponible.' });
  };
  router.use(handleError);
  return router;
}

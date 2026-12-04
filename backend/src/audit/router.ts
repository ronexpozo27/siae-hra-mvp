import express, { Router, type ErrorRequestHandler } from 'express';
import type { Pool } from 'pg';
import { roleLabels } from '../access/modules';
import { requestHasTrustedOrigin } from '../auth/router';
import { object } from '../identity/provider';
import { actions, auditModules, outcomes, type AuditRow } from './types';

const fields = ['q', 'module', 'role', 'action', 'outcome', 'from', 'to', 'page', 'limit'];
const modules = Object.fromEntries(auditModules.map(module => [module.id, module.label]));

class InvalidFilter extends Error {}

function date(value: unknown) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) throw new InvalidFilter();
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new InvalidFilter();
  return value;
}

function number(value: unknown, defaultValue: number, max: number) {
  if (value === undefined) return defaultValue;
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) throw new InvalidFilter();
  return parsed;
}

function oneOf(value: unknown, allowed: object) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !Object.hasOwn(allowed, value)) throw new InvalidFilter();
  return value;
}

function matching(labels: Record<string, string>, query: string) {
  return Object.entries(labels).filter(([, label]) => label.toLowerCase().includes(query)).map(([key]) => key);
}

export function auditRouter(pool: Pool): Router {
  const router = Router();
  async function list(value: unknown) {
    const input = object(value);
    if (!input || Object.keys(input).some(field => !fields.includes(field))) throw new InvalidFilter();
    const query = input.q === undefined ? '' : input.q;
    if (typeof query !== 'string' || query.length > 160 || query.includes('\u0000')) throw new InvalidFilter();
    const q = query.trim().toLowerCase();
    const module = oneOf(input.module, modules);
    const role = oneOf(input.role, roleLabels);
    const action = oneOf(input.action, actions);
    const outcome = oneOf(input.outcome, outcomes);
    const from = date(input.from);
    const to = date(input.to);
    if (from && to && from > to) throw new InvalidFilter();
    const page = number(input.page, 1, 100000);
    const limit = number(input.limit, 20, 100);
    const { rows } = await pool.query<AuditRow>(`
      SELECT a.id, a.occurred_at AS timestamp, a.actor_id AS "actorId", u.username, a.role, a.module, a.action,
        a.reference, a.outcome, a.identity_trace AS "identityTrace", a.correlation_id AS "correlationId"
      FROM siae_hra.audit_events a LEFT JOIN siae_hra.users u ON u.id = a.actor_id AND u.username !~ '[0-9]{8}'
      WHERE ($1::text IS NULL OR a.module = $1) AND ($2::text IS NULL OR a.role = $2)
        AND ($3::text IS NULL OR a.action = $3) AND ($4::text IS NULL OR a.outcome = $4)
        AND ($5::date IS NULL OR a.occurred_at >= ($5::date::timestamp AT TIME ZONE 'UTC'))
        AND ($6::date IS NULL OR a.occurred_at < (($6::date + 1)::timestamp AT TIME ZONE 'UTC'))
        AND ($7 = '' OR strpos(lower(concat_ws(' ', u.username, a.role, a.actor_id, a.module, a.action,
          a.outcome, a.reference, a.correlation_id, to_char(a.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))), $7) > 0
          OR a.module = ANY($10::text[]) OR a.action = ANY($11::text[]) OR a.outcome = ANY($12::text[]))
      ORDER BY a.occurred_at DESC, a.id DESC LIMIT $8 OFFSET $9
    `, [module, role, action, outcome, from, to, q, limit + 1, (page - 1) * limit,
      matching(modules, q), matching(actions, q), matching(outcomes, q)]);
    return { events: rows.slice(0, limit), page, hasMore: rows.length > limit };
  }

  router.get('/', async (request, response) => { response.json(await list(request.query)); });
  router.post('/search', (request, response, next) => {
    if (!requestHasTrustedOrigin(request)) {
      response.status(403).json({ error: 'Origen no permitido.' });
      return;
    }
    if (!request.is('application/json') || Object.keys(request.query).length) return next(new InvalidFilter());
    next();
  }, express.json({ limit: '4kb' }), async (request, response) => {
    response.json(await list(request.body));
  });

  const errors: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) { next(new Error('Bitácora no disponible.')); return; }
    if (error instanceof InvalidFilter || [400, 413, 415].includes(Number(object(error)?.status))) {
      response.status(400).json({ error: 'Filtros de auditoría inválidos.' });
      return;
    }
    response.status(503).json({ error: 'Bitácora no disponible.' });
  };
  router.use(errors);
  return router;
}

import { createHash } from 'node:crypto';
import express, { Router, type ErrorRequestHandler } from 'express';
import type { Pool, PoolClient } from 'pg';
import type { SessionUser } from '../access/modules';
import { requestHasTrustedOrigin } from '../auth/router';
import { object, validDni } from '../identity/provider';
import { createSimulatorClient, recordId, SimulatorError, subjectKey } from '../services/client';
import { destinations, isDestination, isOrderStatus, type Destination, type Order, type OrderStatus } from './types';

type Action = NonNullable<Order['pendingAction']>;
type StoredOrder = {
  id: string; destination: Destination; status: OrderStatus; external_id: string | null;
  pending_action: Action | null; desired_status: OrderStatus | null; deleted_at: Date | null;
  idempotency_key: string; subject_key: string | null; request_hash: string; dni: string;
};

const visible = 'o.deleted_at IS NULL';
const source = `FROM siae_hra.orders o JOIN siae_hra.patients p ON p.id = o.patient_id
  JOIN siae_hra.users u ON u.id = o.actor_id`;
const columns = `o.id, p.dni, p.names || ' ' || p.surnames AS patient, o.destination, o.detail, o.priority,
  o.notes, o.status, o.external_id AS "externalId", u.username AS actor, o.created_at AS "createdAt",
  o.pending_action AS "pendingAction", o.sync_failed AS "syncFailed", true AS simulated`;
const patient = 'FROM siae_hra.patients WHERE dni = $1 AND deleted_at IS NULL';
const pageSize = 20;

class OrderError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function body(input: unknown, fields: string[], empty = false) {
  const value = object(input);
  if (!value || (!empty && !Object.keys(value).length) || Object.keys(value).some(key => !fields.includes(key))) {
    throw new OrderError(400, 'Datos de orden inválidos.');
  }
  return value;
}

function dni(value: unknown) {
  if (!validDni(value)) throw new OrderError(400, 'El DNI debe tener ocho dígitos.');
  return value;
}

function text(value: unknown, limit: number, label: string, empty = false) {
  if (typeof value !== 'string' || value.length > limit || value.includes('\u0000') || (!empty && !value.trim())) {
    throw new OrderError(400, 'Revisa el campo ' + label + '.');
  }
  return value.trim();
}

function priority(value: unknown) {
  if (value !== 'Normal' && value !== 'Urgente') throw new OrderError(400, 'Prioridad inválida.');
  return value;
}

function status(value: unknown) {
  if (!isOrderStatus(value)) throw new OrderError(400, 'Estado inválido.');
  return value;
}

function userId(locals: { user?: SessionUser }): string {
  return (locals.user as SessionUser).id;
}

export function ordersRouter(pool: Pool, client: ReturnType<typeof createSimulatorClient>): Router {
  const router = Router();
  router.use((request, _response, next) => {
    if (request.method !== 'GET' && !requestHasTrustedOrigin(request)) {
      return next(new OrderError(403, 'Origen no permitido.'));
    }
    if (Object.keys(request.query).length || (['POST', 'PATCH'].includes(request.method) && !request.is('application/json'))) {
      return next(new OrderError(400, 'Envía los datos en un cuerpo JSON.'));
    }
    next();
  });
  router.use(express.json({ limit: '24kb' }));
  router.param('id', (_request, _response, next, id: string) => {
    next(recordId.test(id) ? undefined : new OrderError(400, 'Identificador de orden inválido.'));
  });

  async function transaction<T>(operation: (connection: PoolClient) => Promise<T>): Promise<T> {
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      const result = await operation(connection);
      await connection.query('COMMIT');
      return result;
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }

  async function audit(connection: PoolClient, order: string, actor: string, action: string, outcome: string) {
    await connection.query(`
      INSERT INTO siae_hra.order_events (order_id, actor_id, action, outcome) VALUES ($1, $2, $3, $4)
    `, [order, actor, action, outcome]);
  }

  async function lock(connection: PoolClient, id: string) {
    const { rows: [order] } = await connection.query<StoredOrder>(`
      SELECT o.*, p.dni ${source} WHERE o.id = $1 FOR UPDATE OF o
    `, [id]);
    if (!order) throw new OrderError(404, 'Orden no encontrada.');
    return order;
  }

  async function read(id: string) {
    const { rows: [order] } = await pool.query<Order>(`
      SELECT ${columns} ${source} WHERE o.id = $1 AND ${visible}
    `, [id]);
    return order;
  }

  async function settle(id: string, actor: string, expected?: Action) {
    const failed = await transaction(async connection => {
      const order = await lock(connection, id);
      const action = order.pending_action;
      if (!action || order.deleted_at || (expected && action !== expected)) return false;
      const key = order.subject_key ?? subjectKey(order.dni);
      let external = order.external_id;
      let confirmed = order.status;
      try {
        if (!key) throw new SimulatorError();
        if (action === 'send') {
          const sent = await client.sendOrder(key, order.destination, order.idempotency_key);
          external = sent.id;
          confirmed = sent.status;
        } else {
          if (!external) throw new SimulatorError();
          confirmed = action === 'delete' ? 'cancelada' : status(order.desired_status);
          await client.changeOrder(external, key, order.destination, action === 'delete' ? 'DELETE' : 'PATCH', confirmed);
        }
      } catch (error) {
        if (!(error instanceof SimulatorError)) throw error;
        await connection.query(`UPDATE siae_hra.orders SET subject_key = $2, sync_failed = true,
          updated_at = now() WHERE id = $1`, [id, key]);
        await audit(connection, id, actor, action, 'failed');
        return true;
      }
      await connection.query(`
        UPDATE siae_hra.orders SET subject_key = $2, external_id = $3, status = $4,
          pending_action = NULL, desired_status = NULL, sync_failed = false,
          deleted_at = CASE WHEN $5 THEN now() ELSE NULL END, updated_at = now() WHERE id = $1
      `, [id, key, external, confirmed, action === 'delete']);
      await audit(connection, id, actor, action, 'confirmed');
      return false;
    });
    const order = await read(id);
    return { failed, order };
  }

  function result(response: express.Response, { failed, order }: Awaited<ReturnType<typeof settle>>, code = 200) {
    if (failed) {
      response.status(503).json({ order, error: 'El simulador no confirmó el cambio. Reintenta desde la orden registrada.' });
    } else if (!order) response.sendStatus(204);
    else response.status(code).json({ order });
  }

  async function list(input: Record<string, unknown>) {
    const q = text(input.q ?? '', 160, 'búsqueda', true);
    const destination = input.destination ?? null;
    const state = input.status ?? null;
    const page = input.page ?? 1;
    if ((destination !== null && !isDestination(destination)) || (state !== null && !isOrderStatus(state))
      || typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 10000) {
      throw new OrderError(400, 'Filtros inválidos.');
    }
    const destinationLabels = Object.entries(destinations).filter(([, label]) => label.toLowerCase().includes(q.toLowerCase())).map(([key]) => key);
    const { rows } = await pool.query<Order>(`
      SELECT ${columns} ${source} WHERE ${visible}
        AND ($2::text IS NULL OR o.destination = $2) AND ($3::text IS NULL OR o.status = $3)
        AND (strpos(lower(concat_ws(' ', 'ORD-' || o.id::text, p.dni, p.names, p.surnames,
          o.destination, o.status, o.detail, o.notes, u.username)), lower($1)) > 0 OR o.destination = ANY($6::text[]))
      ORDER BY o.created_at DESC, o.id DESC LIMIT $4 OFFSET $5
    `, [q, destination, state, pageSize + 1, (page - 1) * pageSize, destinationLabels]);
    return { orders: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
  }

  router.get('/', async (_request, response) => { response.json(await list({})); });
  router.post('/search', async (request, response) => {
    response.json(await list(body(request.body, ['q', 'destination', 'status', 'page'], true)));
  });
  router.post('/patient-lookup', async (request, response) => {
    const document = dni(body(request.body, ['dni']).dni);
    const { rows: [match] } = await pool.query(`SELECT dni, names || ' ' || surnames AS name ${patient}`, [document]);
    if (!match) throw new OrderError(404, 'Paciente no registrado.');
    response.json({ patient: match });
  });
  router.get('/:id', async (request, response) => {
    const order = await read(request.params.id);
    if (!order) throw new OrderError(404, 'Orden no encontrada.');
    response.json({ order });
  });

  router.post('/', async (request, response) => {
    const key = request.get('Idempotency-Key')?.toLowerCase();
    if (!key || !recordId.test(key)) throw new OrderError(400, 'Idempotency-Key inválida o ausente.');
    const entry = body(request.body, ['dni', 'destination', 'detail', 'priority', 'notes']);
    const document = dni(entry.dni);
    const destination = entry.destination;
    if (!isDestination(destination)) throw new OrderError(400, 'Destino inválido.');
    const detail = text(entry.detail, 2000, 'solicitud');
    const urgency = priority(entry.priority);
    const notes = text(entry.notes ?? '', 2000, 'observaciones', true);
    const actor = userId(response.locals);
    const registration = await transaction(async connection => {
      const { rows: [match] } = await connection.query<{ id: string }>(`SELECT id ${patient} FOR SHARE`, [document]);
      if (!match) throw new OrderError(404, 'Paciente no registrado.');
      const hash = createHash('sha256').update(JSON.stringify([match.id, actor, destination, detail, urgency, notes])).digest('hex');
      const { rows: [added] } = await connection.query<{ id: string }>(`
        INSERT INTO siae_hra.orders (patient_id, actor_id, destination, detail, priority, notes, idempotency_key, request_hash, subject_key)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id
      `, [match.id, actor, destination, detail, urgency, notes, key, hash, subjectKey(document)]);
      if (added) {
        await audit(connection, added.id, actor, 'create', 'recorded');
        return { id: added.id, code: 201 };
      }
      const { rows: [existing] } = await connection.query<StoredOrder>(`
        SELECT id, request_hash, deleted_at FROM siae_hra.orders WHERE idempotency_key = $1
      `, [key]);
      if (!existing || existing.request_hash !== hash || existing.deleted_at) {
        throw new OrderError(409, 'La clave ya corresponde a otra solicitud o a una orden eliminada.');
      }
      return { id: existing.id, code: 200 };
    });
    result(response, await settle(registration.id, actor, 'send'), registration.code);
  });

  router.patch('/:id', async (request, response) => {
    const entry = body(request.body, ['detail', 'priority', 'notes', 'status']);
    const detail = 'detail' in entry ? text(entry.detail, 2000, 'solicitud') : null;
    const urgency = 'priority' in entry ? priority(entry.priority) : null;
    const notes = 'notes' in entry ? text(entry.notes, 2000, 'observaciones', true) : null;
    const desired = 'status' in entry ? status(entry.status) : null;
    const actor = userId(response.locals);
    const id = request.params.id;
    await transaction(async connection => {
      const current = await lock(connection, id);
      if (current.deleted_at) throw new OrderError(404, 'Orden no encontrada.');
      if (current.pending_action) throw new OrderError(409, 'Reintenta el cambio pendiente antes de editar.');
      const change = desired !== null && desired !== current.status;
      await connection.query(`
        UPDATE siae_hra.orders SET detail = COALESCE($2, detail), priority = COALESCE($3, priority),
          notes = COALESCE($4, notes), desired_status = $5, pending_action = CASE WHEN $5::text IS NULL THEN NULL ELSE 'status' END,
          updated_at = now() WHERE id = $1
      `, [id, detail, urgency, notes, change ? desired : null]);
      await audit(connection, id, actor, 'edit', 'recorded');
    });
    result(response, await settle(id, actor, 'status'));
  });

  router.delete('/:id', async (request, response) => {
    const actor = userId(response.locals);
    const id = request.params.id;
    await transaction(async connection => {
      const current = await lock(connection, id);
      if (current.deleted_at || current.pending_action === 'delete') return;
      if (current.pending_action) throw new OrderError(409, 'Reintenta el cambio pendiente antes de eliminar.');
      await connection.query("UPDATE siae_hra.orders SET pending_action = 'delete', updated_at = now() WHERE id = $1", [id]);
      await audit(connection, id, actor, 'delete', 'recorded');
    });
    result(response, await settle(id, actor, 'delete'));
  });

  router.post('/:id/retry', async (request, response) => {
    body(request.body, [], true);
    const actor = userId(response.locals);
    const id = request.params.id;
    await transaction(async connection => {
      const current = await lock(connection, id);
      if (current.deleted_at || !current.pending_action) return;
      await audit(connection, id, actor, 'retry', 'recorded');
    });
    result(response, await settle(id, actor));
  });

  const errors: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) { next(new Error('Gestión de órdenes no disponible.')); return; }
    if (error instanceof OrderError) { response.status(error.status).json({ error: error.message }); return; }
    if ([400, 413, 415].includes(Number(object(error)?.status))) {
      response.status(400).json({ error: 'Solicitud inválida.' });
      return;
    }
    response.status(503).json({ error: 'No se pudo comprobar el resultado. Revisa el listado antes de reintentar.' });
  };
  router.use(errors);
  return router;
}

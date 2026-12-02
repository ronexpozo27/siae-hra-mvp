import { createHash } from 'node:crypto';
import express, { Router, type ErrorRequestHandler } from 'express';
import type { Pool, PoolClient } from 'pg';
import type { SessionUser } from '../access/modules';
import { requestHasTrustedOrigin } from '../auth/router';
import { auditOutcome, auditReference } from '../audit/recorder';
import { object, validDni } from '../identity/provider';
import { inTransaction } from '../infrastructure/transaction';
import { isOrderStatus, type OrderStatus } from '../orders/types';
import { createSimulatorClient, recordId, SimulatorError, subjectKey } from '../services/client';
import { pharmacyLabels, sections, type PharmacyChange, type PharmacyFields, type PharmacyRequest } from './types';

const table = 'siae_hra.pharmacy_requests';
const visible = 'r.deleted_at IS NULL';
const patient = 'FROM siae_hra.patients WHERE dni = $1 AND deleted_at IS NULL';
const source = `FROM ${table} r JOIN siae_hra.patients p ON p.id = r.patient_id JOIN siae_hra.users u ON u.id = r.actor_id`;
const columns = `r.id, p.dni, p.names || ' ' || p.surnames AS patient, r.section, r.room, r.bed, r.medication,
  r.quantity, r.reference, r.priority, r.notes, r.status, r.external_id AS "externalId", u.username AS actor,
  r.created_at AS "createdAt", r.pending_action AS "pendingAction", r.sync_failed AS "syncFailed", true AS simulated`;
const remoteFields = [...pharmacyLabels, 'quantity'];
const localFields = ['reference', 'priority', 'notes'];
const pageSize = 20;
type Action = NonNullable<PharmacyRequest['pendingAction']>;
type StoredRequest = PharmacyFields & {
  id: string; dni: string; status: OrderStatus; deleted_at: Date | null; pending_action: Action | null;
  pending_patch: PharmacyChange | null; external_id: string | null; subject_key: string | null; idempotency_key: string;
};

class PharmacyError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function body(input: unknown, allowed: string[], empty = false) {
  const data = object(input);
  if (!data || (!empty && !Object.keys(data).length) || Object.keys(data).some(key => !allowed.includes(key))) {
    throw new PharmacyError(400, 'Datos de solicitud inválidos.');
  }
  return data;
}

function document(value: unknown) {
  if (!validDni(value)) throw new PharmacyError(400, 'El DNI debe tener ocho dígitos.');
  return value;
}

function text(value: unknown, limit: number, label: string, allowEmpty = false) {
  if (typeof value !== 'string' || value.includes('\u0000') || value.length > limit || (!allowEmpty && !value.trim())) {
    throw new PharmacyError(400, 'Revisa el campo ' + label + '.');
  }
  return value.trim();
}

function validSection(value: unknown): value is typeof sections[number] {
  return typeof value === 'string' && (sections as readonly string[]).includes(value);
}

function administrativePriority(value: unknown) {
  if (value !== 'Normal' && value !== 'Urgente') throw new PharmacyError(400, 'Prioridad inválida.');
  return value;
}

function remoteInput(input: Record<string, unknown>, partial = false): PharmacyChange {
  const data: PharmacyChange = {};
  const labels = { section: 'sección', room: 'sala', bed: 'cama', medication: 'medicamento' };
  for (const field of pharmacyLabels) {
    if (partial && !(field in input)) continue;
    const value = text(input[field], 100, labels[field]);
    if (/[\p{Cc}]/u.test(value) || (field === 'section' && !validSection(value))) {
      throw new PharmacyError(400, 'Revisa el campo ' + labels[field] + '.');
    }
    data[field] = value;
  }
  if (!partial || 'quantity' in input) {
    const quantity = input.quantity;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > 9999) {
      throw new PharmacyError(400, 'La cantidad debe ser un entero entre 1 y 9999.');
    }
    data.quantity = quantity;
  }
  if ('status' in input) {
    if (!isOrderStatus(input.status)) throw new PharmacyError(400, 'Estado inválido.');
    data.status = input.status;
  }
  return data;
}

function protectedRouter() {
  const router = Router();
  router.use((request, _response, next) => {
    if (request.method !== 'GET' && !requestHasTrustedOrigin(request)) return next(new PharmacyError(403, 'Origen no permitido.'));
    if (Object.keys(request.query).length || (['POST', 'PATCH'].includes(request.method) && !request.is('application/json'))) {
      return next(new PharmacyError(400, 'Envía los datos en un cuerpo JSON.'));
    }
    next();
  });
  router.use(express.json({ limit: '24kb' }));
  router.param('id', (_request, _response, next, id: string) => {
    next(recordId.test(id) ? undefined : new PharmacyError(400, 'Identificador de solicitud inválido.'));
  });
  return router;
}

const errors: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  if (response.headersSent) { next(new Error('Gestión de farmacia no disponible.')); return; }
  if (error instanceof PharmacyError) { response.status(error.status).json({ error: error.message }); return; }
  if ([400, 413, 415].includes(Number(object(error)?.status)) && !(error instanceof SimulatorError)) {
    response.status(400).json({ error: 'Solicitud inválida.' });
    return;
  }
  response.status(503).json({ error: 'No se pudo comprobar el resultado. Revisa el listado antes de reintentar.' });
};

export function pharmacyRouters(pool: Pool, client: ReturnType<typeof createSimulatorClient>) {
  const management = protectedRouter();
  const service = protectedRouter();

  async function lock(connection: PoolClient, id: string) {
    const { rows: [row] } = await connection.query<StoredRequest>(`
      SELECT r.*, p.dni ${source} WHERE r.id = $1 FOR UPDATE OF r
    `, [id]);
    if (!row) throw new PharmacyError(404, 'Solicitud no encontrada.');
    return row;
  }

  async function read(id: string) {
    return (await pool.query<PharmacyRequest>(`SELECT ${columns} ${source} WHERE r.id = $1 AND ${visible}`, [id])).rows[0];
  }

  async function settle(id: string, expected?: Action) {
    const failed = await inTransaction(pool, async connection => {
      const row = await lock(connection, id);
      const action = row.pending_action;
      if (!action || row.deleted_at || (expected && action !== expected)) return false;
      const key = row.subject_key ?? subjectKey(row.dni);
      let external = row.external_id;
      const payload = { section: row.section, room: row.room, bed: row.bed, medication: row.medication, quantity: row.quantity };
      let fields = { ...payload, status: row.status };
      try {
        if (!key) throw new SimulatorError();
        if (action === 'send') {
          const sent = await client.sendPharmacy(key, payload, row.idempotency_key);
          external = sent.id;
          fields = sent;
        } else if (action === 'update' && external && row.pending_patch) {
          fields = await client.patchPharmacy(external, key, row.pending_patch);
        } else if (action === 'delete' && external) {
          await client.deletePharmacy(external, key);
          fields.status = 'cancelada';
        } else throw new SimulatorError();
        if (!validSection(fields.section) || fields.quantity > 9999) throw new SimulatorError();
      } catch (error) {
        if (!(error instanceof SimulatorError)) throw error;
        await connection.query(`UPDATE ${table} SET subject_key = $2, sync_failed = true, updated_at = now() WHERE id = $1`, [id, key]);
        return true;
      }
      await connection.query(`
        UPDATE ${table} SET subject_key = $2, external_id = $3, section = $4, room = $5, bed = $6,
          medication = $7, quantity = $8, status = $9, pending_action = NULL, pending_patch = NULL, sync_failed = false,
          deleted_at = CASE WHEN $10 THEN now() ELSE NULL END, updated_at = now() WHERE id = $1
      `, [id, key, external, fields.section, fields.room, fields.bed, fields.medication, fields.quantity, fields.status, action === 'delete']);
      return false;
    });
    return { failed, request: await read(id) };
  }

  function reply(response: express.Response, outcome: Awaited<ReturnType<typeof settle>>, code = 200) {
    if (outcome.failed) {
      response.status(503).json({ request: outcome.request, error: 'El simulador no confirmó el cambio. Reintenta desde la solicitud registrada.' });
    } else if (!outcome.request) response.sendStatus(204);
    else response.status(code).json({ request: outcome.request });
  }

  async function list(input: Record<string, unknown>) {
    const q = text(input.q ?? '', 160, 'búsqueda', true);
    const { section = null, status = null, page = 1 } = input;
    if ((section !== null && !validSection(section)) || (status !== null && !isOrderStatus(status))
      || typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 10000) {
      throw new PharmacyError(400, 'Filtros inválidos.');
    }
    const { rows } = await pool.query<PharmacyRequest>(`
      SELECT ${columns} ${source} WHERE ${visible}
        AND ($2::text IS NULL OR r.section = $2) AND ($3::text IS NULL OR r.status = $3)
        AND strpos(lower(concat_ws(' ', 'FAR-' || r.id::text, p.dni, p.names, p.surnames, r.section, r.room,
          r.bed, r.medication, r.reference, r.priority, r.notes, r.status)), lower($1)) > 0
      ORDER BY r.created_at DESC, r.id DESC LIMIT $4 OFFSET $5
    `, [q, section, status, pageSize + 1, (page - 1) * pageSize]);
    return { requests: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
  }

  management.get('/', async (_request, response) => { response.json(await list({})); });
  management.post('/search', async (request, response) => {
    response.json(await list(body(request.body, ['q', 'section', 'status', 'page'], true)));
  });
  management.post('/patient-lookup', async (request, response) => {
    const dni = document(body(request.body, ['dni']).dni);
    const { rows: [match] } = await pool.query(`SELECT dni, names || ' ' || surnames AS name ${patient}`, [dni]);
    if (!match) throw new PharmacyError(404, 'Paciente no registrado.');
    response.json({ patient: match });
  });
  management.get('/:id', async (request, response) => {
    const row = await read(request.params.id);
    if (!row) throw new PharmacyError(404, 'Solicitud no encontrada.');
    response.json({ request: row });
  });

  management.post('/', async (request, response) => {
    const key = request.get('Idempotency-Key')?.toLowerCase();
    if (!key || !recordId.test(key)) throw new PharmacyError(400, 'Idempotency-Key inválida o ausente.');
    const entry = body(request.body, ['dni', ...remoteFields, ...localFields]);
    const dni = document(entry.dni);
    const fields = remoteInput(entry) as PharmacyFields;
    const reference = text(entry.reference ?? '', 160, 'referencia', true);
    const priority = administrativePriority(entry.priority);
    const notes = text(entry.notes ?? '', 2000, 'observaciones', true);
    const actor = (response.locals.user as SessionUser).id;
    const registration = await inTransaction(pool, async connection => {
      const { rows: [match] } = await connection.query<{ id: string }>(`SELECT id ${patient} FOR SHARE`, [dni]);
      if (!match) throw new PharmacyError(404, 'Paciente no registrado.');
      const hash = createHash('sha256').update(JSON.stringify([match.id, actor, fields, reference, priority, notes])).digest('hex');
      const { rows: [created] } = await connection.query<{ id: string }>(`
        INSERT INTO ${table} (patient_id, actor_id, section, room, bed, medication, quantity, reference, priority, notes,
          idempotency_key, request_hash, subject_key)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id
      `, [match.id, actor, fields.section, fields.room, fields.bed, fields.medication, fields.quantity, reference, priority,
        notes, key, hash, subjectKey(dni)]);
      if (created) return { id: created.id, code: 201 };
      const { rows: [existing] } = await connection.query<{ id: string; request_hash: string; deleted_at: Date | null }>(`
        SELECT id, request_hash, deleted_at FROM ${table} WHERE idempotency_key = $1
      `, [key]);
      if (!existing || existing.request_hash !== hash || existing.deleted_at) {
        throw new PharmacyError(409, 'La clave ya corresponde a otra solicitud o a una solicitud eliminada.');
      }
      return { id: existing.id, code: 200 };
    });
    auditReference(response, registration.id);
    reply(response, await settle(registration.id, 'send'), registration.code);
  });

  management.patch('/:id', async (request, response) => {
    const input = body(request.body, [...remoteFields, ...localFields, 'status']);
    const fields = remoteInput(input, true);
    const reference = 'reference' in input ? text(input.reference, 160, 'referencia', true) : null;
    const priority = 'priority' in input ? administrativePriority(input.priority) : null;
    const notes = 'notes' in input ? text(input.notes, 2000, 'observaciones', true) : null;
    const id = request.params.id;
    await inTransaction(pool, async connection => {
      const row = await lock(connection, id);
      if (row.deleted_at) throw new PharmacyError(404, 'Solicitud no encontrada.');
      if (row.pending_action) throw new PharmacyError(409, 'Reintenta el cambio pendiente antes de editar.');
      const patch = Object.fromEntries(Object.entries(fields).filter(([key, value]) => row[key as keyof PharmacyChange] !== value));
      await connection.query(`
        UPDATE ${table} SET reference = COALESCE($2, reference), priority = COALESCE($3, priority), notes = COALESCE($4, notes),
          pending_patch = $5, pending_action = CASE WHEN $5::jsonb IS NULL THEN NULL ELSE 'update' END, updated_at = now() WHERE id = $1
      `, [id, reference, priority, notes, Object.keys(patch).length ? patch : null]);
    });
    reply(response, await settle(id, 'update'));
  });

  management.delete('/:id', async (request, response) => {
    const id = request.params.id;
    await inTransaction(pool, async connection => {
      const row = await lock(connection, id);
      if (row.deleted_at || row.pending_action === 'delete') return;
      if (row.pending_action) throw new PharmacyError(409, 'Reintenta el cambio pendiente antes de eliminar.');
      await connection.query(`UPDATE ${table} SET pending_action = 'delete', updated_at = now() WHERE id = $1`, [id]);
    });
    reply(response, await settle(id, 'delete'));
  });

  management.post('/:id/retry', async (request, response) => {
    body(request.body, [], true);
    reply(response, await settle(request.params.id));
  });

  service.post('/query', async (request, response) => {
    const dni = document(body(request.body, ['dni']).dni);
    const key = subjectKey(dni);
    if (!key) throw new SimulatorError();
    const records = await client.queryPharmacy(key);
    auditOutcome(response, records.length ? 'available' : 'absent');
    const { rows } = await pool.query<PharmacyRequest>(`
      SELECT ${columns} ${source} WHERE p.dni = $1 AND ${visible} ORDER BY r.created_at DESC, r.id DESC
    `, [dni]);
    const local = new Map(rows.map(row => [row.externalId, row.id]));
    response.json({
      simulated: true, records: records.map(row => ({ ...row, requestId: local.get(row.id) ?? null })),
      pending: rows.filter(row => row.pendingAction),
    });
  });

  management.use(errors);
  service.use(errors);
  return { management, service };
}

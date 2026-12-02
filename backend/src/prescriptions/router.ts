import express, { Router, type ErrorRequestHandler } from 'express';
import type { Pool } from 'pg';
import type { SessionUser } from '../access/modules';
import { requestHasTrustedOrigin } from '../auth/router';
import { auditReference } from '../audit/recorder';
import { object, validDni } from '../identity/provider';

const table = 'siae_hra.prescriptions';
const columns = `r.id, p.dni, p.names || ' ' || p.surnames AS patient, r.prescriber,
  r.medication, r.instructions, r.created_at AS "createdAt", u.username AS "registeredBy", true AS simulated`;
const joins = 'JOIN siae_hra.patients p ON p.id = r.patient_id JOIN siae_hra.users u ON u.id = r.registered_by';
const visible = 'r.deleted_at IS NULL';
const activePatient = 'FROM siae_hra.patients WHERE dni = $1 AND deleted_at IS NULL';
const fields = ['dni', 'prescriber', 'medication', 'instructions'];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const pageSize = 20;

class PrescriptionError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function body(input: unknown, allowed: string[], allowEmpty = false) {
  const value = object(input);
  if (!value || (!allowEmpty && !Object.keys(value).length) || Object.keys(value).some(key => !allowed.includes(key))) {
    throw new PrescriptionError(400, 'Datos de receta inválidos.');
  }
  return value;
}

function document(value: unknown) {
  if (!validDni(value)) throw new PrescriptionError(400, 'El DNI debe tener ocho dígitos.');
  return value;
}

function text(value: unknown, max: number, label: string, required = true) {
  if (typeof value !== 'string' || value.includes('\u0000') || value.length > max || (required && !value.trim())) {
    throw new PrescriptionError(400, label + ' inválido.');
  }
  return value.trim();
}

function date(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000-')) {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value) return value;
  }
  throw new PrescriptionError(400, 'Fecha de filtro inválida.');
}

function recipe(input: Record<string, unknown>, partial = false) {
  return {
    dni: partial && !('dni' in input) ? null : document(input.dni),
    prescriber: partial && !('prescriber' in input) ? null : text(input.prescriber, 160, 'Prescriptor'),
    medication: partial && !('medication' in input) ? null : text(input.medication, 1000, 'Medicamento'),
    instructions: partial && !('instructions' in input) ? null : text(input.instructions, 2000, 'Campo de indicaciones'),
  };
}

export function prescriptionsRouter(pool: Pool): Router {
  const router = Router();
  router.use((request, _response, next) => {
    if (['POST', 'PATCH', 'DELETE'].includes(request.method) && !requestHasTrustedOrigin(request)) {
      return next(new PrescriptionError(403, 'Origen no permitido.'));
    }
    if (Object.keys(request.query).length || (['POST', 'PATCH'].includes(request.method) && !request.is('application/json'))) {
      return next(new PrescriptionError(400, 'Envía los datos en un cuerpo JSON.'));
    }
    next();
  });
  router.use(express.json({ limit: '24kb' }));
  router.param('id', (_request, _response, next, id: string) => {
    next(uuid.test(id) ? undefined : new PrescriptionError(400, 'Identificador de receta inválido.'));
  });

  async function list(input: Record<string, unknown>) {
    const query = text(input.q === undefined ? '' : input.q, 160, 'Texto de búsqueda', false);
    const from = date(input.from);
    const to = date(input.to);
    const page = input.page === undefined ? 1 : input.page;
    if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 10000 || (from && to && from > to)) {
      throw new PrescriptionError(400, 'Filtros inválidos.');
    }
    const { rows } = await pool.query(`
      SELECT ${columns} FROM ${table} r ${joins}
      WHERE ${visible}
        AND strpos(lower(concat_ws(' ', r.id::text, p.dni, p.names, p.surnames,
          r.prescriber, r.medication, r.instructions, u.username)), lower($1)) > 0
        AND ($2::date IS NULL OR r.created_at >= ($2::date::timestamp AT TIME ZONE 'America/Lima'))
        AND ($3::date IS NULL OR r.created_at < (($3::date + 1)::timestamp AT TIME ZONE 'America/Lima'))
      ORDER BY r.created_at DESC, r.id DESC LIMIT $4 OFFSET $5
    `, [query, from, to, pageSize + 1, (page - 1) * pageSize]);
    return { prescriptions: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
  }

  router.get('/', async (_request, response) => { response.json(await list({})); });
  router.post('/search', async (request, response) => { response.json(await list(body(request.body, ['q', 'from', 'to', 'page'], true))); });

  router.post('/patient-lookup', async (request, response) => {
    const dni = document(body(request.body, ['dni']).dni);
    const { rows: [patient] } = await pool.query(`SELECT dni, names || ' ' || surnames AS name ${activePatient}`, [dni]);
    if (!patient) throw new PrescriptionError(404, 'Paciente no registrado.');
    response.json({ patient });
  });

  router.get('/:id', async (request, response) => {
    const { rows: [prescription] } = await pool.query(`
      SELECT ${columns} FROM ${table} r ${joins} WHERE r.id = $1 AND ${visible}
    `, [request.params.id]);
    if (!prescription) throw new PrescriptionError(404, 'Receta no encontrada.');
    response.json({ prescription });
  });

  router.post('/', async (request, response) => {
    const entry = recipe(body(request.body, fields));
    const user = response.locals.user as SessionUser;
    // El bloqueo del paciente impide el alta simultánea con su baja lógica.
    const { rows: [prescription] } = await pool.query(`
      WITH patient AS (SELECT id ${activePatient} FOR SHARE),
      inserted AS (
        INSERT INTO ${table} (patient_id, registered_by, prescriber, medication, instructions)
        SELECT id, $2, $3, $4, $5 FROM patient RETURNING *
      )
      SELECT ${columns} FROM inserted r ${joins}
    `, [entry.dni, user.id, entry.prescriber, entry.medication, entry.instructions]);
    if (!prescription) throw new PrescriptionError(404, 'Paciente no registrado.');
    auditReference(response, prescription.id);
    response.status(201).json({ prescription });
  });

  router.patch('/:id', async (request, response) => {
    const entry = recipe(body(request.body, fields), true);
    const { rows: [prescription] } = await pool.query(`
      WITH patient AS (SELECT id ${activePatient} FOR SHARE),
      updated AS (
        UPDATE ${table} r SET patient_id = COALESCE((SELECT id FROM patient), patient_id),
          prescriber = COALESCE($3, prescriber), medication = COALESCE($4, medication),
          instructions = COALESCE($5, instructions), updated_at = now()
        WHERE r.id = $2 AND ${visible} AND ($1::text IS NULL OR EXISTS (SELECT 1 FROM patient))
        RETURNING *
      )
      SELECT ${columns} FROM updated r ${joins}
    `, [entry.dni, request.params.id, entry.prescriber, entry.medication, entry.instructions]);
    if (!prescription) throw new PrescriptionError(404, 'Receta o paciente no encontrado.');
    response.json({ prescription });
  });

  router.delete('/:id', async (request, response) => {
    const result = await pool.query(`UPDATE ${table} r SET deleted_at = now(), updated_at = now()
      WHERE r.id = $1 AND ${visible}`, [request.params.id]);
    if (!result.rowCount) throw new PrescriptionError(404, 'Receta no encontrada.');
    response.sendStatus(204);
  });

  const errors: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) { next(new Error('Gestión de recetas no disponible.')); return; }
    if (error instanceof PrescriptionError) { response.status(error.status).json({ error: error.message }); return; }
    if ([400, 413, 415].includes(Number(object(error)?.status))) {
      response.status(400).json({ error: 'Solicitud inválida.' });
      return;
    }
    response.status(503).json({ error: 'Gestión de recetas no disponible.' });
  };
  router.use(errors);
  return router;
}

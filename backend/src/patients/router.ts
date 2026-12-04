import express, { Router, type ErrorRequestHandler, type Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import type { SessionUser } from '../access/modules';
import { requestHasTrustedOrigin } from '../auth/router';
import { validProvider } from '../identity/selection';
import type { createIdentityLookup } from '../identity/lookup';
import { normalize, object, validDni, type Identity, type IdentityNames } from '../identity/provider';
import { issueProof, proofSource } from './identity-proof';
import { patientProfile, type createPatientProfiles } from './profiles';
import type { createSimulatorClient } from '../services/client';
import { auditIdentityProvider, auditIdentityTrace, auditOutcome, auditQuery, auditReference, httpAuditOutcome } from '../audit/recorder';

const severities = ['Leve', 'Medio', 'Grave'];
const conditions = ['Internado', 'En alta'];
const fields = ['names', 'surnames', 'birthDate', 'sex', 'phone', 'severity'];
const table = 'siae_hra.patients';
const columns = 'id, dni, names, surnames, birth_date::text AS "birthDate", sex, phone, severity, condition, identity_source AS "identitySource", insurance_at_registration AS "insuranceAtRegistration", verified_at AS "verifiedAt"';
const visibleId = 'WHERE id = $1 AND deleted_at IS NULL';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const pageSize = 20;
type Patient = Identity & { id: string; phone: string | null; severity: string; condition: string; identitySource: string; verifiedAt: Date | null };

class PatientError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function body(input: unknown, allowed: string[]) {
  const record = object(input);
  if (!record || !Object.keys(record).length || Object.keys(record).some(key => !allowed.includes(key))) {
    throw new PatientError(400, 'Datos de paciente inválidos.');
  }
  return record;
}

function dniValue(value: unknown): string {
  if (!validDni(value)) throw new PatientError(400, 'El DNI debe tener ocho dígitos.');
  return value;
}

function parsePatient(input: Record<string, unknown>, dni: string) {
  const normalized = normalize(dni, dni, input.names, input.surnames, input.birthDate, input.sex);
  if (normalized.kind !== 'found') throw new PatientError(400, 'Completa nombres, apellidos, nacimiento y sexo.');
  if (typeof input.severity !== 'string' || !severities.includes(input.severity)) throw new PatientError(400, 'Gravedad inválida.');
  const phone = input.phone === null || input.phone === undefined || input.phone === '' ? null : input.phone;
  if (phone !== null && (typeof phone !== 'string' || !/^[+0-9(). -]{6,24}$/.test(phone) || phone.replace(/\D/g, '').length < 6)) {
    throw new PatientError(400, 'Teléfono inválido.');
  }
  return { identity: normalized.identity, phone, severity: input.severity };
}

async function assertNoDependencies(client: PoolClient, id: string): Promise<void> {
  const activePrescriptions = await client.query(
    'SELECT 1 FROM siae_hra.prescriptions WHERE patient_id = $1 AND deleted_at IS NULL LIMIT 1', [id],
  );
  if (activePrescriptions.rowCount) throw new PatientError(409, 'El paciente tiene registros vinculados.');
  const activeOrders = await client.query(
    'SELECT 1 FROM siae_hra.orders WHERE patient_id = $1 AND deleted_at IS NULL LIMIT 1', [id],
  );
  if (activeOrders.rowCount) throw new PatientError(409, 'El paciente tiene registros vinculados.');
  const activeRequests = await client.query(
    'SELECT 1 FROM siae_hra.pharmacy_requests WHERE patient_id = $1 AND deleted_at IS NULL LIMIT 1', [id],
  );
  if (activeRequests.rowCount) throw new PatientError(409, 'El paciente tiene registros vinculados.');
}

export function patientsRouter(pool: Pool, lookup: ReturnType<typeof createIdentityLookup>, profiles: ReturnType<typeof createPatientProfiles>, simulator: ReturnType<typeof createSimulatorClient>): Router {
  const router = Router();
  async function profiled(response: Response, dni: string) {
    const result = await profiles(dni);
    for (const service of ['hc', 'insurance'] as const) {
      const status = result[service].status;
      auditQuery(response, service, 'automatic_query', status === 'error' ? 'integration_error' : status, dni);
    }
    return result;
  }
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
      response.status(400).json({ error: 'Identificador de paciente inválido.' });
      return;
    }
    next();
  });

  async function list(input: Record<string, unknown>, response: Response) {
    const { q = '', severity, condition, page = 1 } = input;
    if (typeof q !== 'string' || q.length > 160 || typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 10000
      || (severity !== undefined && (typeof severity !== 'string' || !severities.includes(severity)))
      || (condition !== undefined && (typeof condition !== 'string' || !conditions.includes(condition)))) {
      throw new PatientError(400, 'Filtros inválidos.');
    }
    const { rows } = await pool.query<Patient>(`
      SELECT ${columns} FROM ${table}
      WHERE deleted_at IS NULL AND ($1::text IS NULL OR severity = $1)
        AND ($2::text IS NULL OR condition = $2)
        AND (strpos(dni, $3) > 0 OR strpos(lower(names || ' ' || surnames), lower($3)) > 0)
      ORDER BY surnames, names, id LIMIT $4 OFFSET $5
    `, [severity, condition, q.trim(), pageSize + 1, (page - 1) * pageSize]);
    const patients = await Promise.all(rows.slice(0, pageSize).map(async row => ({ ...row, profiles: await profiled(response, row.dni) })));
    return { patients, hasMore: rows.length > pageSize };
  }

  router.get('/', async (request, response) => {
    if (Object.keys(request.query).length) throw new PatientError(400, 'Envía los filtros en el cuerpo de la búsqueda.');
    response.json(await list({}, response));
  });

  router.post('/search', async (request, response) => {
    response.json(await list(body(request.body, ['q', 'severity', 'condition', 'page']), response));
  });

  router.post('/preview', async (request, response) => {
    const { dni: input, scope = 'all', provider: selected = 'endpoint' } = body(request.body, ['dni', 'scope', 'provider']);
    if (!validProvider(selected)) throw new PatientError(400, 'Proveedor de identidad inválido.');
    const dni = dniValue(input);
    if (scope === 'insurance' || scope === 'hc') {
      const profile = await patientProfile(simulator, scope, dni);
      auditQuery(response, scope, 'automatic_query', profile.status === 'error' ? 'integration_error' : profile.status, dni);
      response.json({ profile });
      return;
    }
    if (scope === 'profiles') {
      response.json({ profiles: await profiled(response, dni) });
      return;
    }
    if (scope !== 'identity' && scope !== 'all') throw new PatientError(400, 'Alcance de consulta inválido.');
    const result = await lookup(dni, (provider, outcome) => auditIdentityProvider(response, dni, provider, outcome), {
      provider: selected, observe: trace => auditIdentityTrace(response, dni, trace),
    });
    auditOutcome(response, httpAuditOutcome(result.status, true));
    const payload = object(result.body);
    const identity = payload?.identity as IdentityNames | undefined;
    const provider = payload?.provider;
    const simulated = payload?.simulated === true;
    const actor = response.locals.user as SessionUser;
    const source = provider === 'endpoint' ? (simulated ? 'endpoint-stub' : 'endpoint') : simulated ? 'stub' : provider;
    const proof = result.status === 200 && identity && (source === 'stub' || source === 'A' || source === 'B'
      || source === 'endpoint' || source === 'endpoint-stub' || source === 'apiperu')
      ? issueProof(actor.id, identity, source) : undefined;
    const metadata = { selected, provider, fallback: payload?.fallback === true, cached: payload?.cached === true };
    response.json({
      identity: proof ? { ...metadata, identity, simulated, proof, source }
        : { ...metadata, status: result.status, error: payload?.error ?? 'Identidad no disponible.' },
      ...(scope === 'all' ? { profiles: await profiled(response, dni) } : {}),
    });
  });

  router.get('/:id', async (request, response) => {
    const { rows: [patient] } = await pool.query<Patient>(`SELECT ${columns} FROM ${table} ${visibleId}`, [request.params.id]);
    if (!patient) throw new PatientError(404, 'Paciente no encontrado.');
    response.json({ patient: { ...patient, profiles: await profiled(response, patient.dni) } });
  });

  router.post('/', async (request, response) => {
    const input = body(request.body, ['dni', 'identityProof', ...fields]);
    const dni = dniValue(input.dni);
    const { identity, phone, severity } = parsePatient(input, dni);
    const actor = response.locals.user as SessionUser;
    const source = proofSource(input.identityProof, actor.id, identity) ?? 'manual';
    const insurance = await patientProfile(simulator, 'insurance', dni);
    auditQuery(response, 'insurance', 'automatic_query', insurance.status === 'error' ? 'integration_error' : insurance.status, dni);
    const insuranceAtRegistration = { ...insurance, consultedAt: new Date().toISOString() };
    const { rows: [patient] } = await pool.query<Patient>(`
      INSERT INTO ${table} (dni, names, surnames, birth_date, sex, phone, severity, identity_source, verified_at, insurance_at_registration)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $8 IN ('A','B') THEN now() ELSE NULL END, $9)
      RETURNING ${columns}
    `, [dni, identity.names, identity.surnames, identity.birthDate, identity.sex, phone, severity, source, insuranceAtRegistration]);
    auditReference(response, patient.id);
    response.status(201).json({ patient });
  });

  router.patch('/:id', async (request, response) => {
    const input = body(request.body, [...fields, 'condition']);
    if ('condition' in input && (typeof input.condition !== 'string' || !conditions.includes(input.condition))) {
      throw new PatientError(400, 'Condición inválida.');
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [current] } = await client.query<Patient>(`SELECT ${columns} FROM ${table} ${visibleId} FOR UPDATE`, [request.params.id]);
      if (!current) throw new PatientError(404, 'Paciente no encontrado.');
      const { identity, phone, severity } = parsePatient({ ...current, ...input }, current.dni);
      const namesChanged = identity.names !== current.names || identity.surnames !== current.surnames;
      const legacy = ['A', 'B', 'stub'].includes(current.identitySource);
      const changed = namesChanged || (legacy && (identity.birthDate !== current.birthDate || identity.sex !== current.sex));
      const { rows: [patient] } = await client.query<Patient>(`
        UPDATE ${table} SET names = $2, surnames = $3, birth_date = $4, sex = $5, phone = $6,
          severity = $7, condition = $8, identity_source = CASE WHEN $9 THEN 'manual' ELSE identity_source END,
          verified_at = CASE WHEN $9 THEN NULL ELSE verified_at END, updated_at = now()
        ${visibleId} RETURNING ${columns}
      `, [current.id, identity.names, identity.surnames, identity.birthDate, identity.sex, phone, severity, input.condition ?? current.condition, changed]);
      await client.query('COMMIT');
      response.json({ patient });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  router.delete('/:id', async (request, response) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query(`SELECT id FROM ${table} ${visibleId} FOR UPDATE`, [request.params.id]);
      if (!current.rowCount) throw new PatientError(404, 'Paciente no encontrado.');
      await assertNoDependencies(client, request.params.id);
      await client.query(`UPDATE ${table} SET deleted_at = now(), updated_at = now() ${visibleId}`, [request.params.id]);
      await client.query('COMMIT');
      response.sendStatus(204);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  });

  const handleError: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) { next(new Error('Gestión de pacientes no disponible.')); return; }
    if (error instanceof PatientError) { response.status(error.status).json({ error: error.message }); return; }
    const failure = object(error);
    if (failure?.code === '23505') response.status(409).json({ error: 'El DNI ya está registrado.' });
    else if (failure?.code === '23503') response.status(409).json({ error: 'El paciente tiene registros vinculados.' });
    else if ([400, 413, 415].includes(Number(failure?.status))) response.status(400).json({ error: 'Solicitud inválida.' });
    else response.status(503).json({ error: 'Gestión de pacientes no disponible.' });
  };
  router.use(handleError);
  return router;
}

import express, { Router, type ErrorRequestHandler } from 'express';
import type { Pool } from 'pg';
import type { SessionUser } from '../access/modules';
import { requestHasTrustedOrigin } from '../auth/router';
import { auditOutcome, auditReference } from '../audit/recorder';
import { object, validDni } from '../identity/provider';
import { createSimulatorClient, recordId, SimulatorError, subjectKey } from './client';
import type { Consultation, ImageResult, Outcome, Profile, Service, SimulatedRecord } from './types';
import { insuranceWrite, isImageModality, parseProfile, readImageModalities } from './validation';

const outcomes: Outcome[] = ['Disponible', 'No disponible', 'Error de integración'];
const consultationColumns = `c.id, c.created_at AS "createdAt", p.dni,
  p.names || ' ' || p.surnames AS patient, u.username AS actor, c.result_summary AS outcome`;
const consultationJoins = `JOIN siae_hra.users u ON u.id = c.actor_id
  LEFT JOIN siae_hra.patients p ON p.id = c.patient_id AND p.deleted_at IS NULL`;
const history = 'FROM siae_hra.consultations c ' + consultationJoins;

function input(value: unknown, fields: string[]): Record<string, unknown> {
  const json = object(value);
  if (!json || Object.keys(json).some(key => !fields.includes(key))) throw new SimulatorError(400);
  return json;
}

function dni(value: unknown): string {
  if (!validDni(value)) throw new SimulatorError(400);
  return value;
}

export function serviceRouter(pool: Pool, service: Service, client: ReturnType<typeof createSimulatorClient>): Router {
  const router = Router();
  router.use((request, response, next) => {
    if (request.method !== 'GET' && !requestHasTrustedOrigin(request)) {
      response.status(403).json({ error: 'Origen no permitido.' });
      return;
    }
    const queryKeys = Object.keys(request.query);
    if (queryKeys.length && (request.method !== 'GET' || request.path !== '/consultations'
      || queryKeys.some(key => key !== 'limit'))) {
      next(new SimulatorError(400));
      return;
    }
    if (['POST', 'PATCH'].includes(request.method) && !request.is('application/json')) {
      next(new SimulatorError(400));
      return;
    }
    next();
  });
  router.use(express.json({ limit: '16kb' }));
  router.param('id', (_request, _response, next, id: string) => {
    next(recordId.test(id) ? undefined : new SimulatorError(400));
  });

  router.post('/query', async (request, response) => {
    const json = input(request.body, service === 'img' ? ['dni', 'modalities'] : ['dni']);
    const document = dni(json.dni);
    const modalities = service === 'img' ? readImageModalities(json.modalities) : undefined;
    if (service === 'img' && !modalities) {
      response.status(400).json({ error: 'Selecciona al menos una modalidad válida, sin repetir.' });
      return;
    }
    const actor = response.locals.user as SessionUser;
    const { rows: [patient] } = await pool.query<{ id: string; name: string }>(`
      SELECT id, names || ' ' || surnames AS name FROM siae_hra.patients
      WHERE dni = $1 AND deleted_at IS NULL
    `, [document]);
    let result: Profile | { simulated: true; results: ImageResult[]; available: boolean } | undefined;
    try {
      if (modalities) {
        const results = await client.queryImages(document, modalities);
        result = { simulated: true, results, available: results.some(item => item.available) };
      } else result = await client.query(service, document);
    } catch (error) {
      if (!(error instanceof SimulatorError)) throw error;
    }
    const outcome: Outcome = result ? (result.available ? 'Disponible' : 'No disponible') : 'Error de integración';
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      await connection.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['siae_hra.consultations:' + service]);
      await connection.query(`
        INSERT INTO siae_hra.consultations (service, subject_key, patient_id, actor_id, result_summary)
        VALUES ($1, $2, $3, $4, $5)
      `, [service, subjectKey(document), patient?.id, actor.id, outcome]);
      await connection.query(`
        DELETE FROM siae_hra.consultations WHERE id IN (
          SELECT id FROM siae_hra.consultations WHERE service = $1 ORDER BY created_at DESC, id DESC OFFSET 10
        )
      `, [service]);
      await connection.query('COMMIT');
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
    if (!result) throw new SimulatorError();
    auditOutcome(response, result.available ? 'available' : 'absent');
    if ('results' in result) response.json({ simulated: true, results: result.results });
    else response.json({ ...result, patient: patient?.name ?? null });
  });

  router.get('/consultations', async (request, response) => {
    const limit = request.query.limit ?? '10';
    if (typeof limit !== 'string' || !/^(?:[1-9]|10)$/.test(limit)) throw new SimulatorError(400);
    const { rows } = await pool.query(`
      SELECT ${consultationColumns} ${history}
      WHERE c.service = $1 ORDER BY c.created_at DESC, c.id DESC LIMIT $2
    `, [service, Number(limit)]);
    response.json({ consultations: rows });
  });

  async function consultation(id: string) {
    const { rows: [result] } = await pool.query<Consultation>(`
      SELECT ${consultationColumns} ${history} WHERE c.service = $1 AND c.id = $2
    `, [service, id]);
    if (!result) throw new SimulatorError(404);
    return result;
  }

  router.get('/consultations/:id', async (request, response) => {
    response.json({ consultation: await consultation(request.params.id) });
  });

  router.patch('/consultations/:id', async (request, response) => {
    const outcome = input(request.body, ['outcome']).outcome;
    if (!outcomes.includes(outcome as Outcome)) throw new SimulatorError(400);
    const { rows: [updated] } = await pool.query(`
      WITH changed AS (
        UPDATE siae_hra.consultations SET result_summary = $3 WHERE service = $1 AND id = $2 RETURNING *
      )
      SELECT ${consultationColumns} FROM changed c ${consultationJoins}
    `, [service, request.params.id, outcome]);
    if (!updated) throw new SimulatorError(404);
    response.json({ consultation: updated });
  });

  router.delete('/consultations/:id', async (request, response) => {
    const result = await pool.query('DELETE FROM siae_hra.consultations WHERE service = $1 AND id = $2', [service, request.params.id]);
    if (!result.rowCount) throw new SimulatorError(404);
    response.sendStatus(204);
  });

  async function registeredDocuments() {
    const { rows } = await pool.query<{ dni: string }>('SELECT dni FROM siae_hra.patients WHERE deleted_at IS NULL');
    return new Map(rows.map(row => [subjectKey(row.dni), row.dni]));
  }

  function present({ subjectKey: key, ...record }: Awaited<ReturnType<typeof client.manage>>,
    documents: Awaited<ReturnType<typeof registeredDocuments>>): SimulatedRecord {
    return { ...record, dni: documents.get(key) ?? null };
  }

  if (service === 'img') router.get('/assets/:name', async (request, response) => {
    const bytes = await client.image(request.params.name);
    response.set('Cache-Control', 'private, no-store').type('png').send(bytes);
  });

  if (service === 'insurance') router.get('/catalog', async (_request, response) => {
    response.json({ plans: await client.insuranceCatalog() });
  });

  router.get('/records', async (_request, response) => {
    const records = await client.list(service);
    const documents = records.length ? await registeredDocuments() : new Map();
    response.json({ simulated: true, records: records.map(record => present(record, documents)) });
  });
  router.post('/records', async (request, response) => {
    const json = input(request.body, ['dni', 'available', 'data', ...(service === 'img' ? ['modality'] : [])]);
    const document = dni(json.dni);
    const data = json.data ?? null;
    const profile = service === 'insurance' ? insuranceWrite(json.available, data) : parseProfile(service, json.available, data, true);
    if (!profile) throw new SimulatorError(400);
    const documents = await registeredDocuments();
    const modality = json.modality;
    if (modality !== undefined && !isImageModality(modality)) throw new SimulatorError(400);
    const created = await client.create(service, document, profile, modality);
    auditReference(response, created.id);
    response.status(201).json(present(created, documents));
  });
  router.get('/records/:id', async (request, response) => {
    const record = await client.manage(service, request.params.id, 'GET');
    response.json(present(record, await registeredDocuments()));
  });
  router.patch('/records/:id', async (request, response) => {
    const json = input(request.body, ['available', 'data']);
    const data = json.data ?? null;
    const profile = service === 'insurance' ? insuranceWrite(json.available, data) : parseProfile(service, json.available, data, true);
    if (!profile) throw new SimulatorError(400);
    const documents = await registeredDocuments();
    response.json(present(await client.manage(service, request.params.id, 'PATCH', profile), documents));
  });
  router.delete('/records/:id', async (request, response) => {
    const documents = await registeredDocuments();
    response.json(present(await client.manage(service, request.params.id, 'DELETE'), documents));
  });

  const errors: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) { next(new Error('Consulta externa no disponible.')); return; }
    const incoming = object(error)?.status;
    const status = error instanceof SimulatorError ? error.status
      : [400, 413, 415].includes(Number(incoming)) ? 400 : 503;
    const messages: Record<number, string> = {
      400: 'Revisa los datos de la solicitud.',
      404: 'Registro no encontrado.',
      409: 'Ya existe un perfil para el DNI y servicio.',
      503: 'No se pudo completar la operación por un error de integración. Puedes reintentar.',
    };
    response.status(status).json({ error: messages[status] });
  };
  router.use(errors);
  return router;
}

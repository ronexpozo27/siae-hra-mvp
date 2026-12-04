import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../dist/backend/server.js';
import { configuredIdentityLookup, createEndpointLookup } from '../dist/backend/identity/lookup.js';
import { createProviderLookup } from '../dist/backend/identity/selection.js';
import { createPatientProfiles } from '../dist/backend/patients/profiles.js';
import { createDatabasePool } from '../dist/backend/infrastructure.js';
import { hashPassword } from '../dist/backend/auth/passwords.js';

test('T008: contrato HTTP de seguro e HC y separación entre ausencia y error', async () => {
  process.env.MOCK_BASE_URL = 'http://127.0.0.1:3001';
  process.env.MOCK_INTERNAL_TOKEN = 'token-ficticio';
  const secret = 'a'.repeat(32);
  process.env.MOCK_HMAC_SECRET = secret;
  const calls = [];
  const query = createPatientProfiles(async (url, options) => {
    calls.push(url.pathname);
    assert.equal(options.headers.Authorization, 'Bearer token-ficticio');
    assert.equal(options.redirect, 'manual');
    assert.deepEqual(JSON.parse(options.body), { subjectKey: createHmac('sha256', secret).update('00000001').digest('hex') });
    return url.pathname.includes('/insurance/')
      ? Response.json({ simulated: true, available: false, data: null, version: 1 })
      : new Response('', { status: 503 });
  });
  assert.deepEqual(await query('00000001'), { insurance: { status: 'absent' }, hc: { status: 'error' } });
  assert.deepEqual(calls.sort(), ['/mock/v1/hc/query', '/mock/v1/insurance/query']);
  assert.deepEqual(await query('incorrecto'), { insurance: { status: 'error' }, hc: { status: 'error' } });
  assert.equal(calls.length, 2);

  const available = createPatientProfiles(async url => Response.json({
    simulated: true, available: true, version: 1,
    data: url.pathname.includes('/insurance/') ? { insurer: 'SIS' } : { attentions: [{ date: '2025-01-01', type: 'Control simulado' }] },
  }));
  assert.deepEqual(await available('00000001'), {
    insurance: { status: 'available', data: { insurer: 'SIS' } },
    hc: { status: 'available', data: { attentions: [{ date: '2025-01-01', type: 'Control simulado' }] } },
  });
});

test('T008: pacientes, permisos, procedencia e integridad', { timeout: 15000 }, async context => {
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  process.env.IDENTITY_MODE = 'stub';
  delete process.env.APP_ORIGIN;
  delete process.env.SESSION_TTL_SECONDS;
  const profiles = { insurance: { status: 'absent' }, hc: { status: 'available', data: { attentions: [{ date: '2025-01-01', type: 'Control simulado' }] } } };
  const endpointDni = '09' + String(randomBytes(4).readUInt32BE() % 1000000).padStart(6, '0');
  const legacy = configuredIdentityLookup();
  const endpoint = createEndpointLookup(async dni => ({ kind: 'found', identity: {
    dni, names: 'Persona Ficticia', surnames: 'Rama Ejemplo', source: 'RENIEC',
  } }));
  const apiPeru = createProviderLookup(undefined, async dni => ({ kind: 'found', identity: {
    dni, names: 'Paciente Ficticio', surnames: 'Api Ejemplo',
  } }));
  const { app, closeDatabase } = createApp((dni, observe, selection) =>
    (selection?.provider === 'apiperu' ? apiPeru : dni === endpointDni ? endpoint : legacy)(dni, observe, selection), async () => profiles);
  const pool = createDatabasePool();
  const prefix = 't008-' + randomBytes(8).toString('hex');
  const password = randomBytes(16).toString('hex');
  const ids = [];
  const server = app.listen(0, '127.0.0.1');
  context.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    try {
      await pool.query('DELETE FROM siae_hra.prescriptions WHERE patient_id = ANY($1::uuid[])', [ids]);
      await pool.query('DELETE FROM siae_hra.patients WHERE id = ANY($1::uuid[])', [ids]);
      await pool.query('DELETE FROM siae_hra.users WHERE starts_with(username, $1)', [prefix]);
    } finally {
      await pool.end();
      await closeDatabase();
    }
  });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const base = '/api/v1/patients';
  async function request(path, method = 'GET', cookie, data) {
    const response = await fetch(origin + path, {
      method, headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}) },
      body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(7000),
    });
    return { status: response.status, body: response.status === 204 ? null : await response.json(),
      cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }

  assert.equal((await request(base)).status, 401);
  const sessions = [];
  for (const role of ['ADMIN_TI', 'MEDICO', 'ENFERMERIA']) {
    const username = prefix + '-' + role.toLowerCase();
    await pool.query('INSERT INTO siae_hra.users (username, role, password_hash) VALUES ($1,$2,$3)', [username, role, await hashPassword(password)]);
    const logged = await request('/api/v1/auth/login', 'POST', undefined, { username, password });
    assert.equal(logged.status, 200);
    assert.equal((await request(base, 'GET', logged.cookie)).status, 200);
    sessions.push(logged.cookie);
  }

  assert.equal((await request(base + '/preview', 'POST', undefined, { dni: '00000001', scope: 'profiles' })).status, 401);
  for (const cookie of sessions) {
    const simulated = await request(base + '/preview', 'POST', cookie, { dni: '00000001', scope: 'profiles' });
    assert.equal(simulated.status, 200);
    assert.deepEqual(simulated.body, { profiles });
  }
  assert.equal((await request(base + '/preview', 'POST', sessions[0], { dni: '0000000x', scope: 'profiles' })).status, 400);
  assert.equal((await request(base + '/preview', 'POST', sessions[0], { dni: '00000006', provider: 'otro' })).status, 400);
  const secondary = { dni: '00000006', scope: 'identity', provider: 'apiperu' };
  const lookup = await request(base + '/preview', 'POST', sessions[0], secondary);
  assert.equal(lookup.body.identity.source, 'apiperu');
  assert.equal(lookup.body.identity.cached, false);
  assert.equal((await request(base + '/preview', 'POST', sessions[0], secondary)).body.identity.cached, true);
  const registered = await request(base, 'POST', sessions[0], {
    ...lookup.body.identity.identity, identityProof: lookup.body.identity.proof, birthDate: '1990-01-01', sex: 'F', severity: 'Leve',
  });
  if (registered.status === 201) ids.push(registered.body.patient.id);
  assert.equal(registered.status, 201);
  assert.equal(registered.body.patient.identitySource, 'apiperu');
  const events = await pool.query("SELECT identity_trace, reference FROM siae_hra.audit_events WHERE identity_trace->>'attempted' = 'apiperu'");
  assert.ok(events.rows.some(row => row.identity_trace.cached && /^[0-9a-f]{64}$/.test(row.reference)));
  assert.ok(!JSON.stringify(events.rows).includes(secondary.dni));

  const identityOnly = await request(base + '/preview', 'POST', sessions[0], { dni: endpointDni, scope: 'identity' });
  assert.equal(identityOnly.body.identity.source, 'endpoint');
  assert.equal('profiles' in identityOnly.body, false);

  const preview = await request(base + '/preview', 'POST', sessions[0], { dni: '00000001' });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.identity.simulated, true);
  assert.deepEqual(preview.body.profiles, profiles);
  assert.equal((await request(base + '/preview', 'POST', sessions[0], { dni: 12345678 })).status, 400);

  // Usa un DNI ficticio con prefijo temporal, distinto de los registros de demostración existentes.
  const dni = '0' + String(randomBytes(4).readUInt32BE() % 10000000).padStart(7, '0');
  const input = { ...preview.body.identity.identity, dni, severity: 'Medio', identityProof: preview.body.identity.proof };
  assert.equal((await request(base, 'POST', sessions[2], { ...input, condition: 'En alta' })).status, 400);
  const created = await request(base, 'POST', sessions[2], input);
  assert.equal(created.status, 201);
  const patient = created.body.patient;
  ids.push(patient.id);
  assert.equal(patient.condition, 'Internado');
  assert.equal(patient.identitySource, 'manual');
  assert.equal(patient.verifiedAt, null);
  assert.equal((await request(base, 'POST', sessions[0], input)).status, 409);

  const path = base + '/' + patient.id;
  const detail = await request(path, 'GET', sessions[1]);
  assert.deepEqual(detail.body.patient.profiles, profiles);
  assert.equal((await request(path, 'PATCH', sessions[1], { dni: '00000002' })).status, 400);
  assert.equal((await request(path, 'PATCH', sessions[1], { severity: 'Otro' })).status, 400);
  const edited = await request(path, 'PATCH', sessions[1], { condition: 'En alta', phone: '000 000 001', severity: 'Grave' });
  assert.equal(edited.body.patient.condition, 'En alta');
  assert.equal(edited.body.patient.phone, '000 000 001');
  const filtered = await request(base + '/search', 'POST', sessions[2], { q: dni, condition: 'En alta', severity: 'Grave' });
  assert.deepEqual(filtered.body.patients.map(row => row.id), [patient.id]);
  assert.equal((await request(base + '?q=' + dni, 'GET', sessions[2])).status, 400);

  const linked = await request('/api/v1/prescriptions', 'POST', sessions[0], {
    dni, prescriber: 'Prescriptor ficticio', medication: 'Demostración', instructions: 'Indicaciones ficticias',
  });
  assert.equal(linked.status, 201);
  assert.equal((await request(path, 'DELETE', sessions[0])).status, 409);
  assert.equal((await request('/api/v1/prescriptions/' + linked.body.prescription.id, 'DELETE', sessions[0])).status, 204);
  assert.equal((await request(path, 'DELETE', sessions[0])).status, 204);
  assert.equal((await request(path, 'GET', sessions[1])).status, 404);
  assert.equal((await request(base, 'POST', sessions[1], input)).status, 409);

  const partial = (await request(base + '/preview', 'POST', sessions[0], { dni: endpointDni })).body;
  assert.deepEqual(Object.keys(partial.identity.identity).sort(), ['dni', 'names', 'surnames']);
  assert.equal(partial.identity.source, 'endpoint');
  assert.deepEqual(partial.profiles, profiles);
  const entry = { ...partial.identity.identity, identityProof: partial.identity.proof, severity: 'Leve' };
  assert.equal((await request(base, 'POST', sessions[0], entry)).status, 400);
  const assisted = await request(base, 'POST', sessions[0], { ...entry, birthDate: '2000-01-01', sex: 'F' });
  assert.equal(assisted.status, 201);
  const saved = assisted.body.patient;
  ids.push(saved.id);
  assert.equal(saved.identitySource, 'endpoint');
  assert.equal(saved.verifiedAt, null);
  const assistedPath = base + '/' + saved.id;
  const demographics = (await request(assistedPath, 'PATCH', sessions[1], { sex: 'M' })).body.patient;
  assert.equal(demographics.identitySource, 'endpoint');
  await request(assistedPath, 'PATCH', sessions[1], { surnames: 'Modificación Ficticia' });
  const reread = (await request(assistedPath, 'GET', sessions[1])).body.patient;
  assert.equal(reread.identitySource, 'manual');
  assert.equal(reread.sex, 'M');
});

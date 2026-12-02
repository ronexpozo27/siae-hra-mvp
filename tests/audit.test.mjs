import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../dist/backend/server.js';
import { createDatabasePool } from '../dist/backend/infrastructure.js';
import { createIdentityLookup } from '../dist/backend/identity/lookup.js';
import { SimulatorError } from '../dist/backend/services/client.js';
import { hashPassword } from '../dist/backend/auth/passwords.js';

test('T013: auditoría persistente, permisos, privacidad y solo anexado', { timeout: 25000 }, async context => {
  const secret = randomBytes(32).toString('hex');
  const password = randomBytes(20).toString('hex');
  process.env.SESSION_SECRET = secret;
  delete process.env.APP_ORIGIN;
  const pool = createDatabasePool();
  const suffix = randomBytes(12).toString('hex').replace(/[0-9]/g, digit => String.fromCharCode(103 + Number(digit)));
  const dni = '0' + String(randomInt(10000000)).padStart(7, '0');
  const sensitive = 'contenido-ficticio-' + suffix;
  const forged = randomUUID();
  const accounts = [];
  const requests = [];
  let patientId;
  let server;
  let closeDatabase;
  let origin;

  async function start() {
    const identity = createIdentityLookup(async () => ({ kind: 'transient' }), async document => ({
      kind: 'found', identity: { dni: document, names: 'Persona Ficticia', surnames: 'Prueba', birthDate: '2000-01-01', sex: 'F' },
    }), true);
    const application = createApp(identity, async () => ({ insurance: { status: 'absent' }, hc: { status: 'error' } }), {
      query: async service => {
        if (service === 'lab') throw new SimulatorError();
        return { simulated: true, available: false, data: null, version: 1 };
      },
    });
    closeDatabase = application.closeDatabase;
    server = application.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  async function stop() {
    if (!server) return;
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    server = undefined;
    await closeDatabase();
  }
  context.after(async () => {
    await stop();
    try {
      if (patientId) {
        await pool.query('DELETE FROM siae_hra.consultations WHERE patient_id = $1', [patientId]);
        await pool.query('DELETE FROM siae_hra.prescriptions WHERE patient_id = $1', [patientId]);
        await pool.query('DELETE FROM siae_hra.patients WHERE id = $1', [patientId]);
      }
      await pool.query('DELETE FROM siae_hra.users WHERE id = ANY($1::uuid[])', [accounts.map(account => account.id)]);
    } finally {
      await pool.end();
    }
  });

  async function hit(path, method = 'GET', cookie, input) {
    const response = await fetch(origin + '/api/v1' + path, {
      method, headers: {
        Origin: origin, 'X-Correlation-Id': forged, ...(cookie ? { Cookie: cookie } : {}),
        ...(input ? { 'Content-Type': 'application/json' } : {}),
      },
      body: input ? JSON.stringify(input) : undefined, signal: AbortSignal.timeout(8000),
    });
    const correlation = response.headers.get('x-correlation-id');
    assert.match(correlation, /^[0-9a-f-]{36}$/);
    assert.notEqual(correlation, forged);
    requests.push(correlation);
    return { status: response.status, correlation, body: response.status === 204 ? null : await response.json(),
      cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const result = await pool.query(`
    INSERT INTO siae_hra.patients (dni, names, surnames, birth_date, sex, severity)
    VALUES ($1, 'Paciente', 'Ficticio', '2000-01-01', 'F', 'Leve') RETURNING id
  `, [dni]);
  patientId = result.rows[0].id;
  await start();
  assert.equal((await hit('/audit')).status, 401);
  const badLogin = await hit('/auth/login', 'POST', undefined, { username: 'ficticio-' + suffix, password: sensitive });
  assert.equal(badLogin.status, 401);
  const hash = await hashPassword(password);
  for (const role of ['ADMIN_TI', 'MEDICO', 'ENFERMERIA']) {
    const username = role === 'ENFERMERIA' ? 't013-' + dni + '-' + suffix : 't013-' + role.toLowerCase() + '-' + suffix;
    const { rows: [account] } = await pool.query(
      'INSERT INTO siae_hra.users (username, role, password_hash) VALUES ($1,$2,$3) RETURNING id', [username, role, hash],
    );
    accounts.push({ ...account, username, role });
    const login = await hit('/auth/login', 'POST', undefined, { username, password });
    assert.equal(login.status, 200);
    accounts.at(-1).cookie = login.cookie;
    const status = role === 'ADMIN_TI' ? 200 : 403;
    assert.equal((await hit('/audit', 'GET', login.cookie)).status, status);
    assert.equal((await hit('/navigation/audit', 'POST', login.cookie)).status, role === 'ADMIN_TI' ? 204 : 403);
    assert.equal((await hit('/navigation/prescriptions', 'POST', login.cookie)).status, 204);
    const added = await hit('/prescriptions', 'POST', login.cookie, {
      dni, prescriber: 'Ficticio', medication: sensitive, instructions: sensitive,
    });
    assert.equal(added.status, 201);
    const recipe = '/prescriptions/' + added.body.prescription.id;
    assert.equal((await hit(recipe, 'PATCH', login.cookie, { instructions: sensitive })).status, 200);
    assert.equal((await hit(recipe, 'DELETE', login.cookie)).status, 204);
  }
  const [admin, doctor, nurse] = accounts;
  const preview = await hit('/patients/preview', 'POST', doctor.cookie, { dni });
  assert.equal(preview.status, 200);
  const manual = await hit('/services/hc/query', 'POST', nurse.cookie, { dni });
  assert.equal(manual.status, 200);
  const recent = (await hit('/services/hc/consultations', 'GET', nurse.cookie)).body.consultations;
  const entry = recent.find(row => row.dni === dni);
  assert.ok(entry);
  const historyPath = '/services/hc/consultations/' + entry.id;
  assert.equal((await hit(historyPath, 'PATCH', nurse.cookie, { outcome: 'Disponible' })).status, 200);
  assert.equal((await hit(historyPath, 'DELETE', nurse.cookie)).status, 204);
  assert.equal((await hit('/services/lab/query', 'POST', nurse.cookie, { dni })).status, 503);
  const recovery = await hit('/auth/recovery', 'POST', undefined, { username: sensitive });
  assert.equal(recovery.status, 202);
  const logout = await hit('/auth/logout', 'POST', nurse.cookie, {});
  assert.equal(logout.status, 204);
  assert.equal((await hit('/audit', 'DELETE', admin.cookie)).status, 404);
  assert.equal((await hit('/audit', 'PATCH', admin.cookie, {})).status, 404);

  const { rows: stored } = await pool.query(`
    SELECT id, occurred_at, actor_id, role, module, action, reference, outcome, correlation_id
    FROM siae_hra.audit_events WHERE correlation_id = ANY($1::uuid[])
  `, [requests]);
  for (const account of accounts) {
    const activity = stored.filter(row => row.actor_id === account.id && row.role === account.role);
    assert.ok(activity.some(row => row.action === 'login' && row.outcome === 'success'));
    for (const action of ['create', 'update', 'delete', 'navigate']) {
      assert.ok(activity.some(row => row.module === 'prescriptions' && row.action === action && row.outcome === 'success'));
    }
    const changes = activity.filter(row => row.module === 'prescriptions' && ['create', 'update', 'delete'].includes(row.action));
    assert.equal(new Set(changes.map(row => row.reference)).size, 1);
    assert.match(changes[0].reference, /^[0-9a-f]{64}$/);
    if (account !== admin) assert.ok(activity.some(row => row.module === 'audit' && row.outcome === 'denied'));
  }
  assert.ok(stored.some(row => row.correlation_id === logout.correlation && row.actor_id === nurse.id && row.action === 'logout'));
  assert.ok(stored.some(row => row.correlation_id === badLogin.correlation && !row.actor_id && row.outcome === 'denied'));
  assert.ok(stored.some(row => row.correlation_id === manual.correlation && row.action === 'manual_query' && row.outcome === 'absent'));
  assert.ok(stored.some(row => row.module === 'lab' && row.action === 'manual_query' && row.outcome === 'integration_error'));
  const automatic = stored.filter(row => row.correlation_id === preview.correlation);
  assert.ok(automatic.some(row => row.action === 'provider_a' && row.outcome === 'integration_error'));
  assert.ok(automatic.some(row => row.action === 'provider_b' && row.outcome === 'available'));
  assert.ok(automatic.some(row => row.action === 'automatic_query' && row.module === 'hc' && row.outcome === 'integration_error'));
  assert.ok(automatic.some(row => row.action === 'automatic_query' && row.module === 'insurance' && row.outcome === 'absent'));
  const pseudonym = createHmac('sha256', Buffer.from(secret, 'hex')).update('audit:dni:' + dni).digest('hex');
  assert.ok(automatic.every(row => row.reference === pseudonym));
  const serialized = JSON.stringify(stored);
  for (const value of [secret, password, sensitive, admin.cookie.split('=')[1], forged, dni]) {
    assert.ok(!serialized.includes(value), 'El registro contiene un dato sin autorización');
  }

  await stop();
  await start();
  const filters = { module: 'prescriptions', role: 'MEDICO', q: doctor.username, limit: 2 };
  const a = await hit('/audit/search', 'POST', admin.cookie, { ...filters, page: 1 });
  const b = await hit('/audit/search', 'POST', admin.cookie, { ...filters, page: 2 });
  assert.equal(a.status, 200);
  assert.equal(a.body.events.length, 2);
  assert.equal(a.body.hasMore, true);
  assert.equal(b.body.events.length, 2);
  assert.equal(b.body.hasMore, false);
  assert.ok(a.body.events.every(row => row.timestamp.endsWith('Z') && row.role === 'MEDICO'));
  assert.ok(!a.body.events.some(row => b.body.events.some(other => row.id === other.id)));
  const today = a.body.events[0].timestamp.slice(0, 10);
  const limited = await hit('/audit/search', 'POST', admin.cookie, { ...filters, from: today, to: today, action: 'create', outcome: 'success' });
  assert.equal(limited.body.events.length, 1);
  const protectedActor = await hit('/audit/search', 'POST', admin.cookie, {
    q: manual.correlation, role: 'ENFERMERIA', action: 'manual_query',
  });
  assert.equal(protectedActor.body.events[0].actorId, nurse.id);
  assert.equal(protectedActor.body.events[0].username, null);
  assert.equal((await hit('/audit?module=invalido', 'GET', admin.cookie)).status, 400);
  assert.equal((await hit('/audit/search', 'POST', admin.cookie, { from: '2025-02-30' })).status, 400);

  for (const sql of [
    'UPDATE siae_hra.audit_events SET outcome = \'error\' WHERE id = $1',
    'DELETE FROM siae_hra.audit_events WHERE id = $1',
  ]) {
    await assert.rejects(pool.query(sql, [a.body.events[0].id]), { code: '55000' });
  }
  await assert.rejects(pool.query('TRUNCATE siae_hra.audit_events'), { code: '55000' });
});

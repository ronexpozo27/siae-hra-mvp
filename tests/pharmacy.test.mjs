import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../dist/backend/server.js';
import { createSimulatorClient } from '../dist/backend/services/client.js';
import { createDatabasePool } from '../dist/backend/infrastructure.js';
import { hashPassword } from '../dist/backend/auth/passwords.js';

function simulatorStub() {
  const byKey = new Map();
  const records = new Map();
  return async (url, options) => {
    const input = options.body ? JSON.parse(options.body) : {};
    if (url.pathname.endsWith('/query')) {
      return Response.json({ simulated: true, records: [...records.values()].filter(row => row.subjectKey === input.subjectKey) });
    }
    if (options.method === 'POST') {
      const key = options.headers['Idempotency-Key'];
      const existing = byKey.get(key);
      if (existing) return Response.json(records.get(existing));
      const row = { ...input, id: randomUUID(), status: 'pendiente', simulated: true };
      byKey.set(key, row.id);
      records.set(row.id, row);
      return Response.json(row, { status: 201 });
    }
    const row = records.get(url.pathname.split('/').at(-1));
    if (!row) return new Response(null, { status: 404 });
    if (options.method === 'PATCH') Object.assign(row, input);
    if (options.method === 'DELETE') {
      row.status = 'cancelada';
      records.delete(row.id);
    }
    return Response.json(row);
  };
}

test('T012: farmacia, validación, permisos, consulta e idempotencia durable', { timeout: 35000 }, async context => {
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  delete process.env.APP_ORIGIN;
  const live = process.env.T012_LIVE === '1';
  if (!live) {
    process.env.MOCK_INTERNAL_TOKEN = randomBytes(32).toString('hex');
    process.env.MOCK_HMAC_SECRET = randomBytes(32).toString('hex');
    process.env.MOCK_BASE_URL = 'http://127.0.0.1:3001';
  }
  const dni = process.env.T012_TEST_DNI ?? '0' + String(randomInt(10000000)).padStart(7, '0');
  const key = createHmac('sha256', process.env.MOCK_HMAC_SECRET).update(dni).digest('hex');
  const transport = live ? fetch : simulatorStub();
  const attempts = [];
  let loseResponse;
  let offline = false;
  const client = createSimulatorClient(async (url, options) => {
    const input = options.body ? JSON.parse(options.body) : {};
    const fields = Object.keys(input).sort();
    assert.equal(url.search, '');
    assert.equal(options.headers.Authorization, 'Bearer ' + process.env.MOCK_INTERNAL_TOKEN);
    if (url.pathname.endsWith('/query')) assert.deepEqual(input, { subjectKey: key });
    else if (options.method === 'POST') {
      assert.deepEqual(fields, ['bed', 'medication', 'quantity', 'room', 'section', 'subjectKey']);
      assert.equal(input.subjectKey, key);
      attempts.push(options.headers['Idempotency-Key']);
    } else {
      assert.ok(fields.every(field => ['section', 'room', 'bed', 'medication', 'quantity', 'status'].includes(field)));
    }
    if (offline) throw new Error('Conexión interrumpida');
    const response = await transport(url, options);
    if (loseResponse === options.method && !url.pathname.endsWith('/query')) {
      loseResponse = undefined;
      await response.text();
      throw new Error('Respuesta perdida');
    }
    return response;
  });
  const pool = createDatabasePool();
  const users = [];
  const suffix = randomBytes(8).toString('hex');
  let patient;
  let server;
  let closeDatabase;
  let origin;
  async function start() {
    const application = createApp(undefined, undefined, client);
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
      await pool.query('DELETE FROM siae_hra.pharmacy_requests WHERE actor_id = ANY($1::uuid[])', [users]);
      if (patient) await pool.query('DELETE FROM siae_hra.patients WHERE id = $1', [patient]);
      await pool.query('DELETE FROM siae_hra.users WHERE id = ANY($1::uuid[])', [users]);
    } finally {
      await pool.end();
    }
  });
  await start();
  const { rows: [inserted] } = await pool.query(`
    INSERT INTO siae_hra.patients (dni, names, surnames, birth_date, sex, severity)
    VALUES ($1, 'Paciente', 'Ficticio', '2000-01-01', 'F', 'Leve') RETURNING id
  `, [dni]);
  patient = inserted.id;
  const base = '/pharmacy-requests';
  const query = '/services/pharmacy/query';
  async function request(path, method = 'GET', cookie, input, idempotencyKey) {
    const res = await fetch(origin + '/api/v1' + path, {
      method, headers: {
        Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...(input ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: input ? JSON.stringify(input) : undefined, signal: AbortSignal.timeout(10000),
    });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return { code: res.status, body: res.status === 204 ? null : await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  }
  const entry = { dni, section: 'Observación', room: 'Sala ficticia ' + suffix, bed: 'F-01', medication: 'Producto simulado',
    quantity: 2, reference: 'Referencia ficticia', priority: 'Normal', notes: 'Demostración' };
  assert.equal((await request(base)).code, 401);
  assert.equal((await request(query, 'POST', undefined, { dni })).code, 401);
  const password = randomBytes(16).toString('hex');
  const loginHash = await hashPassword(password);
  let cookie;
  const confirmed = [];
  for (const role of ['ADMIN_TI', 'MEDICO', 'ENFERMERIA']) {
    const username = 't012-' + role.toLowerCase() + '-' + suffix;
    const { rows: [actor] } = await pool.query(
      'INSERT INTO siae_hra.users (username, role, password_hash) VALUES ($1,$2,$3) RETURNING id', [username, role, loginHash],
    );
    users.push(actor.id);
    const login = await request('/auth/login', 'POST', undefined, { username, password });
    assert.equal(login.code, 200);
    cookie = login.cookie;
    const created = await request(base, 'POST', cookie, entry, randomUUID());
    assert.equal(created.code, 201);
    assert.equal(created.body.request.simulated, true);
    assert.ok(created.body.request.externalId);
    confirmed.push(created.body.request);
    assert.equal((await request(base, 'GET', cookie)).code, 200);
  }
  assert.deepEqual((await request(base + '/patient-lookup', 'POST', cookie, { dni })).body.patient, { dni, name: 'Paciente Ficticio' });
  assert.equal((await request(base, 'POST', cookie, entry)).code, 400);
  for (const [field, invalid] of Object.entries({ section: '', room: ' ', bed: '', medication: '', priority: 'Otra' })) {
    assert.equal((await request(base, 'POST', cookie, { ...entry, [field]: invalid }, randomUUID())).code, 400);
  }
  for (const quantity of [0, -1, 1.5, '2', 10000]) {
    assert.equal((await request(base, 'POST', cookie, { ...entry, quantity }, randomUUID())).code, 400);
  }
  const { rows: [missing] } = await pool.query(`
    SELECT lpad(i::text, 8, '0') dni FROM generate_series(1,100) AS g(i)
      WHERE NOT EXISTS (SELECT 1 FROM siae_hra.patients WHERE dni = lpad(i::text, 8, '0')) LIMIT 1
  `);
  assert.equal((await request(base, 'POST', cookie, { ...entry, dni: missing.dni }, randomUUID())).code, 404);
  const search = await request(base + '/search', 'POST', cookie, { q: dni, section: entry.section, status: 'pendiente' });
  assert.equal(search.body.requests.length, 3);
  assert.equal((await request('/patients/' + patient, 'DELETE', cookie)).code, 409);

  const path = base + '/' + confirmed[0].id;
  assert.deepEqual((await request(path, 'GET', cookie)).body.request, confirmed[0]);
  offline = true;
  const queryFailure = await request(query, 'POST', cookie, { dni });
  assert.equal(queryFailure.code, 503);
  assert.equal('records' in queryFailure.body, false);
  const idempotencyKey = randomUUID();
  const unsent = await request(base, 'POST', cookie, entry, idempotencyKey);
  assert.equal(unsent.code, 503);
  assert.equal(unsent.body.request.pendingAction, 'send');
  assert.equal(unsent.body.request.externalId, null);
  const pending = base + '/' + unsent.body.request.id;
  await stop();
  await start();
  assert.equal((await request(pending, 'GET', cookie)).body.request.syncFailed, true);
  offline = false;
  loseResponse = 'POST';
  assert.equal((await request(pending + '/retry', 'POST', cookie, {})).code, 503);
  const before = await request(query, 'POST', cookie, { dni });
  assert.equal(before.body.records.length, 4);
  assert.equal(before.body.pending[0].id, unsent.body.request.id);
  const replays = await Promise.all([
    request(pending + '/retry', 'POST', cookie, {}),
    request(base, 'POST', cookie, entry, idempotencyKey),
  ]);
  assert.ok(replays.every(result => result.code === 200));
  assert.equal(replays[0].body.request.externalId, replays[1].body.request.externalId);
  assert.deepEqual(attempts.slice(-3), [idempotencyKey, idempotencyKey, idempotencyKey]);
  assert.equal((await request(base, 'POST', cookie, { ...entry, quantity: 4 }, idempotencyKey)).code, 409);

  loseResponse = 'PATCH';
  const edited = await request(path, 'PATCH', cookie, { room: 'Sala ficticia B', quantity: 4, status: 'atendida', reference: '' });
  assert.equal(edited.code, 503);
  assert.equal(edited.body.request.quantity, 2);
  assert.equal(edited.body.request.pendingAction, 'update');
  const patched = await request(path + '/retry', 'POST', cookie, {});
  assert.equal(patched.body.request.quantity, 4);
  assert.equal(patched.body.request.reference, '');
  const queried = (await request(query, 'POST', cookie, { dni })).body;
  const remote = queried.records.find(row => row.requestId === confirmed[0].id);
  assert.equal(remote.quantity, patched.body.request.quantity);
  assert.equal(remote.room, patched.body.request.room);
  assert.equal(remote.status, 'atendida');
  assert.equal('subjectKey' in remote || 'reference' in remote, false);
  assert.deepEqual(queried.pending, []);

  loseResponse = 'DELETE';
  assert.equal((await request(path, 'DELETE', cookie)).body.request.pendingAction, 'delete');
  assert.equal((await request(path + '/retry', 'POST', cookie, {})).code, 204);
  assert.equal((await request(path, 'GET', cookie)).code, 404);
  assert.ok(!(await request(query, 'POST', cookie, { dni })).body.records.some(row => row.id === confirmed[0].externalId));
});

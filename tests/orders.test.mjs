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
  const orders = new Map();
  return async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    if (options.method === 'POST') {
      const key = options.headers['Idempotency-Key'];
      const existingId = byKey.get(key);
      const row = existingId ? orders.get(existingId) : { id: randomUUID(), ...body, status: 'pendiente', simulated: true };
      if (!existingId) {
        byKey.set(key, row.id);
        orders.set(row.id, row);
      }
      const { id, destination, status, simulated } = row;
      return Response.json({ id, destination, status, simulated }, { status: existingId ? 200 : 201 });
    }
    const row = orders.get(url.pathname.split('/').at(-1));
    if (!row) return new Response(null, { status: 404 });
    if (options.method === 'PATCH') row.status = body.status;
    if (options.method === 'DELETE') {
      row.status = 'cancelada';
      orders.delete(row.id);
    }
    return Response.json(row);
  };
}

test('T011: cuatro destinos, idempotencia durable, RBAC, edición y baja remotas', { timeout: 35000 }, async context => {
  const live = process.env.T011_LIVE === '1';
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  delete process.env.APP_ORIGIN;
  if (!live) {
    process.env.MOCK_INTERNAL_TOKEN = randomBytes(32).toString('hex');
    process.env.MOCK_HMAC_SECRET = randomBytes(32).toString('hex');
    process.env.MOCK_BASE_URL = 'http://127.0.0.1:3001';
  }
  // El entorno de la prueba real usa un secreto aislado para su DNI ficticio.
  const dni = process.env.T011_TEST_DNI ?? '0' + String(randomInt(10000000)).padStart(7, '0');
  const transport = live ? fetch : simulatorStub();
  const key = createHmac('sha256', process.env.MOCK_HMAC_SECRET).update(dni).digest('hex');
  let loseResponse;
  let offline = false;
  const attempts = [];
  const client = createSimulatorClient(async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    assert.equal(url.search, '');
    assert.equal(options.headers.Authorization, 'Bearer ' + process.env.MOCK_INTERNAL_TOKEN);
    assert.equal(options.cache, 'no-store');
    if (options.method === 'POST') {
      assert.deepEqual(body, { subjectKey: key, destination: body.destination });
      attempts.push(options.headers['Idempotency-Key']);
    } else if (options.method === 'PATCH') assert.deepEqual(body, { status: body.status });
    if (offline) throw new Error('Conexión interrumpida');
    const response = await transport(url, options);
    if (loseResponse === options.method) {
      loseResponse = undefined;
      await response.text();
      throw new Error('Respuesta perdida');
    }
    return response;
  });
  const pool = createDatabasePool();
  const users = [];
  const suffix = randomBytes(8).toString('hex');
  let server;
  let closeDatabase;
  let patient;
  let origin;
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
      await pool.query('DELETE FROM siae_hra.order_events WHERE actor_id = ANY($1::uuid[])', [users]);
      await pool.query('DELETE FROM siae_hra.orders WHERE actor_id = ANY($1::uuid[])', [users]);
      if (patient) await pool.query('DELETE FROM siae_hra.patients WHERE id = $1', [patient]);
      await pool.query('DELETE FROM siae_hra.users WHERE id = ANY($1::uuid[])', [users]);
    } finally {
      await pool.end();
    }
  });
  async function start() {
    const application = createApp(undefined, undefined, client);
    closeDatabase = application.closeDatabase;
    server = application.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  await start();
  const { rows: [inserted] } = await pool.query(`
    INSERT INTO siae_hra.patients (dni, names, surnames, birth_date, sex, severity)
    VALUES ($1, 'Paciente', 'Ficticio', '2000-01-01', 'F', 'Leve') RETURNING id
  `, [dni]);
  patient = inserted.id;
  const base = '/orders';
  async function request(path, method = 'GET', cookie, body, idempotencyKey) {
    const res = await fetch(origin + '/api/v1' + path, {
      method, headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}), ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000),
    });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return { code: res.status, body: res.status === 204 ? null : await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  }
  async function remote(id) {
    const response = await transport(new URL('/mock/v1/orders/' + id, process.env.MOCK_BASE_URL),
      { method: 'GET', headers: { Authorization: 'Bearer ' + process.env.MOCK_INTERNAL_TOKEN } });
    return { code: response.status, data: response.ok ? await response.json() : null };
  }

  assert.equal((await request(base)).code, 401);
  const password = randomBytes(16).toString('hex');
  const hash = await hashPassword(password);
  const sessions = {};
  for (const role of ['ADMIN_TI', 'MEDICO', 'ENFERMERIA']) {
    const username = 't011-' + role.toLowerCase() + '-' + suffix;
    const { rows: [actor] } = await pool.query(
      'INSERT INTO siae_hra.users (username, role, password_hash) VALUES ($1,$2,$3) RETURNING id', [username, role, hash],
    );
    users.push(actor.id);
    const login = await request('/auth/login', 'POST', undefined, { username, password });
    assert.equal(login.code, 200);
    sessions[role] = login.cookie;
    assert.equal((await request(base, 'GET', login.cookie)).code, role === 'ENFERMERIA' ? 403 : 200);
  }
  const admin = sessions.ADMIN_TI;
  const doctor = sessions.MEDICO;
  const nurse = sessions.ENFERMERIA;
  const entry = { dni, destination: 'lab', detail: 'Solicitud ficticia ' + suffix, priority: 'Urgente', notes: 'Demostración' };
  assert.equal((await request(base, 'POST', nurse, entry, randomUUID())).code, 403);
  assert.equal((await request(base, 'POST', admin, entry)).code, 400);
  assert.equal((await request(base, 'POST', admin, { ...entry, destination: 'otro' }, randomUUID())).code, 400);
  assert.equal((await request(base, 'POST', admin, { ...entry, detail: ' ' }, randomUUID())).code, 400);
  assert.equal((await request(base + '?dni=' + dni, 'GET', admin)).code, 400);
  const missingDni = (await pool.query(`
    SELECT lpad(i::text, 8, '0') dni FROM generate_series(1, 100) AS g(i)
      WHERE NOT EXISTS (SELECT 1 FROM siae_hra.patients WHERE dni = lpad(i::text, 8, '0')) LIMIT 1
  `)).rows[0].dni;
  assert.equal((await request(base, 'POST', doctor, { ...entry, dni: missingDni }, randomUUID())).code, 404);
  assert.deepEqual((await request(base + '/patient-lookup', 'POST', doctor, { dni })).body.patient, { dni, name: 'Paciente Ficticio' });

  const orders = {};
  for (const destination of ['lab', 'blood', 'img', 'pharmacy']) {
    const payload = { ...entry, destination };
    const idempotencyKey = randomUUID();
    const added = await request(base, 'POST', doctor, payload, idempotencyKey);
    assert.equal(added.code, 201);
    const order = added.body.order;
    orders[destination] = order;
    assert.equal(order.simulated, true);
    assert.equal(order.status, 'pendiente');
    assert.ok(order.externalId);
    assert.equal((await remote(order.externalId)).data.destination, destination);
    assert.equal((await remote(order.externalId)).data.subjectKey, key);
    assert.equal((await request(base, 'POST', doctor, payload, idempotencyKey)).body.order.id, order.id);
    assert.equal(attempts.filter(attempt => attempt === idempotencyKey).length, 1);
    assert.equal((await request(base, 'POST', doctor, { ...payload, detail: 'Otra solicitud' }, idempotencyKey)).code, 409);
  }
  const filtered = await request(base + '/search', 'POST', admin, { q: 'Banco de sangre', destination: 'blood', status: 'pendiente' });
  assert.ok(filtered.body.orders.some(order => order.id === orders.blood.id));
  assert.equal((await request('/patients/' + patient, 'DELETE', admin)).code, 409);

  const path = base + '/' + orders.lab.id;
  assert.equal((await request(path, 'PATCH', nurse, { status: 'atendida' })).code, 403);
  assert.equal((await request(path, 'PATCH', doctor, { destination: 'img' })).code, 400);
  loseResponse = 'PATCH';
  const unresolved = await request(path, 'PATCH', doctor, { detail: 'Edición ficticia', status: 'atendida' });
  assert.equal(unresolved.code, 503);
  assert.equal(unresolved.body.order.status, 'pendiente');
  assert.equal(unresolved.body.order.pendingAction, 'status');
  assert.equal((await request(path + '/retry', 'POST', doctor, {})).body.order.status, 'atendida');
  assert.equal((await remote(orders.lab.externalId)).data.status, 'atendida');
  assert.equal((await request(path, 'PATCH', admin, { status: 'cancelada' })).body.order.detail, 'Edición ficticia');
  assert.equal((await remote(orders.lab.externalId)).data.status, 'cancelada');

  offline = true;
  const retryKey = randomUUID();
  const initial = await request(base, 'POST', admin, entry, retryKey);
  assert.equal(initial.code, 503);
  const retryPath = base + '/' + initial.body.order.id;
  assert.equal(initial.body.order.externalId, null);
  assert.equal(initial.body.order.syncFailed, true);
  assert.equal(initial.body.order.pendingAction, 'send');
  await stop();
  await start();
  assert.equal((await request(retryPath, 'GET', admin)).body.order.syncFailed, true);
  offline = false;
  loseResponse = 'POST';
  assert.equal((await request(retryPath + '/retry', 'POST', admin, {})).code, 503);
  const recovered = (await request(retryPath + '/retry', 'POST', admin, {})).body.order;
  assert.equal(recovered.id, initial.body.order.id);
  assert.ok(recovered.externalId);
  assert.deepEqual(attempts.slice(-3), [retryKey, retryKey, retryKey]);
  assert.equal((await request(base, 'POST', admin, entry, retryKey)).body.order.externalId, recovered.externalId);
  assert.equal((await remote(recovered.externalId)).data.status, recovered.status);

  loseResponse = 'DELETE';
  assert.equal((await request(path, 'DELETE', admin)).code, 503);
  assert.equal((await request(path, 'GET', doctor)).body.order.pendingAction, 'delete');
  assert.equal((await request(path + '/retry', 'POST', doctor, {})).code, 204);
  assert.equal((await request(path, 'GET', doctor)).code, 404);
  assert.equal((await remote(orders.lab.externalId)).code, 404);
  const { rows: audit } = await pool.query(
    'SELECT action, outcome FROM siae_hra.order_events WHERE order_id = $1 ORDER BY id', [orders.lab.id],
  );
  assert.ok(audit.some(event => event.action === 'delete' && event.outcome === 'confirmed'));
  assert.ok(audit.some(event => event.action === 'status' && event.outcome === 'failed'));
});

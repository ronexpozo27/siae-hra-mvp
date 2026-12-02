import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../dist/backend/server.js';
import { createDatabasePool } from '../dist/backend/infrastructure.js';
import { hashPassword } from '../dist/backend/auth/passwords.js';

test('T006: gestión exclusiva, revocación y protección concurrente', { timeout: 20000 }, async context => {
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  delete process.env.APP_ORIGIN;
  delete process.env.SESSION_TTL_SECONDS;
  const prefix = 't006-' + randomBytes(8).toString('hex');
  const password = randomBytes(16).toString('hex');
  const newPassword = randomBytes(16).toString('hex');
  const pool = createDatabasePool();
  const { app, closeDatabase } = createApp();
  const server = app.listen(0, '127.0.0.1');
  context.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    try {
      await pool.query('DELETE FROM siae_hra.users WHERE starts_with(username, $1)', [prefix]);
    } finally {
      await pool.end();
      await closeDatabase();
    }
  });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const auth = '/api/v1/auth/';
  const users = '/api/v1/users';

  async function request(path, method = 'GET', cookie, body, from = origin) {
    const headers = { Origin: from };
    if (cookie) headers.Cookie = cookie;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = response.status === 204 ? null : await response.json();
    const serialized = JSON.stringify(data);
    assert.ok(!serialized.includes(password) && !serialized.includes(newPassword) && !serialized.includes('$argon2id$'));
    return { status: response.status, data, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] };
  }
  const login = (username, secret = password) => request(auth + 'login', 'POST', undefined, { username, password: secret });
  const primary = prefix + '-primary';
  await pool.query("INSERT INTO siae_hra.users (username, role, password_hash) VALUES ($1, 'ADMIN_TI', $2)", [primary, await hashPassword(password)]);
  const admin = await login(primary);
  assert.equal(admin.status, 200);
  const accounts = new Map();

  await context.test('altas por rol, búsqueda, detalle, duplicados y controles de acceso', async () => {
    assert.equal((await request(users)).status, 401);
    for (const role of ['ADMIN_TI', 'MEDICO', 'ENFERMERIA']) {
      const body = { username: prefix + '-' + role.toLowerCase(), displayName: 'Cuenta ficticia ' + role, role, password };
      const created = await request(users, 'POST', admin.cookie, body);
      assert.equal(created.status, 201);
      assert.deepEqual(Object.keys(created.data.user).sort(), ['active', 'displayName', 'id', 'role', 'username']);
      const session = await login(body.username);
      assert.equal(session.status, 200);
      assert.equal(session.data.user.role, role);
      accounts.set(role, { ...created.data.user, cookie: session.cookie });
      assert.deepEqual((await request(users + '/' + created.data.user.id, 'GET', admin.cookie)).data.user, created.data.user);
      assert.equal((await request(users, 'POST', admin.cookie, { ...body, username: body.username.toUpperCase() })).status, 409);
    }
    const result = await request(users + '?role=MEDICO&active=true&q=' + prefix, 'GET', admin.cookie);
    assert.equal(result.status, 200);
    assert.deepEqual(result.data.users.map(user => user.role), ['MEDICO']);
    for (const role of ['MEDICO', 'ENFERMERIA']) {
      const cookie = accounts.get(role).cookie;
      assert.equal((await request(users, 'GET', cookie)).status, 403);
      assert.equal((await request(users, 'POST', cookie, { username: 'ficticio' })).status, 403);
    }
    assert.equal((await request(users, 'POST', admin.cookie, { username: 'ficticio' }, 'https://ficticio.example')).status, 403);
    assert.equal((await request(users + '?active=otro', 'GET', admin.cookie)).status, 400);
    assert.equal((await request(users + '/invalido', 'GET', admin.cookie)).status, 400);
  });

  await context.test('edición opcional, contraseña, rol, desactivación, reactivación y eliminación', async () => {
    const doctor = accounts.get('MEDICO');
    const path = users + '/' + doctor.id;
    assert.equal((await request(path, 'PATCH', admin.cookie, { displayName: 'Cuenta ficticia editada' })).status, 200);
    assert.equal((await request(auth + 'me', 'GET', doctor.cookie)).status, 200);
    assert.equal((await request(path, 'PATCH', admin.cookie, { password: 'corta' })).status, 400);
    assert.equal((await request(path, 'PATCH', admin.cookie, { password: newPassword })).status, 200);
    assert.equal((await request(auth + 'me', 'GET', doctor.cookie)).status, 401);
    assert.equal((await login(doctor.username)).status, 401);
    const changed = await login(doctor.username, newPassword);
    assert.equal(changed.status, 200);
    assert.equal((await request(path, 'PATCH', admin.cookie, { role: 'ENFERMERIA' })).status, 200);
    assert.equal((await request(auth + 'me', 'GET', changed.cookie)).status, 401);
    const nursing = await login(doctor.username, newPassword);
    assert.equal(nursing.data.user.role, 'ENFERMERIA');
    assert.equal((await request(path, 'PATCH', admin.cookie, { active: false })).status, 200);
    assert.equal((await request(auth + 'me', 'GET', nursing.cookie)).status, 401);
    assert.equal((await login(doctor.username, newPassword)).status, 401);
    assert.equal((await request(path, 'PATCH', admin.cookie, { active: true })).status, 200);
    const active = await login(doctor.username, newPassword);
    assert.equal(active.status, 200);
    assert.equal((await request(path, 'DELETE', admin.cookie)).status, 204);
    assert.equal((await request(path, 'GET', admin.cookie)).status, 404);
    assert.equal((await request(auth + 'me', 'GET', active.cookie)).status, 401);
  });

  await context.test('protege la cuenta propia y evita bajas simultáneas entre administradores', async () => {
    const primaryPath = users + '/' + admin.data.user.id;
    assert.equal((await request(primaryPath, 'DELETE', admin.cookie)).status, 409);
    assert.equal((await request(primaryPath, 'PATCH', admin.cookie, { active: false })).status, 409);
    assert.equal((await request(primaryPath, 'PATCH', admin.cookie, { role: 'MEDICO' })).status, 409);
    const other = accounts.get('ADMIN_TI');
    const results = await Promise.all([
      request(users + '/' + other.id, 'PATCH', admin.cookie, { active: false }),
      request(primaryPath, 'DELETE', other.cookie),
    ]);
    assert.equal(results.filter(result => result.status === 200 || result.status === 204).length, 1);
    assert.equal(results.filter(result => result.status === 401).length, 1);
    const { rows: [row] } = await pool.query(
      "SELECT count(*)::int AS count FROM siae_hra.users WHERE starts_with(username, $1) AND active AND role = 'ADMIN_TI'", [prefix],
    );
    assert.equal(row.count, 1);
  });
});

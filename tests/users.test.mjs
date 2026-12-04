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
  let clock = new Date();
  const { app, closeDatabase } = createApp(undefined, undefined, undefined, () => clock);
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
      assert.deepEqual(Object.keys(created.data.user).sort(), ['accessEndDate', 'accessStartDate', 'accessStatus', 'active', 'displayName', 'id', 'role', 'username']);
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

  await context.test('vigencia contractual, cambio de día en Lima, dashboard y auditoría', async () => {
    const originalClock = clock;
    try {
      clock = new Date('2035-05-03T04:59:59Z');
      const metrics = '/api/v1/dashboard/summary';
      const baseline = (await request(metrics, 'GET', admin.cookie)).data.metrics.activeUsers;
      const fixture = { username: prefix + '-contract', displayName: 'Contrato ficticio', role: 'MEDICO', password };
      const period = { accessStartDate: '2035-05-03', accessEndDate: '2035-05-10' };
      for (const invalid of [
        { ...period, accessEndDate: '2035-05-02' },
        { ...period, accessStartDate: '2035-02-30' },
        { accessStartDate: period.accessStartDate },
      ]) assert.equal((await request(users, 'POST', admin.cookie, { ...fixture, ...invalid })).status, 400);
      const created = await request(users, 'POST', admin.cookie, { ...fixture, ...period });
      assert.equal(created.status, 201);
      assert.equal(created.data.user.accessStatus, 'Pendiente de inicio');
      const path = users + '/' + created.data.user.id;
      assert.equal((await login(fixture.username)).status, 401);
      assert.equal((await request(metrics, 'GET', admin.cookie)).data.metrics.activeUsers, baseline);

      clock = new Date('2035-05-03T05:00:00Z');
      assert.equal((await request(path, 'GET', admin.cookie)).data.user.accessStatus, 'Por vencer');
      assert.equal((await request(metrics, 'GET', admin.cookie)).data.metrics.activeUsers, baseline + 1);
      const first = await login(fixture.username);
      assert.equal(first.status, 200);
      clock = new Date('2035-05-11T04:59:59Z');
      assert.equal((await login(fixture.username)).status, 200);
      assert.equal((await request(auth + 'me', 'GET', first.cookie)).status, 200);

      clock = new Date('2035-05-11T05:00:00Z');
      assert.equal((await request(auth + 'me', 'GET', first.cookie)).status, 401);
      assert.equal((await login(fixture.username)).status, 401);
      assert.equal((await request(path, 'GET', admin.cookie)).data.user.accessStatus, 'Vencido');
      assert.equal((await request(metrics, 'GET', admin.cookie)).data.metrics.activeUsers, baseline);
      const revoked = await pool.query('SELECT revoked_at FROM siae_hra.sessions WHERE user_id = $1', [created.data.user.id]);
      assert.equal(revoked.rowCount, 2);
      assert.ok(revoked.rows.every(row => row.revoked_at));

      assert.equal((await request(path, 'PATCH', admin.cookie, { active: false })).status, 200);
      const renewed = await request(path, 'PATCH', admin.cookie, { ...period, accessEndDate: '2035-06-01' });
      assert.equal(renewed.data.user.accessStatus, 'Suspendido');
      assert.equal((await login(fixture.username)).status, 401);
      assert.equal((await request(path, 'PATCH', admin.cookie, { active: true })).data.user.accessStatus, 'Activo');
      assert.equal((await request(auth + 'me', 'GET', first.cookie)).status, 401);
      assert.equal((await login(fixture.username)).status, 200);
      const indefinite = await request(path, 'PATCH', admin.cookie, { ...period, accessEndDate: null });
      assert.equal(indefinite.data.user.accessEndDate, null);
      const audit = await pool.query(
        "SELECT reference FROM siae_hra.audit_events WHERE actor_id = $1 AND action = 'access_renewal'", [admin.data.user.id],
      );
      assert.ok(audit.rows.length >= 1 && audit.rows.every(row => /^[a-f0-9]{64}$/.test(row.reference)));
    } finally {
      clock = originalClock;
    }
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
    const survivor = results[0].status === 200 ? admin : other;
    const survivorId = 'data' in survivor ? survivor.data.user.id : survivor.id;
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(clock);
    assert.equal((await request(users + '/' + survivorId, 'PATCH', survivor.cookie, {
      accessStartDate: today, accessEndDate: today,
    })).status, 409);
  });
});

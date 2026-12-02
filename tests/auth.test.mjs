import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../dist/backend/server.js';
import { createDatabasePool } from '../dist/backend/infrastructure.js';
import { hashPassword } from '../dist/backend/auth/passwords.js';

async function start() {
  const { app, closeDatabase } = createApp();
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  return {
    async stop() {
      try {
        await new Promise((resolve, reject) => {
          server.close(error => error ? reject(error) : resolve());
          server.closeAllConnections();
        });
      } finally {
        await closeDatabase();
      }
    },
    request(path, { body, cookie, from = origin } = {}) {
      const headers = {};
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        if (from) headers.Origin = from;
      }
      if (cookie) headers.Cookie = cookie;
      return fetch(origin + '/api/v1/auth/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers, body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
    },
  };
}

test('T004: autenticación, sesiones y seguridad', { timeout: 45_000 }, async (context) => {
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  delete process.env.APP_ORIGIN;
  delete process.env.SESSION_TTL_SECONDS;
  const database = createDatabasePool();
  const fixturePrefix = 't004-' + randomBytes(8).toString('hex');
  const password = randomBytes(24).toString('hex');
  const users = [];
  let api;
  context.after(async () => {
    try {
      await api?.stop();
      await database.query('DELETE FROM siae_hra.users WHERE id = ANY($1::uuid[])', [users.map(user => user.id)]);
    } finally {
      await database.end();
    }
  });

  for (const role of ['ADMIN_TI', 'MEDICO', 'ENFERMERIA']) {
    const { rows: [user] } = await database.query(`
      INSERT INTO siae_hra.users (username, password_hash, role)
      VALUES ($1, $2, $3) RETURNING id, username, role
    `, [fixturePrefix + '-' + role.toLowerCase(), await hashPassword(password), role]);
    users.push(user);
  }

  api = await start();
  const admin = users[0];
  const credentials = { username: admin.username, password };
  let adminCookie;
  let adminTokenHash;

  await context.test('credenciales incorrectas y falta de sesión devuelven 401 genéricos', async () => {
    const noSession = await api.request('me');
    assert.equal(noSession.status, 401);
    for (const body of [
      { ...credentials, password: 'incorrecta-ficticia' },
      { ...credentials, username: fixturePrefix + '-inexistente' },
    ]) {
      const response = await api.request('login', { body });
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), { error: 'Usuario o contraseña incorrectos.' });
      assert.equal(response.headers.get('set-cookie'), null);
    }
    assert.equal((await api.request('logout', { body: {} })).status, 401);
  });

  await context.test('los tres roles autentican, con Argon2id y cookie opaca', async () => {
    const stored = await database.query('SELECT password_hash FROM siae_hra.users WHERE id = ANY($1::uuid[])', [users.map(user => user.id)]);
    const hashes = stored.rows.map(row => row.password_hash);
    assert.equal(hashes.length, 3);
    assert.equal(new Set(hashes).size, 3);
    assert.ok(hashes.every(hash => hash.startsWith('$argon2id$') && !hash.includes(password)));
    for (const user of users) {
      const response = await api.request('login', { body: { username: user.username, password } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const header = response.headers.get('set-cookie') ?? '';
      assert.ok(/siae_session=[A-Za-z0-9_-]{43}; /i.test(header));
      assert.ok(/; HttpOnly/i.test(header));
      assert.ok(/; SameSite=Strict/i.test(header));
      assert.ok(/; Max-Age=28800/i.test(header));
      assert.ok(!/; Secure/i.test(header));
      assert.deepEqual(await response.json(), { user });
      if (user.role === 'ADMIN_TI') {
        adminCookie = header.split(';', 1)[0];
        const raw = adminCookie.slice('siae_session='.length);
        adminTokenHash = createHmac('sha256', Buffer.from(process.env.SESSION_SECRET, 'hex'))
          .update('session:' + raw).digest('hex');
        const { rows: [session] } = await database.query(
          'SELECT token_hash FROM siae_hra.sessions WHERE user_id = $1', [user.id],
        );
        assert.ok(session.token_hash === adminTokenHash && session.token_hash !== raw);
      }
    }
  });

  await context.test('persiste tras reiniciar Express y revoca el token anterior al cerrar sesión', async () => {
    await api.stop();
    api = await start();
    const active = await api.request('me', { cookie: adminCookie });
    assert.equal(active.status, 200);
    assert.deepEqual(await active.json(), { user: admin });

    for (const from of [null, 'https://origen-ficticio.example']) {
      const rejected = await api.request('logout', { body: {}, cookie: adminCookie, from });
      assert.equal(rejected.status, 403);
    }
    assert.equal((await api.request('me', { cookie: adminCookie })).status, 200);
    const logout = await api.request('logout', { body: {}, cookie: adminCookie });
    assert.equal(logout.status, 204);
    assert.ok(/siae_session=; .*HttpOnly/i.test(logout.headers.get('set-cookie') ?? ''));
    assert.equal(await logout.text(), '');
    assert.equal((await api.request('me', { cookie: adminCookie })).status, 401);

    const { rows: [session] } = await database.query(
      'SELECT revoked_at FROM siae_hra.sessions WHERE token_hash = $1', [adminTokenHash],
    );
    assert.ok(session.revoked_at instanceof Date);
  });

  await context.test('recuperación simulada no distingue cuentas y Redis limita intentos', async () => {
    for (const username of [admin.username, fixturePrefix + '-desconocido']) {
      const response = await api.request('recovery', { body: { username } });
      assert.equal(response.status, 202);
      assert.deepEqual(await response.json(), { message: 'Solicitud simulada. Contacta al administrador TI.' });
      assert.equal(response.headers.get('set-cookie'), null);
    }
    for (let index = 0; index < 9; index++) {
      const response = await api.request('login', {
        body: { username: fixturePrefix + '-limitado', password: 'incorrecta-ficticia' },
      });
      assert.equal(response.status, index < 8 ? 401 : 429);
      if (index === 8) assert.ok(response.headers.get('retry-after'));
      await response.json();
    }
  });

  await context.test('la sesión expira y HTTPS exige cookie Secure', async () => {
    await api.stop();
    process.env.SESSION_TTL_SECONDS = '2';
    process.env.APP_ORIGIN = 'https://siae-ficticio.example';
    api = await start();
    const response = await api.request('login', { body: credentials, from: process.env.APP_ORIGIN });
    assert.equal(response.status, 200);
    const header = response.headers.get('set-cookie') ?? '';
    assert.ok(/; Secure/i.test(header) && /; Max-Age=2/i.test(header));
    const cookie = header.split(';', 1)[0];
    assert.equal((await api.request('me', { cookie })).status, 200);
    await delay(2200);
    assert.equal((await api.request('me', { cookie })).status, 401);
  });
});

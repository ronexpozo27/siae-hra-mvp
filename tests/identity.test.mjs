import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../dist/backend/server.js';
import { createDatabasePool } from '../dist/backend/infrastructure.js';
import { hashPassword } from '../dist/backend/auth/passwords.js';
import { createIdentityLookup, configuredIdentityLookup } from '../dist/backend/identity/lookup.js';
import { verifik } from '../dist/backend/identity/verifik.js';
import { mbl } from '../dist/backend/identity/mbl.js';

const dni = '00000001';
const aData = {
  documentType: 'DNI', documentNumber: dni, firstName: ' Persona   Ficticia ',
  lastName: 'Ejemplo Principal', dateOfBirth: '12-05-1990', sex: 'M', address: 'Omitir',
};
const bData = {
  numero: dni, nombres: 'Persona Alterna', apellido_paterno: 'Ejemplo',
  apellido_materno: 'Respaldo', fecha_nacimiento: '1991-03-02', sexo: 'Femenino',
};
const aResponse = data => Response.json({ data });
const bResponse = data => Response.json({ success: true, data });

function fixture(answerA, answerB) {
  const calls = [];
  const setup = (provider, answer) => async (url, options) => {
    calls.push(provider);
    assert.equal(options.headers.Authorization, 'Bearer token-ficticio-' + provider);
    assert.equal(options.redirect, 'manual');
    if (provider === 'A') {
      assert.equal(url.searchParams.get('documentType'), 'DNI');
      assert.equal(url.searchParams.get('documentNumber'), dni);
    } else assert.ok(url.pathname.endsWith('/' + dni));
    return answer(options);
  };
  const config = provider => ({ endpoint: new URL('https://proveedor-' + provider + '.example/dni'), token: 'token-ficticio-' + provider, timeout: provider === 'A' ? 15 : 100 });
  return {
    calls,
    lookup: createIdentityLookup(verifik(config('A'), setup('A', answerA)), mbl(config('B'), setup('B', answerB)), true),
  };
}

test('T007: A normaliza sin llamar al respaldo', async () => {
  const { lookup, calls } = fixture(() => aResponse(aData), () => bResponse(bData));
  const result = await lookup(dni);
  assert.deepEqual(calls, ['A']);
  assert.deepEqual(result, { status: 200, body: {
    identity: { dni, names: 'Persona Ficticia', surnames: 'Ejemplo Principal', birthDate: '1990-05-12', sex: 'M' },
    provider: 'A', simulated: true,
  } });
});

test('T007: B responde una vez ante fallos recuperables y su identidad se usa completa', async () => {
  for (const failure of [
    () => new Response('', { status: 429 }),
    () => new Response('', { status: 503 }),
    () => { throw new TypeError('Fallo ficticio de red'); },
    async ({ signal }) => { await delay(100, undefined, { signal }); return aResponse(aData); },
    () => new Response('inválido', { status: 200 }),
    () => aResponse({ ...aData, dateOfBirth: '' }),
    () => aResponse({ ...aData, sex: 'desconocido' }),
    () => aResponse({ ...aData, documentNumber: '00000002' }),
  ]) {
    const { lookup, calls } = fixture(failure, () => bResponse(bData));
    const result = await lookup(dni);
    assert.deepEqual(calls, ['A', 'B']);
    assert.deepEqual(result, { status: 200, body: {
      identity: { dni, names: 'Persona Alterna', surnames: 'Ejemplo Respaldo', birthDate: '1991-03-02', sex: 'F' },
      provider: 'B', simulated: true,
    } });
  }
});

test('T007: DNI inválido, inexistencia definitiva y fallo no recuperable', async () => {
  const { lookup, calls } = fixture(() => Response.json({ code: 'NotFound' }, { status: 404 }), () => bResponse(bData));
  for (const invalid of ['123', 12345678, '0000000a', ' 00000001']) assert.equal((await lookup(invalid)).status, 400);
  assert.deepEqual(calls, []);
  assert.equal((await lookup(dni)).status, 404);
  assert.deepEqual(calls, ['A']);
  const denied = fixture(() => new Response('', { status: 401 }), () => bResponse(bData));
  assert.equal((await denied.lookup(dni)).status, 503);
  assert.deepEqual(denied.calls, ['A']);
});

test('T007: fallo doble e identidades incompletas jamás se combinan', async () => {
  const double = fixture(() => new Response('', { status: 500 }), () => new Response('', { status: 503 }));
  assert.deepEqual(await double.lookup(dni), { status: 503, body: { error: 'Consulta de identidad no disponible.' } });
  const partial = fixture(
    () => aResponse({ ...aData, sex: null }),
    () => bResponse({ ...bData, fecha_nacimiento: '2025-02-30' }),
  );
  assert.deepEqual(await partial.lookup(dni), { status: 502, body: { error: 'No se obtuvo una identidad completa.' } });
  assert.deepEqual(partial.calls, ['A', 'B']);
});

test('T007: el modo real exige autorización y configuraciones válidas', async () => {
  process.env.IDENTITY_MODE = 'real';
  process.env.IDENTITY_REAL_AUTHORIZED = 'false';
  assert.equal((await configuredIdentityLookup()(dni)).status, 503);
  process.env.IDENTITY_REAL_AUTHORIZED = 'true';
  process.env.IDENTITY_A_BASE_URL = 'https://otro.example';
  assert.equal((await configuredIdentityLookup()(dni)).status, 503);
});

test('T007: la consulta integrada exige sesión y evita caché', async context => {
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  delete process.env.APP_ORIGIN;
  delete process.env.SESSION_TTL_SECONDS;
  const { lookup, calls } = fixture(() => aResponse(aData), () => bResponse(bData));
  const pool = createDatabasePool();
  const username = 't007-' + randomBytes(8).toString('hex');
  const password = randomBytes(16).toString('hex');
  const { app, closeDatabase } = createApp(lookup);
  const server = app.listen(0, '127.0.0.1');
  context.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    try { await pool.query('DELETE FROM siae_hra.users WHERE username = $1', [username]); }
    finally { await pool.end(); await closeDatabase(); }
  });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const response = await fetch(origin + '/api/v1/identity/lookup', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ dni }),
  });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(calls, []);
  await response.json();
  await pool.query("INSERT INTO siae_hra.users (username, role, password_hash) VALUES ($1, 'MEDICO', $2)", [username, await hashPassword(password)]);
  const post = (path, body, cookie, source = origin) => fetch(origin + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: source, ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
  const login = await post('/api/v1/auth/login', { username, password });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  await login.json();
  assert.equal((await post('/api/v1/identity/lookup', { dni }, cookie, 'https://origen-ficticio.example')).status, 403);
  assert.equal((await post('/api/v1/identity/lookup', { dni: '0' }, cookie)).status, 400);
  assert.deepEqual(calls, []);
  const found = await post('/api/v1/identity/lookup', { dni }, cookie);
  assert.equal(found.status, 200);
  assert.equal(found.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await found.json()).identity, {
    dni, names: 'Persona Ficticia', surnames: 'Ejemplo Principal', birthDate: '1990-05-12', sex: 'M',
  });
  assert.deepEqual(calls, ['A']);
});

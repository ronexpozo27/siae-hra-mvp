import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { createApp } from '../dist/backend/server.js';
import { createSimulatorClient } from '../dist/backend/services/client.js';
import { createPatientProfiles } from '../dist/backend/patients/profiles.js';
import { createDatabasePool } from '../dist/backend/infrastructure.js';
import { hashPassword } from '../dist/backend/auth/passwords.js';

const profiles = {
  hc: { attentions: [{ date: '2025-01-01', type: 'Control simulado' }] },
  lab: { results: [{ date: '2025-01-01', exam: 'Hemograma simulado', result: 'Resultado ficticio A', status: 'disponible' }] },
  img: { reports: [{ date: '2025-01-01', study: 'Ecografía simulada', report: 'Informe ficticio A' }] },
  insurance: { insurer: 'SIS' },
};

function simulatorStub() {
  const stored = new Map();
  const json = data => Response.json({ simulated: true, ...data });
  return async (url, options) => {
    const [, , , service, resource, id] = url.pathname.split('/');
    const input = options.body ? JSON.parse(options.body) : {};
    const key = service + ':' + input.subjectKey;
    const empty = { available: false, data: null };
    if (resource === 'query') {
      const { available, data, version } = stored.get(key) ?? { ...empty, version: 1 };
      if (service === 'img') {
        const image = { code: 'IMG-SIM-026', dataset: 'breastmnist', asset: 'breastmnist-001.png' };
        return json({ results: input.modalities.map(modality => ({ modality, available, data: available ? { ...data, image } : null, version, simulated: true })) });
      }
      return json({ available, data, version });
    }
    if (options.method === 'POST') {
      const record = { ...input, simulated: true, id: randomUUID(), version: 1 };
      stored.set(key, record);
      return json(record);
    }
    if (!id) return json({ records: [...stored.entries()].filter(([k, row]) => k.startsWith(service + ':') && !row.deleted)
      .map(([, row]) => row) });
    const found = [...stored.entries()].find(([k, row]) => k.startsWith(service + ':') && row.id === id && !row.deleted);
    if (!found) return new Response(null, { status: 404 });
    const row = found[1];
    if (options.method === 'GET') return json(row);
    Object.assign(row, options.method === 'DELETE' ? { ...empty, deleted: true } : input, { version: row.version + 1 });
    return json(row);
  };
}

test('T009: consultas, historial, permisos y CRUD con el contrato REST', { timeout: 45000 }, async context => {
  const live = process.env.T009_LIVE === '1';
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  if (!live) {
    process.env.MOCK_INTERNAL_TOKEN = randomBytes(32).toString('hex');
    process.env.MOCK_HMAC_SECRET = randomBytes(32).toString('hex');
    process.env.MOCK_BASE_URL = 'http://127.0.0.1:3001';
  }
  delete process.env.APP_ORIGIN;
  delete process.env.SESSION_TTL_SECONDS;
  const dni = '00000001';
  const expectedKey = createHmac('sha256', process.env.MOCK_HMAC_SECRET).update(dni).digest('hex');
  let unavailable = false;
  const transport = live ? fetch : simulatorStub();
  const checked = async (url, options) => {
    assert.equal(url.port, '3001');
    assert.equal(url.search, '');
    assert.equal(url.pathname.includes(dni), false);
    assert.equal(options.headers.Authorization, 'Bearer ' + process.env.MOCK_INTERNAL_TOKEN);
    assert.equal(options.cache, 'no-store');
    if (options.body) {
      const body = JSON.parse(options.body);
      assert.equal('dni' in body, false);
      if (url.pathname.endsWith('/query')) assert.deepEqual(body, url.pathname.endsWith('/img/query')
        ? { subjectKey: expectedKey, modalities: ['eco'] } : { subjectKey: expectedKey });
      else if (options.method === 'POST') assert.equal(body.subjectKey, expectedKey);
    }
    return unavailable ? new Response(null, { status: 503 }) : transport(url, options);
  };
  const client = createSimulatorClient(checked);
  const pool = createDatabasePool();
  const database = 'test_services_' + randomBytes(8).toString('hex');
  let created = false;
  let fixtures;
  let server;
  let closeDatabase;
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
    try {
      await stop();
      await fixtures?.end();
      if (created) await pool.query('DROP DATABASE "' + database + '"');
    } finally {
      await pool.end();
    }
  });
  await pool.query('CREATE DATABASE "' + database + '"');
  created = true;
  if (process.env.DATABASE_URL) {
    const url = new URL(process.env.DATABASE_URL);
    url.pathname = '/' + database;
    process.env.DATABASE_URL = url.href;
  } else process.env.POSTGRES_DB = database;
  await promisify(execFile)(process.execPath, ['dist/backend/migrate.js']);
  fixtures = createDatabasePool();
  const password = randomBytes(16).toString('hex');
  const hash = await hashPassword(password);
  await fixtures.query(`
    INSERT INTO siae_hra.patients (dni, names, surnames, birth_date, sex, severity)
    VALUES ($1, 'Paciente', 'Ficticio', '2000-01-01', 'F', 'Leve')
  `, [dni]);

  let origin;
  let cookie;
  async function start() {
    const app = createApp(undefined, createPatientProfiles(checked), client);
    closeDatabase = app.closeDatabase;
    server = app.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  await start();
  async function hit(path, method = 'GET', body, trusted = true) {
    const res = await fetch(origin + '/api/v1' + path, {
      method, signal: AbortSignal.timeout(9000),
      headers: { Origin: trusted ? origin : 'http://example.invalid',
        ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return { code: res.status, body: res.status === 204 ? null : await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  }

  const root = service => '/services/' + service;
  assert.equal((await hit(root('hc') + '/records')).code, 401);
  for (const role of ['ADMIN_TI', 'MEDICO', 'ENFERMERIA']) {
    const username = 'test-' + role.toLowerCase();
    await fixtures.query('INSERT INTO siae_hra.users (username, role, password_hash) VALUES ($1,$2,$3)', [username, role, hash]);
    const login = await hit('/auth/login', 'POST', { username, password });
    assert.equal(login.code, 200);
    cookie = login.cookie;
    for (const service of Object.keys(profiles)) assert.equal((await hit(root(service) + '/records')).code, 200);
  }
  assert.equal((await hit(root('hc') + '/query', 'POST', { dni }, false)).code, 403);
  assert.equal((await hit(root('hc') + '/query', 'POST', { dni: 'abc' })).code, 400);
  assert.equal((await hit(root('hc') + '/query?dni=' + dni, 'POST', { dni })).code, 400);
  assert.equal((await hit(root('lab') + '/records', 'POST', { dni, available: true, data: profiles.hc })).code, 400);

  const ids = {};
  for (const [service, data] of Object.entries(profiles)) {
    const base = root(service);
    const added = await hit(base + '/records', 'POST', { dni, available: true, data, ...(service === 'img' ? { modality: 'eco' } : {}) });
    assert.equal(added.code, 201);
    assert.equal(added.body.simulated, true);
    assert.equal(added.body.dni, dni);
    assert.equal('subjectKey' in added.body, false);
    ids[service] = added.body.id;
    assert.ok((await hit(base + '/records')).body.records.some(row => row.id === added.body.id));
    assert.deepEqual((await hit(base + '/records/' + added.body.id)).body, added.body);
    const query = service === 'img' ? { dni, modalities: ['eco'] } : { dni };
    const first = await hit(base + '/query', 'POST', query);
    if (service === 'img') {
      for (const body of [{ dni }, { dni, modalities: [] }, { dni, modalities: ['bad'] }]) {
        assert.equal((await hit(base + '/query', 'POST', body)).code, 400);
      }
      assert.deepEqual(first.body.results[0].data.reports, data.reports);
      assert.equal(first.body.results[0].data.image.dataset, 'breastmnist');
      assert.equal(first.body.results[0].modality, 'eco');
      assert.equal('subjectKey' in first.body.results[0], false);
    } else assert.deepEqual(first.body, { available: true, data, simulated: true, version: added.body.version, patient: 'Paciente Ficticio' });
    assert.deepEqual((await hit(base + '/query', 'POST', query)).body, first.body);
  }
  const insurancePath = root('insurance') + '/records/' + ids.insurance;
  const changed = await hit(insurancePath, 'PATCH', { available: true, data: { insurer: 'Pacífico' } });
  assert.equal(changed.body.version, 2);
  const patientPreview = await hit('/patients/preview', 'POST', { dni });
  assert.deepEqual(patientPreview.body.profiles.insurance.data, { insurer: 'Pacífico' });
  assert.deepEqual(patientPreview.body.profiles.hc.data, profiles.hc);
  assert.equal((await hit(root('img') + '/records/' + ids.img, 'DELETE')).body.available, false);
  assert.equal((await hit(root('img') + '/records/' + ids.img)).code, 404);
  for (let attempt = 0; attempt < 2; attempt++) {
    const empty = await hit(root('img') + '/query', 'POST', { dni, modalities: ['eco'] });
    assert.equal(empty.code, 200);
    assert.equal(empty.body.results[0].available, false);
  }

  const hc = root('hc');
  const hits = await Promise.all(Array.from({ length: 11 }, () => hit(hc + '/query', 'POST', { dni })));
  assert.ok(hits.every(result => result.code === 200));
  unavailable = true;
  const outage = await hit(hc + '/query', 'POST', { dni });
  assert.equal(outage.code, 503);
  assert.equal('available' in outage.body, false);
  unavailable = false;
  const recent = await hit(hc + '/consultations?limit=10');
  assert.equal(recent.body.consultations.length, 10);
  assert.equal(recent.body.consultations[0].outcome, 'Error de integración');
  assert.equal((await hit(root('lab') + '/consultations')).body.consultations.length, 2);
  assert.equal((await fixtures.query("SELECT count(*)::int n FROM siae_hra.consultations WHERE service = 'hc'")).rows[0].n, 10);
  const firstHistory = hc + '/consultations/' + recent.body.consultations[0].id;
  assert.equal((await hit(firstHistory)).body.consultation.dni, dni);
  assert.equal((await hit(firstHistory, 'PATCH', { outcome: 'No disponible' })).body.consultation.outcome, 'No disponible');
  assert.equal((await hit(firstHistory, 'DELETE')).code, 204);
  assert.equal((await hit(firstHistory)).code, 404);

  await stop();
  await start();
  assert.equal((await hit(hc + '/consultations')).body.consultations.length, 9);
  assert.deepEqual((await hit(insurancePath)).body.data, { insurer: 'Pacífico' });
});

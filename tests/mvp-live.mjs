import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify, parseEnv } from 'node:util';
import { Pool } from 'pg';
import { createClient } from 'redis';
import { startChrome, waitFor } from './chrome.mjs';

const root = process.cwd();
const simulator = resolve(root, '../siae-hra-apis');
const command = promisify(execFile);
function compose(cwd, ...args) {
  const overrides = { ...process.env };
  if (cwd === simulator) {
    // Compose prioriza el entorno del proceso sobre el .env de su propio proyecto.
    for (const name of ['POSTGRES_DB', 'POSTGRES_USER', 'POSTGRES_PASSWORD', 'POSTGRES_PORT']) delete overrides[name];
  }
  return command('docker', ['compose', ...args], { cwd, env: overrides, timeout: 90000 });
}
const origins = { app: 'http://127.0.0.1:3000', mock: 'http://127.0.0.1:3001' };
const processBase = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(IDENTITY_|BOOTSTRAP_|SESSION_|MOCK_|APP_ORIGIN$|REDIS_URL$)/i.test(key),
));
const env = {
  ...processBase, NODE_ENV: 'development', APP_ORIGIN: origins.app, IDENTITY_MODE: 'stub',
  IDENTITY_REAL_AUTHORIZED: 'false', SESSION_SECRET: randomBytes(32).toString('hex'), SESSION_TTL_SECONDS: '3600',
  MOCK_BASE_URL: origins.mock, MOCK_INTERNAL_TOKEN: randomBytes(32).toString('hex'),
  MOCK_HMAC_SECRET: randomBytes(32).toString('hex'),
  REDIS_URL: 'redis://127.0.0.1:' + (process.env.REDIS_PORT ?? '16379') + '/14',
};
const password = randomBytes(20).toString('hex');
const dni = '00000001';
const servers = new Map();
const databases = [];

async function temporaryDatabase(cwd, config, defaults, childEnv) {
  const database = 'mvp_validation_' + randomBytes(8).toString('hex');
  const settings = {
    host: '127.0.0.1', port: Number(config.POSTGRES_PORT ?? defaults.port),
    user: config.POSTGRES_USER ?? defaults.name, password: config.POSTGRES_PASSWORD,
  };
  const pool = new Pool({ ...settings, database: config.POSTGRES_DB ?? defaults.name, connectionTimeoutMillis: 4000 });
  pool.on('error', () => undefined); // El reinicio puede cerrar la conexión ociosa antes de la limpieza.
  try {
    await pool.query('CREATE DATABASE "' + database + '"');
    databases.push({ pool, database });
    return { ...childEnv, DATABASE_URL: '', POSTGRES_DB: database, POSTGRES_USER: settings.user,
      POSTGRES_PORT: String(settings.port), POSTGRES_PASSWORD: settings.password ?? '' };
  } catch (error) {
    await pool.end();
    throw new Error('No se pudo crear la base de validación en ' + cwd, { cause: error });
  }
}

async function node(cwd, script, processEnv) {
  await command(process.execPath, [script], { cwd, env: processEnv, timeout: 25000 });
}

async function start(label, cwd, script, processEnv) {
  const port = label === 'app' ? '3000' : '3001';
  const child = spawn(process.execPath, [script], {
    cwd, env: { ...processEnv, PORT: port, HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
  });
  servers.set(label, child);
  await new Promise((ready, fail) => {
    const timer = setTimeout(() => fail(new Error('Arranque de ' + label)), 10000);
    const stopped = () => { clearTimeout(timer); fail(new Error('No arrancó ' + label + ' en ' + port)); };
    child.once('exit', stopped);
    child.once('error', stopped);
    child.stdout.on('data', chunk => {
      if (chunk.toString().includes(port)) { clearTimeout(timer); ready(); }
    });
  });
  const health = await fetch(origins[label] + '/healthz', { signal: AbortSignal.timeout(4000) });
  assert.equal(health.status, 200);
}

async function stop(label) {
  const child = servers.get(label);
  if (!child || child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  const exited = once(child, 'exit');
  child.kill();
  await exited;
}

async function hit(path, expected, { method = 'GET', cookie, data, key, origin = origins.app } = {}) {
  const response = await fetch(origins.app + '/api/v1' + path, {
    method, headers: {
      Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(12000),
  });
  assert.equal(response.status, expected, method + ' ' + path);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return { body: expected === 204 ? null : await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

async function redisState(keys) {
  const redis = createClient({ url: env.REDIS_URL, socket: { reconnectStrategy: false, connectTimeout: 3000 } });
  redis.on('error', () => undefined);
  try {
    await redis.connect();
    return { pong: await redis.ping(), ttl: await redis.ttl(keys.rate), revoked: await redis.get(keys.revoked) };
  } finally {
    if (redis.isOpen) redis.destroy();
  }
}

async function visualCheck(username) {
  const prototype = await readFile(resolve(root, 'specs/SIAE-HRA-admin.html'), 'utf8');
  const css = /<style>([\s\S]*?)<\/style>/.exec(prototype)?.[1];
  assert.ok(css);
  const comparison = '<style>' + css + '</style><header>Referencia</header><div class="layout"><aside></aside>'
    + '<main><div class="panel"><button>Acción</button><table><thead><tr><th>Campo</th></tr></thead></table></div></main></div>';
  const chrome = await startChrome();
  try {
    await chrome.send('Page.navigate', { url: origins.app + '/login' });
    await waitFor(() => chrome.evaluate('Boolean(document.querySelector("#password"))'), 'formulario real de acceso');
    await chrome.evaluate(`(() => {
      document.querySelector('#user').value = ${JSON.stringify(username)};
      document.querySelector('#password').value = ${JSON.stringify(password)};
      document.querySelector('form').requestSubmit();
    })()`);
    await waitFor(() => chrome.evaluate('location.pathname === "/inicio" && document.querySelectorAll(".sidebar a").length === 11'),
      'panel real con los once módulos');
    await chrome.evaluate(`document.querySelector('.sidebar a[href="/pacientes"]').click()`);
    await waitFor(() => chrome.evaluate('Boolean(document.querySelector("#patient-dni"))'), 'formulario real de pacientes');
    await chrome.evaluate(`new Promise(ready => {
      const frame = document.createElement('iframe');
      frame.id = 'prototype-reference';
      frame.sandbox = 'allow-same-origin';
      frame.style.cssText = 'position:absolute;width:1000px;height:400px;visibility:hidden';
      frame.onload = () => ready(true);
      frame.srcdoc = ${JSON.stringify(comparison)};
      document.body.append(frame);
    })`);
    const differences = await chrome.evaluate(`(() => {
      const prototype = document.querySelector('#prototype-reference').contentDocument;
      const selectors = [
        ['body','body',['backgroundColor','color','fontFamily','fontSize']],
        ['header','header',['backgroundColor','padding']],
        ['.sidebar','aside',['backgroundColor','width','padding']],
        ['.patients-panel','.panel',['backgroundColor','borderRadius','padding']],
        ['.patients-panel button','.panel button',['backgroundColor','borderRadius','padding']],
      ];
      return selectors.flatMap(([actual, reference, keys]) => keys.filter(key =>
        getComputedStyle(document.querySelector(actual))[key] !== prototype.defaultView.getComputedStyle(prototype.querySelector(reference))[key]
      ).map(key => actual + ' ' + key));
    })()`);
    assert.deepEqual(differences, []);
    await chrome.evaluate('document.querySelector("#prototype-reference").remove()');
    await chrome.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    assert.equal(await chrome.evaluate('document.documentElement.scrollWidth === innerWidth'), true);
  } finally {
    await chrome.close();
  }
}

async function validate(applicationEnv, simulatorEnv) {
  const adminName = 'mvp-admin-' + randomBytes(6).toString('hex');
  const login = async username => (await hit('/auth/login', 200, { method: 'POST', data: { username, password } })).cookie;
  const post = (path, status, cookie, data, key) => hit(path, status, { method: 'POST', cookie, data, key });
  await node(root, 'dist/backend/auth/bootstrap.js', {
    ...applicationEnv, BOOTSTRAP_ADMIN_USERNAME: adminName, BOOTSTRAP_ADMIN_PASSWORD: password,
  });
  await start('mock', simulator, 'dist/server.js', simulatorEnv);
  await start('app', root, 'dist/backend/server.js', applicationEnv);
  assert.equal((await fetch(origins.app + '/readyz')).status, 200);
  const admin = await login(adminName);
  const doctorName = 'mvp-medico';
  const nurseName = 'mvp-enfermeria';
  for (const [username, role] of [[doctorName, 'MEDICO'], [nurseName, 'ENFERMERIA']]) {
    await post('/users', 201, admin, { username, displayName: 'Cuenta ficticia', role, password });
  }
  const doctor = await login(doctorName);
  const nurse = await login(nurseName);
  const modules = ['home', 'users', 'patients', 'hc', 'lab', 'img', 'insurance', 'prescriptions', 'orders', 'pharmacy', 'audit'];
  for (const [cookie, denied] of [[admin, []], [doctor, ['users', 'audit']], [nurse, ['users', 'orders', 'audit']]]) {
    for (const module of modules) await post('/navigation/' + module, denied.includes(module) ? 403 : 204, cookie);
  }
  await hit('/audit', 401);
  await hit('/audit', 403, { cookie: doctor });
  await hit('/audit', 403, { cookie: nurse });
  await hit('/patients', 403, { method: 'POST', cookie: doctor, data: {}, origin: 'https://ejemplo.invalid' });
  const preview = (await post('/patients/preview', 200, nurse, { dni })).body;
  assert.equal(preview.identity.simulated, true);
  const patient = (await post('/patients', 201, nurse, {
    ...preview.identity.identity, identityProof: preview.identity.proof, severity: 'Medio',
  })).body.patient;
  assert.equal(patient.identitySource, 'stub');
  assert.equal(patient.verifiedAt, null);
  console.log('Usuarios, pacientes, matriz de los once módulos y CSRF comprobados.');

  const profiles = {
    hc: { attentions: [{ date: '2025-01-01', type: 'Control simulado' }] },
    lab: { results: [{ date: '2025-01-01', exam: 'Hemograma simulado', result: 'Resultado ficticio A', status: 'disponible' }] },
    img: { reports: [{ date: '2025-01-01', study: 'Ecografía simulada', report: 'Informe ficticio A' }] },
    insurance: { insurer: 'SIS' },
  };
  // El autocompletado ya consultó HC y Seguros. Si se generaron, edita su perfil existente.
  for (const [service, data] of Object.entries(profiles)) {
    const base = '/services/' + service;
    const { records } = (await hit(base + '/records', 200, { cookie: doctor })).body;
    const found = records.find(record => record.dni === dni);
    if (found) await hit(base + '/records/' + found.id, 200, { method: 'PATCH', cookie: doctor, data: { available: true, data } });
    else await post(base + '/records', 201, doctor, { dni, available: true, data, ...(service === 'img' ? { modality: 'eco' } : {}) });
    const request = service === 'img' ? { dni, modalities: ['eco'] } : { dni };
    const first = (await post(base + '/query', 200, nurse, request)).body;
    assert.equal(first.simulated, true);
    if (service === 'img') assert.deepEqual(first.results[0].data.reports, data.reports);
    else assert.deepEqual(first.data, data);
    assert.deepEqual((await post(base + '/query', 200, nurse, request)).body, first);
  }
  const recipeBase = '/prescriptions';
  const recipe = (await post(recipeBase, 201, nurse, {
    dni, prescriber: 'Responsable ficticio', medication: 'Producto ficticio', instructions: 'Instrucción de demostración',
  })).body.prescription;
  await hit(recipeBase + '/' + recipe.id, 200, { method: 'PATCH', cookie: doctor, data: { instructions: 'Edición ficticia' } });
  const orders = [];
  for (const destination of ['lab', 'blood', 'img', 'pharmacy']) {
    const form = { dni, destination, detail: 'Orden ficticia', priority: 'Normal' };
    const key = randomUUID();
    const sent = (await post('/orders', 201, doctor, form, key)).body.order;
    assert.equal((await post('/orders', 200, doctor, form, key)).body.order.externalId, sent.externalId);
    orders.push(sent);
  }
  await hit('/orders/' + orders[0].id, 200, { method: 'PATCH', cookie: doctor, data: { status: 'atendida' } });
  const pharmacy = { dni, section: 'Observación', room: 'Sala ficticia', bed: 'F-01', medication: 'Producto ficticio', quantity: 2,
    reference: 'Referencia ficticia', priority: 'Normal', notes: 'Valor ficticio para revisión' };
  await stop('mock');
  await post('/services/lab/query', 503, doctor, { dni });
  const key = randomUUID();
  const queued = (await post('/pharmacy-requests', 503, nurse, pharmacy, key)).body.request;
  assert.equal(queued.externalId, null);
  assert.equal(queued.syncFailed, true);
  await visualCheck(adminName);
  console.log('Comparación en Chrome de paleta, tipografía, panel, botones, navegación y vista móvil aprobada.');

  const revokedCookie = (await post('/auth/login', 200, nurse, { username: nurseName, password })).cookie;
  await post('/auth/logout', 204, revokedCookie, {});
  const hmac = value => createHmac('sha256', Buffer.from(env.SESSION_SECRET, 'hex')).update(value).digest('hex');
  const redisKeys = { rate: 'siae:auth:rate:' + hmac('login:account:' + nurseName),
    revoked: 'siae:auth:revoked:' + hmac('session:' + revokedCookie.split('=')[1]) };
  const cached = await redisState(redisKeys);
  assert.equal(cached.pong, 'PONG');
  assert.ok(cached.ttl > 0);
  assert.equal(cached.revoked, '1');
  await Promise.all([stop('app'), stop('mock')]);
  await Promise.all([compose(root, 'restart', 'postgres', 'redis'), compose(simulator, 'restart', 'postgres')]);
  await Promise.all([compose(root, 'up', '-d', '--wait'), compose(simulator, 'up', '-d', '--wait')]);
  await Promise.all([start('app', root, 'dist/backend/server.js', applicationEnv), start('mock', simulator, 'dist/server.js', simulatorEnv)]);
  assert.equal((await fetch(origins.app + '/readyz')).status, 200);
  assert.deepEqual(await redisState(redisKeys), { pong: 'PONG', ttl: -2, revoked: null });
  await hit('/auth/me', 401, { cookie: revokedCookie });
  await hit('/auth/me', 200, { cookie: admin });
  await hit('/auth/me', 401, { cookie: nurse });
  const nurseAgain = await login(nurseName);
  const requested = (await post('/pharmacy-requests/' + queued.id + '/retry', 200, nurseAgain, {})).body.request;
  assert.ok(requested.externalId);
  assert.equal((await post('/pharmacy-requests', 200, nurseAgain, pharmacy, key)).body.request.externalId, requested.externalId);
  const updated = (await hit('/pharmacy-requests/' + queued.id, 200, {
    method: 'PATCH', cookie: nurseAgain, data: { quantity: 4, status: 'atendida' },
  })).body.request;
  const remote = (await post('/services/pharmacy/query', 200, nurseAgain, { dni })).body;
  assert.equal(remote.records.length, 1);
  assert.equal(remote.records[0].id, updated.externalId);
  assert.equal(remote.records[0].quantity, 4);
  assert.deepEqual(remote.pending, []);
  for (const [service, data] of Object.entries(profiles)) {
    const request = service === 'img' ? { dni, modalities: ['eco'] } : { dni };
    const response = (await post('/services/' + service + '/query', 200, nurseAgain, request)).body;
    if (service === 'img') assert.deepEqual(response.results[0].data.reports, data.reports);
    else assert.deepEqual(response.data, data);
  }
  const revived = (await hit('/patients/' + patient.id, 200, { cookie: nurseAgain })).body.patient;
  assert.deepEqual(revived.profiles.hc.data, profiles.hc);
  assert.deepEqual(revived.profiles.insurance.data, profiles.insurance);
  assert.equal((await hit(recipeBase + '/' + recipe.id, 200, { cookie: doctor })).body.prescription.instructions, 'Edición ficticia');
  assert.equal((await hit('/orders/' + orders[0].id, 200, { cookie: doctor })).body.order.status, 'atendida');
  const mockOrder = await fetch(origins.mock + '/mock/v1/orders/' + orders[0].externalId, {
    headers: { Authorization: 'Bearer ' + env.MOCK_INTERNAL_TOKEN },
  });
  assert.equal((await mockOrder.json()).status, 'atendida');
  const audit = (await post('/audit/search', 200, admin, { limit: 100 })).body.events;
  for (const role of ['ADMIN_TI', 'MEDICO', 'ENFERMERIA']) assert.ok(audit.some(event => event.role === role));
  assert.ok(audit.some(event => event.module === 'lab' && event.outcome === 'integration_error'));
  const auditText = JSON.stringify(audit);
  for (const secret of [dni, password, env.SESSION_SECRET, env.MOCK_INTERNAL_TOKEN, env.MOCK_HMAC_SECRET, pharmacy.notes]) {
    assert.ok(!auditText.includes(secret), 'Dato sensible en auditoría');
  }
  await hit(recipeBase + '/' + recipe.id, 204, { method: 'DELETE', cookie: doctor });
  await hit('/orders/' + orders[0].id, 204, { method: 'DELETE', cookie: doctor });
  await hit('/pharmacy-requests/' + requested.id, 204, { method: 'DELETE', cookie: nurseAgain });
  assert.deepEqual((await post('/services/pharmacy/query', 200, nurseAgain, { dni })).body.records, []);
  for (const cookie of [doctor, nurseAgain, admin]) {
    await post('/auth/logout', 204, cookie, {});
    await hit('/auth/me', 401, { cookie });
  }
  console.log('Seis servicios REST, persistencia tras reinicios, Redis, reintentos, CRUD y auditoría comprobados.');
}

async function main() {
  const mockConfig = parseEnv(await readFile(resolve(simulator, '.env'), 'utf8'));
  await Promise.all([compose(root, 'up', '-d', '--wait'), compose(simulator, 'up', '-d', '--wait')]);
  const applicationEnv = await temporaryDatabase(root, process.env, { name: 'siae_hra', port: 15432 }, env);
  const simulatorEnv = await temporaryDatabase(simulator, mockConfig, { name: 'siae_hra_apis', port: 25432 },
    { ...processBase, NODE_ENV: 'development', MOCK_INTERNAL_TOKEN: env.MOCK_INTERNAL_TOKEN });
  await Promise.all([node(root, 'dist/backend/migrate.js', applicationEnv), node(simulator, 'dist/migrate.js', simulatorEnv)]);
  await validate(applicationEnv, simulatorEnv);
}

try {
  await main();
} finally {
  await Promise.all([stop('app'), stop('mock')]);
  for (const { pool, database } of databases) {
    try { await pool.query('DROP DATABASE "' + database + '"'); }
    finally { await pool.end(); }
  }
}

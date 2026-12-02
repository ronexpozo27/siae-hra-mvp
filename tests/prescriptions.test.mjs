import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApp } from '../dist/backend/server.js';
import { createDatabasePool } from '../dist/backend/infrastructure.js';
import { hashPassword } from '../dist/backend/auth/passwords.js';

test('T010: CRUD de recetas simuladas, RBAC e integridad con pacientes', { timeout: 15000 }, async context => {
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  delete process.env.APP_ORIGIN;
  const { app, closeDatabase } = createApp();
  const pool = createDatabasePool();
  const server = app.listen(0, '127.0.0.1');
  const users = [];
  const patients = [];
  context.after(async () => {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    try {
      await pool.query('DELETE FROM siae_hra.prescriptions WHERE registered_by = ANY($1::uuid[])', [users]);
      await pool.query('DELETE FROM siae_hra.patients WHERE id = ANY($1::uuid[])', [patients.map(patient => patient.id)]);
      await pool.query('DELETE FROM siae_hra.users WHERE id = ANY($1::uuid[])', [users]);
    } finally {
      await pool.end();
      await closeDatabase();
    }
  });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const base = '/prescriptions';
  const suffix = randomBytes(8).toString('hex');
  async function request(path, method = 'GET', cookie, input, trusted = true) {
    const res = await fetch(origin + '/api/v1' + path, {
      method, headers: {
        Origin: trusted ? origin : 'https://example.invalid',
        ...(cookie ? { Cookie: cookie } : {}), ...(input ? { 'Content-Type': 'application/json' } : {}),
      },
      body: input ? JSON.stringify(input) : undefined, signal: AbortSignal.timeout(8000),
    });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return { status: res.status, body: res.status === 204 ? null : await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  }

  for (let i = 0; i < 3; i++) {
    const dni = '0' + String(randomInt(10000000)).padStart(7, '0');
    const { rows: [patient] } = await pool.query(`
      INSERT INTO siae_hra.patients (dni, names, surnames, birth_date, sex, severity)
      VALUES ($1, 'Paciente', 'Ficticio', '2000-01-01', 'F', 'Leve') RETURNING id, dni
    `, [dni]);
    patients.push(patient);
  }
  const [first, second, concurrent] = patients;
  const missing = await pool.query(`
    SELECT dni FROM (VALUES ('00000000'), ('00000001'), ('00000002'), ('00000003')) candidate(dni)
    WHERE NOT EXISTS (SELECT 1 FROM siae_hra.patients p WHERE p.dni = candidate.dni) LIMIT 1
  `);
  const missingDni = missing.rows[0].dni;
  const entry = { dni: first.dni, prescriber: 'Prescriptor ficticio', medication: 'Producto ficticio ' + suffix, instructions: 'Indicaciones de demostración' };
  assert.equal((await request(base)).status, 401);
  assert.equal((await request(base, 'POST', undefined, entry)).status, 401);
  const password = randomBytes(16).toString('hex');
  const hash = await hashPassword(password);
  let cookie;
  let recipe;
  for (const role of ['ADMIN_TI', 'MEDICO', 'ENFERMERIA']) {
    const username = 't010-' + role.toLowerCase() + '-' + suffix;
    const { rows: [user] } = await pool.query(
      'INSERT INTO siae_hra.users (username, role, password_hash) VALUES ($1,$2,$3) RETURNING id', [username, role, hash],
    );
    users.push(user.id);
    cookie = (await request('/auth/login', 'POST', undefined, { username, password })).cookie;
    assert.ok(cookie);
    assert.equal((await request(base, 'GET', cookie)).status, 200);
    const lookup = await request(base + '/patient-lookup', 'POST', cookie, { dni: first.dni });
    assert.deepEqual(lookup.body.patient, { dni: first.dni, name: 'Paciente Ficticio' });
    const added = await request(base, 'POST', cookie, entry);
    assert.equal(added.status, 201);
    recipe = added.body.prescription;
    assert.equal(recipe.registeredBy, username);
    assert.equal(recipe.simulated, true);
  }

  assert.equal((await request(base, 'POST', cookie, entry, false)).status, 403);
  assert.equal((await request(base + '?dni=' + first.dni, 'GET', cookie)).status, 400);
  assert.equal((await request(base + '/patient-lookup', 'POST', cookie, { dni: missingDni })).status, 404);
  assert.equal((await request(base, 'POST', cookie, { ...entry, dni: missingDni })).status, 404);
  assert.equal((await request(base, 'POST', cookie, { ...entry, dni: '123' })).status, 400);
  assert.equal((await request(base, 'POST', cookie, { ...entry, instructions: '  ' })).status, 400);
  assert.equal((await request(base + '/search', 'POST', cookie, { from: '2025-02-30' })).status, 400);
  assert.equal((await request(base + '/search', 'POST', cookie, { from: '2025-01-02', to: '2025-01-01' })).status, 400);
  const path = base + '/' + recipe.id;
  assert.deepEqual((await request(path, 'GET', cookie)).body.prescription, recipe);
  const date = new Date(new Date(recipe.createdAt).getTime() - 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const filtered = await request(base + '/search', 'POST', cookie, { q: suffix, from: date, to: date });
  assert.equal(filtered.body.prescriptions.length, 3);
  assert.deepEqual((await request(base + '/search', 'POST', cookie, { q: suffix, to: '2000-01-01' })).body.prescriptions, []);
  assert.equal((await request(path, 'PATCH', cookie, { dni: missingDni })).status, 404);
  const edited = await request(path, 'PATCH', cookie, { dni: second.dni, instructions: 'Demostración actualizada' });
  assert.equal(edited.body.prescription.dni, second.dni);
  assert.equal(edited.body.prescription.instructions, 'Demostración actualizada');
  assert.equal(edited.body.prescription.medication, entry.medication);
  assert.equal((await request('/patients/' + second.id, 'DELETE', cookie)).status, 409);
  await assert.rejects(pool.query('DELETE FROM siae_hra.patients WHERE id = $1', [second.id]), { code: '23503' });
  await assert.rejects(pool.query(`
    INSERT INTO siae_hra.prescriptions (patient_id, registered_by, prescriber, medication, instructions)
    VALUES ($1, $2, 'Ficticio', 'Ficticio', 'Ficticio')
  `, [randomUUID(), users[0]]), { code: '23503' });
  assert.equal((await request(path, 'DELETE', cookie)).status, 204);
  assert.equal((await request(path, 'GET', cookie)).status, 404);
  assert.equal((await request('/patients/' + second.id, 'DELETE', cookie)).status, 204);
  assert.equal((await request(base, 'POST', cookie, { ...entry, dni: second.dni })).status, 404);

  const [created, deleted] = await Promise.all([
    request(base, 'POST', cookie, { ...entry, dni: concurrent.dni }),
    request('/patients/' + concurrent.id, 'DELETE', cookie),
  ]);
  assert.ok((created.status === 201 && deleted.status === 409) || (created.status === 404 && deleted.status === 204));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDatabasePool } from '../dist/backend/infrastructure.js';
import { dashboardSummary } from '../dist/backend/dashboard/summary.js';

test('Resumen administrativo: totales reales, altas sin duplicados y fallos parciales', async () => {
  const pool = createDatabasePool();
  const client = await pool.connect();
  const health = async () => 'operational';
  try {
    await client.query('BEGIN');
    const before = await dashboardSummary(client, health);
    assert.ok(before.metrics);
    assert.equal(before.metrics.daily.length, 7);
    assert.equal(before.infrastructure.postgres, 'operational');
    assert.equal(before.infrastructure.redis, 'operational');
    if (process.env.TEST_EMPTY_DASHBOARD === '1') {
      for (const key of ['patients', 'admitted', 'discharged', 'activeUsers']) assert.equal(before.metrics[key], 0);
    }
    const { rows } = await client.query(`
      INSERT INTO siae_hra.patients (dni, names, surnames, birth_date, sex, severity, insurance_at_registration)
      VALUES ('00000993', 'Paciente', 'Ficticio', '2000-01-01', 'F', 'Leve',
              '{"status":"available","data":{"insurer":"SIS Gratuito"}}'),
             ('00000994', 'Paciente', 'Ficticio', '2000-01-01', 'M', 'Medio',
              '{"status":"available","data":{"insurer":"Sin seguro","uninsured":true}}'),
             ('00000995', 'Paciente', 'Ficticio', '2000-01-01', 'M', 'Grave', NULL)
      RETURNING id, dni
    `);
    const id = rows.find(row => row.dni === '00000993').id;
    await client.query("UPDATE siae_hra.patients SET condition = 'En alta' WHERE id = $1", [id]);
    await client.query("UPDATE siae_hra.patients SET condition = 'En alta' WHERE id = $1", [id]);
    const after = await dashboardSummary(client, async () => 'unavailable');
    assert.equal(after.metrics.patients, before.metrics.patients + 3);
    assert.equal(after.metrics.admitted, before.metrics.admitted + 2);
    assert.equal(after.metrics.discharged, before.metrics.discharged + 1);
    for (const key of ['mild', 'moderate', 'severe']) assert.equal(after.metrics.severity[key], before.metrics.severity[key] + 1);
    for (const key of ['insured', 'uninsured', 'unknown']) assert.equal(after.metrics.insurance[key], before.metrics.insurance[key] + 1);
    assert.equal(after.metrics.daily.at(-1).registrations, before.metrics.daily.at(-1).registrations + 3);
    assert.equal(after.metrics.daily.at(-1).discharges, before.metrics.daily.at(-1).discharges + 1);
    assert.equal(after.infrastructure.simulator, 'unavailable');
    assert.ok(!/0000099[345]|Ficticio/.test(JSON.stringify(after)));
    const failed = await dashboardSummary({ query: async () => { throw Error(); } }, async () => { throw Error(); });
    assert.equal(failed.metrics, null);
    assert.equal(failed.infrastructure.postgres, 'error');
    assert.equal(failed.infrastructure.simulator, 'error');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSimulatorClient } from '../dist/backend/services/client.js';

test('T015: autenticación IAM y Bearer independientes para el simulador privado', async () => {
  const audience = 'https://simulador-ficticio.run.app';
  process.env.K_SERVICE = 'siae-hra';
  process.env.MOCK_BASE_URL = audience;
  process.env.MOCK_IAM_AUDIENCE = audience;
  process.env.MOCK_INTERNAL_TOKEN = 'credencial-ficticia';
  process.env.MOCK_HMAC_SECRET = 'a'.repeat(32);
  const profile = { simulated: true, available: false, data: null, version: 1 };
  const tokenFor = aud => 'header.' + Buffer.from(JSON.stringify({ aud, exp: Date.now() / 1000 + 3600 })).toString('base64url') + '.signature';
  let token = tokenFor(audience);
  let metadataCalls = 0;
  let serviceCalls = 0;
  const client = createSimulatorClient(async (url, options) => {
    serviceCalls++;
    assert.equal(url.origin, audience);
    assert.equal(options.headers.Authorization, 'Bearer credencial-ficticia');
    assert.equal(options.headers['X-Serverless-Authorization'], 'Bearer ' + token);
    assert.equal(options.redirect, 'manual');
    return Response.json(profile);
  }, async (url, options) => {
    metadataCalls++;
    assert.equal(url.hostname, 'metadata.google.internal');
    assert.deepEqual([...url.searchParams], [['audience', audience]]);
    assert.deepEqual(options.headers, { 'Metadata-Flavor': 'Google' });
    assert.equal(options.redirect, 'error');
    return new Response(token, { headers: { 'Metadata-Flavor': 'Google' } });
  });
  assert.deepEqual(await Promise.all([client.query('hc', '00000001'), client.query('lab', '00000001')]), [profile, profile]);
  assert.deepEqual(await client.query('img', '00000001'), profile);
  assert.equal(metadataCalls, 1);
  assert.equal(serviceCalls, 3);

  for (const invalid of ['', 'https://otro-ficticio.run.app']) {
    process.env.MOCK_IAM_AUDIENCE = invalid;
    await assert.rejects(client.query('hc', '00000001'), { status: 503 });
  }
  process.env.MOCK_IAM_AUDIENCE = audience;
  token = tokenFor('https://otro-ficticio.run.app');
  let forwarded = false;
  const rejected = createSimulatorClient(async () => {
    forwarded = true;
    return Response.json(profile);
  }, async () => new Response(token, { headers: { 'Metadata-Flavor': 'Google' } }));
  await assert.rejects(rejected.query('hc', '00000001'), { status: 503 });
  assert.equal(forwarded, false);
  assert.equal(serviceCalls, 3);
});

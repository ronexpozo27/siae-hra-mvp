import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiPeruProvider } from '../dist/backend/identity/apiperu.js';
import { createProviderLookup } from '../dist/backend/identity/selection.js';

const dni = '00000001';
const env = { APIPERU_ENABLED: 'true', APIPERU_API_URL: 'https://api.apiperu.dev/dni',
  APIPERU_API_TOKEN: 'token-ficticio', APIPERU_API_TIMEOUT_MS: '10' };
const fixture = { success: true, code: 'found', data: { numero: dni, nombres: 'Cuenta',
  apellido_paterno: 'Ficticia', apellido_materno: 'Prueba', nombre_completo: 'Ficticia Prueba Cuenta', codigo_verificacion: 3 } };
const secondary = { provider: 'apiperu' };
const found = (dni, names) => ({ kind: 'found', identity: { dni, names, surnames: 'Persona Ficticia' } });

test('ApiPeruDev utiliza el POST documentado y valida ausencia, errores e identidad', async () => {
  const provider = apiPeruProvider(env, async (url, request) => {
    assert.equal(url.href, env.APIPERU_API_URL);
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.Authorization, 'Bearer token-ficticio');
    assert.equal(request.headers.Accept, 'application/json');
    assert.equal(request.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(request.body), { dni });
    assert.equal(request.redirect, 'manual');
    return Response.json(fixture);
  });
  assert.deepEqual(await provider(dni), { kind: 'found', identity: {
    dni, names: 'Cuenta', surnames: 'Ficticia Prueba', fullName: 'Ficticia Prueba Cuenta',
  } });
  assert.deepEqual(await provider('inválido'), { kind: 'rejected' });
  assert.equal(apiPeruProvider({ ...env, APIPERU_ENABLED: 'false' }), undefined);
  assert.equal(apiPeruProvider({ ...env, APIPERU_API_URL: 'https://example.invalid/dni' }), undefined);
  for (const [response, kind] of [
    [Response.json({ success: false, code: 'document_not_found', retryable: false }, { status: 404 }), 'not-found'],
    [Response.json({ success: false, code: 'upstream_unavailable', retryable: true }, { status: 503 }), 'transient'],
    [new Response('', { status: 401 }), 'credentials'],
    [new Response('', { status: 429 }), 'transient'],
    [new Response('invalido'), 'incomplete'],
    [Response.json({ ...fixture, data: { ...fixture.data, numero: '00000002' } }), 'incomplete'],
  ]) assert.deepEqual(await apiPeruProvider(env, async () => response)(dni), { kind });
});

test('selección directa, respaldo recuperable y ausencia definitiva', async () => {
  for (const kind of ['timeout', 'connection', 'credits', 'transient', 'not-found', 'credentials', 'incomplete']) {
    const calls = [];
    const traces = [];
    const lookup = createProviderLookup(async () => { calls.push('endpoint'); return { kind }; },
      async () => { calls.push('apiperu'); return found(dni, 'Secundaria'); }, true);
    const result = await lookup(dni, undefined, { provider: 'endpoint', observe: trace => traces.push(trace) });
    const fallback = ['timeout', 'connection', 'credits', 'transient'].includes(kind);
    assert.deepEqual(calls, fallback ? ['endpoint', 'apiperu'] : ['endpoint']);
    assert.equal(result.body.fallback, fallback);
    assert.equal(traces[0].outcome, kind);
    if (fallback) assert.equal(result.body.identity.names, 'Secundaria');
    calls.length = 0;
    assert.equal((await lookup(dni, undefined, secondary)).body.provider, 'apiperu');
    assert.deepEqual(calls, ['apiperu']);
    assert.equal((await lookup(dni, undefined, { provider: 'invalido' })).status, 400);
  }
  const both = createProviderLookup(async () => ({ kind: 'timeout' }), async () => ({ kind: 'credits' }), true);
  assert.equal((await both(dni)).status, 503);
  assert.equal((await createProviderLookup()(dni, undefined, secondary)).status, 503);
});

test('Redis distingue proveedor, deduplica y etiqueta al proveedor real del respaldo', async () => {
  process.env.SESSION_SECRET = 'a'.repeat(64);
  const data = new Map();
  const cache = { get: async key => data.get(key), set: async (key, value) => data.set(key, value) };
  const calls = [];
  const lookup = createProviderLookup(async requested => {
    calls.push('endpoint'); return requested === dni ? found(dni, 'Principal') : { kind: 'timeout' };
  }, async requested => { calls.push('apiperu'); return found(requested, 'Secundaria'); }, false, cache);
  const [one, two] = await Promise.all([lookup(dni), lookup(dni)]);
  assert.deepEqual(one, two);
  assert.equal(one.body.identity.names, 'Principal');
  assert.deepEqual(calls, ['endpoint']);
  assert.equal((await lookup(dni)).body.cached, true);
  assert.equal((await lookup(dni, undefined, secondary)).body.identity.names, 'Secundaria');
  assert.equal((await lookup(dni, undefined, secondary)).body.cached, true);
  const next = '00000002';
  assert.equal((await lookup(next)).body.fallback, true);
  assert.equal((await lookup(next, undefined, secondary)).body.cached, true);
  assert.equal(data.size, 3);
  assert.ok([...data.keys()].every(key => /^siae:identity:v1:(endpoint|apiperu):[a-f0-9]{64}$/.test(key)));
  assert.ok([...data.values()].every(value => !value.includes(dni) && !value.includes(next)));
});

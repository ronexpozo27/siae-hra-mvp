import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endpointProvider } from '../dist/backend/identity/endpoint.js';
import { configuredIdentityLookup, createEndpointLookup } from '../dist/backend/identity/lookup.js';

const env = {
  ENDPOINT_API_URL: 'https://api.endpoint.pe/v1/dni/',
  ENDPOINT_API_TOKEN: 'clave-ficticia',
  ENDPOINT_API_TIMEOUT_MS: '5000',
};
const dni = '00000001';
const fixture = {
  success: true,
  data: {
    dni, nombres: ' Persona  Ficticia ', apellido_paterno: 'Ejemplo', apellido_materno: 'Prueba',
    nombre_completo: 'Persona Ficticia Ejemplo Prueba', ruc: 'dato-no-necesario',
  },
  meta: { fuente: 'RENIEC' },
};

test('Endpoint.pe valida el DNI y devuelve únicamente los nombres consultados', async () => {
  let calls = 0;
  const lookup = endpointProvider(env, async (url, options) => {
    calls++;
    assert.equal(url.href, env.ENDPOINT_API_URL + dni);
    assert.equal(options.method ?? 'GET', 'GET');
    assert.equal(options.headers.Authorization, 'Bearer clave-ficticia');
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json(fixture);
  });
  assert.deepEqual(await lookup('1'), { kind: 'rejected' });
  assert.equal(calls, 0);
  assert.deepEqual(await lookup(dni), {
    kind: 'found', identity: { dni, names: 'Persona Ficticia', surnames: 'Ejemplo Prueba', source: 'RENIEC' },
  });
  assert.equal(calls, 1);
});

test('Endpoint.pe rechaza configuración insegura y distingue ausencia, indisponibilidad y datos incompletos', async () => {
  assert.equal(endpointProvider({ ...env, ENDPOINT_API_URL: 'https://ficticio.invalid/' }), undefined);
  assert.equal(endpointProvider({ ...env, ENDPOINT_API_TOKEN: '' }), undefined);
  assert.equal(endpointProvider({ ...env, ENDPOINT_API_TIMEOUT_MS: '0' }), undefined);
  const cases = [
    [() => Response.json({ success: false, error: 'no_encontrado' }, { status: 404 }), 'not-found'],
    [() => new Response('{}', { status: 402 }), 'credits'],
    [() => new Response('{}', { status: 401 }), 'credentials'],
    [() => new Response(null, { status: 302, headers: { Location: 'https://ficticio.invalid/' } }), 'rejected'],
    [() => new Response('{}', { status: 429 }), 'transient'],
    [() => new Response('{}', { status: 502 }), 'transient'],
    [() => { throw new DOMException('Simulado', 'TimeoutError'); }, 'timeout'],
    [() => { throw new TypeError('Simulado'); }, 'connection'],
    [() => new Response('no es JSON'), 'incomplete'],
    [() => Response.json({ ...fixture, success: false }), 'incomplete'],
    [() => Response.json({ ...fixture, data: { ...fixture.data, dni: '00000002' } }), 'incomplete'],
    [() => Response.json({ ...fixture, data: { ...fixture.data, apellido_materno: '' } }), 'incomplete'],
    [() => Response.json({ ...fixture, meta: {} }), 'incomplete'],
  ];
  for (const [reply, kind] of cases) {
    assert.deepEqual(await endpointProvider(env, reply)(dni), { kind });
  }
});

test('Endpoint.pe comparte consultas simultáneas y exige un entorno privado autorizado para LIVE', async () => {
  let calls = 0;
  const lookup = createEndpointLookup(endpointProvider(env, async () => {
    calls++;
    return Response.json(fixture);
  }));
  const [first, second] = await Promise.all([lookup(dni), lookup(dni)]);
  assert.equal(first.status, 200);
  assert.deepEqual(first, second);
  assert.equal(calls, 1);
  const outcomes = { credentials: 'credenciales', credits: 'créditos', timeout: 'tiempo', connection: 'conectar', 'not-found': 'no encontrado' };
  for (const [kind, message] of Object.entries(outcomes)) {
    const result = await createEndpointLookup(async () => ({ kind }))(dni);
    assert.ok(result.body.error.includes(message));
  }
  Object.assign(process.env, env, { IDENTITY_MODE: 'endpoint-live', IDENTITY_REAL_AUTHORIZED: 'false' });
  assert.equal((await configuredIdentityLookup()(dni)).status, 503);
  Object.assign(process.env, { IDENTITY_REAL_AUTHORIZED: 'true', NODE_ENV: 'production' });
  assert.equal((await configuredIdentityLookup()(dni)).status, 503);
  Object.assign(process.env, { NODE_ENV: 'development', K_SERVICE: 'ficticio' });
  assert.equal((await configuredIdentityLookup()(dni)).status, 503);
});

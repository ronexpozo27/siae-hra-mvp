import { normalizeName, object, queryProvider, validDni, type IdentityNames, type Provider } from './provider';

const endpointUrl = 'https://api.endpoint.pe/v1/dni/';

export type EndpointIdentity = IdentityNames & { source: 'RENIEC' };

export function endpointProvider(environment: NodeJS.ProcessEnv = process.env, fetcher = fetch): Provider<EndpointIdentity> | undefined {
  const token = environment.ENDPOINT_API_TOKEN;
  const timeout = Number(environment.ENDPOINT_API_TIMEOUT_MS ?? '5000');
  if (environment.ENDPOINT_API_URL !== endpointUrl || !token || /\s/.test(token)
    || !Number.isInteger(timeout) || timeout < 1 || timeout > 30000) return;
  const config = { endpoint: new URL(endpointUrl), token, timeout };
  return (dni, deadline) => {
    if (!validDni(dni)) return Promise.resolve({ kind: 'rejected' });
    return queryProvider<EndpointIdentity>(config, new URL(dni, config.endpoint), (status, payload) => {
      const root = object(payload);
      if (status === 404 && root?.success === false && root.error === 'no_encontrado') return { kind: 'not-found' };
      if (status !== 200 || root?.success !== true) return { kind: 'incomplete' };
      const data = object(root.data);
      const metadata = object(root.meta);
      if (data?.dni !== dni || metadata?.fuente !== 'RENIEC') return { kind: 'incomplete' };
      const names = normalizeName(data.nombres);
      const paternal = normalizeName(data.apellido_paterno);
      const maternal = normalizeName(data.apellido_materno);
      const surnames = paternal && maternal ? normalizeName(paternal + ' ' + maternal) : undefined;
      if (!names || !surnames) return { kind: 'incomplete' };
      return { kind: 'found', identity: { dni, names, surnames, source: 'RENIEC' } };
    }, fetcher, {
      http: status => status === 402 ? 'credits' : status === 401 || status === 403 ? 'credentials' : undefined,
      transport: error => error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'connection',
    }, undefined, deadline);
  };
}

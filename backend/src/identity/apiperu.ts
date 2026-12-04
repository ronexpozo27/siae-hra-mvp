import { normalizeName, object, queryProvider, validDni, type IdentityNames, type Provider } from './provider';

const apiUrl = 'https://api.apiperu.dev/dni';

export function apiPeruProvider(environment: NodeJS.ProcessEnv = process.env, fetcher = fetch): Provider<IdentityNames & { fullName?: string }> | undefined {
  const token = environment.APIPERU_API_TOKEN;
  const timeout = Number(environment.APIPERU_API_TIMEOUT_MS ?? '5000');
  if (environment.APIPERU_ENABLED !== 'true' || environment.APIPERU_API_URL !== apiUrl
    || !token || /\s/.test(token) || !Number.isInteger(timeout) || timeout < 1 || timeout > 30000) return;
  const endpoint = new URL(apiUrl);
  return (dni, deadline) => {
    if (!validDni(dni)) return Promise.resolve({ kind: 'rejected' });
    return queryProvider<IdentityNames & { fullName?: string }>({ endpoint, token, timeout }, endpoint, (status, payload) => {
      const root = object(payload);
      if (status === 404 && root?.success === false && root.code === 'document_not_found' && root.retryable === false) {
        return { kind: 'not-found' };
      }
      if (status !== 200 || root?.success !== true || root.code !== 'found') return { kind: 'incomplete' };
      const data = object(root.data);
      const names = normalizeName(data?.nombres);
      const parts = [normalizeName(data?.apellido_paterno), normalizeName(data?.apellido_materno)].filter(Boolean);
      const surnames = normalizeName(parts.join(' '));
      if (data?.numero !== dni || !names || !surnames) return { kind: 'incomplete' };
      const fullName = normalizeName(data.nombre_completo);
      return { kind: 'found', identity: { dni, names, surnames, ...(fullName ? { fullName } : {}) } };
    }, fetcher, {
      http: status => status === 402 ? 'credits' : status === 401 || status === 403 ? 'credentials' : undefined,
      transport: error => error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'connection',
    }, { dni }, deadline);
  };
}

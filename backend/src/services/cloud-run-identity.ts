import { object } from '../identity/provider';

export function cloudRunIdentity(fetcher: typeof fetch) {
  let cached: { audience: string; token: string; expires: number } | undefined;
  let pending: { audience: string; request: Promise<string> } | undefined;
  return async (audience: string): Promise<string> => {
    if (cached?.audience === audience && cached.expires > Date.now() + 60000) return cached.token;
    if (pending?.audience === audience) return pending.request;

    const request = (async () => {
      const endpoint = new URL('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity');
      endpoint.searchParams.set('audience', audience);
      const response = await fetcher(endpoint, {
        headers: { 'Metadata-Flavor': 'Google' }, redirect: 'error', signal: AbortSignal.timeout(2000),
      });
      if (!response.ok || response.headers.get('Metadata-Flavor') !== 'Google') throw new Error('Identidad de Cloud Run no disponible.');
      const token = (await response.text()).trim();
      if (!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(token)) throw new Error('Identidad de Cloud Run inválida.');
      const claims = object(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')));
      const expires = typeof claims?.exp === 'number' ? claims.exp * 1000 : 0;
      if (claims?.aud !== audience || !Number.isFinite(expires) || expires <= Date.now() + 60000) {
        throw new Error('Identidad de Cloud Run inválida.');
      }
      cached = { audience, token, expires };
      return token;
    })();
    pending = { audience, request };
    try {
      return await request;
    } finally {
      if (pending?.request === request) pending = undefined;
    }
  };
}

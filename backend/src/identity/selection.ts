import { createHmac } from 'node:crypto';
import { withRedis } from '../infrastructure';
import { normalizeName, object, validDni, type IdentityNames, type Provider, type Result } from './provider';
import type { LookupSelection } from './lookup';

export type ProviderSelection = 'endpoint' | 'apiperu';
export type ProviderTrace = {
  selected: ProviderSelection; attempted: ProviderSelection;
  outcome: Result['kind']; cached: boolean; fallback: boolean;
};
type Names = IdentityNames & { fullName?: string };
type Answer = { result: Result<Names>; cached: boolean };
type Cache = { get(key: string): Promise<string | null>; set(key: string, value: string): Promise<unknown> };

export function validProvider(value: unknown): value is ProviderSelection {
  return value === 'endpoint' || value === 'apiperu';
}

const redis: Cache = {
  get: key => withRedis(client => client.get(key)),
  set: (key, value) => withRedis(client => client.set(key, value, { EX: 300 })),
};
const recoverable = new Set(['transient', 'credits', 'timeout', 'connection']);
const labels = { endpoint: 'Endpoint.pe', apiperu: 'ApiPeruDev' };
const errors: Record<Exclude<Result['kind'], 'found'>, [number, string]> = {
  'not-found': [404, 'no encontró el DNI.'],
  incomplete: [502, 'devolvió una respuesta de identidad incompleta o inválida.'],
  credentials: [503, 'rechazó las credenciales. Contacta al administrador.'],
  credits: [503, 'no tiene créditos disponibles.'],
  timeout: [504, 'no respondió a tiempo.'],
  connection: [503, 'no está accesible.'],
  transient: [503, 'está temporalmente indisponible.'],
  rejected: [503, 'rechazó la consulta.'],
  unconfigured: [503, 'no está configurado o habilitado.'],
};

async function cacheRead(cache: Cache, key: string, dni: string, signal: AbortSignal): Promise<Result<Names> | undefined> {
  try {
    const raw = await cache.get(key);
    if (signal.aborted || !raw) return;
    const row = object(JSON.parse(raw));
    if (row?.absent === true) return { kind: 'not-found' };
    const names = normalizeName(row?.names);
    const surnames = normalizeName(row?.surnames);
    const fullName = normalizeName(row?.fullName);
    if (names && surnames) return { kind: 'found', identity: { dni, names, surnames, ...(fullName ? { fullName } : {}) } };
  } catch {
    // Redis indisponible: se conserva la consulta autorizada al proveedor.
  }
}

export function createProviderLookup(endpoint?: Provider<Names>, apiperu?: Provider<Names>, simulated = false, cache = redis) {
  const providers = { endpoint, apiperu };
  const pending = new Map<string, Promise<Answer>>();
  const secret = process.env.SESSION_SECRET ?? '';

  async function read(provider: ProviderSelection, dni: string, signal: AbortSignal): Promise<Answer> {
    const request = providers[provider];
    if (!request) return { result: { kind: 'unconfigured' }, cached: false };
    if (signal.aborted) return { result: { kind: 'timeout' }, cached: false };
    const reference = createHmac('sha256', secret).update('identity-cache:' + dni).digest('hex');
    const key = 'siae:identity:v1:' + provider + ':' + reference;
    const existing = pending.get(key);
    if (existing) return existing;
    const useCache = !simulated && /^[0-9a-f]{64}$/i.test(secret);
    const current = (async (): Promise<Answer> => {
      const hit = useCache ? await cacheRead(cache, key, dni, signal) : undefined;
      if (hit) return { result: hit, cached: true };
      if (signal.aborted) return { result: { kind: 'timeout' }, cached: false };
      const result = await request(dni, signal);
      if (useCache && result.kind === 'found' && !signal.aborted) {
        const { names, surnames, fullName } = result.identity;
        await cache.set(key, JSON.stringify({ names, surnames, fullName })).catch(() => undefined);
      } else if (useCache && result.kind === 'not-found' && !signal.aborted) {
        await cache.set(key, JSON.stringify({ absent: true })).catch(() => undefined);
      }
      return { result, cached: false };
    })().finally(() => pending.delete(key));
    pending.set(key, current);
    return current;
  }

  return async (input: unknown, observe?: (provider: 'A' | 'B', outcome: Result['kind']) => void,
    selection?: LookupSelection): Promise<{ status: number; body: object }> => {
    if (!validDni(input)) return { status: 400, body: { error: 'El DNI debe tener ocho dígitos.' } };
    const selected = selection?.provider ?? 'endpoint';
    if (!validProvider(selected)) return { status: 400, body: { error: 'Proveedor inválido.' } };
    const deadline = AbortSignal.timeout(12000);
    const expired = Symbol('timeout');
    let effective = selected;
    async function attempt(provider: ProviderSelection): Promise<Answer> {
      if (deadline.aborted) return { result: { kind: 'timeout' }, cached: false };
      let abort: () => void = () => {};
      const budget = new Promise<typeof expired>(resolve => {
        abort = () => resolve(expired);
        deadline.addEventListener('abort', abort, { once: true });
      });
      let answer: Answer | typeof expired;
      try {
        answer = await Promise.race([read(provider, input as string, deadline), budget]);
      } finally {
        deadline.removeEventListener('abort', abort);
      }
      const value: Answer = answer === expired ? { result: { kind: 'timeout' }, cached: false } : answer;
      if (!selection?.observe) observe?.(provider === 'endpoint' ? 'A' : 'B', value.result.kind);
      selection?.observe?.({ selected, attempted: provider, outcome: value.result.kind, cached: value.cached, fallback: provider !== selected });
      return value;
    }
    let answer = await attempt(selected);
    if (selected === 'endpoint' && apiperu && recoverable.has(answer.result.kind) && !deadline.aborted) {
      effective = 'apiperu';
      answer = await attempt(effective);
    }
    const metadata = { selected, provider: effective, cached: answer.cached, fallback: effective !== selected };
    if (answer.result.kind === 'found') {
      const { dni, names, surnames, fullName } = answer.result.identity;
      return { status: 200, body: { ...metadata, identity: { dni, names, surnames, ...(fullName ? { fullName } : {}) }, simulated } };
    }
    const [status, message] = errors[answer.result.kind];
    return { status, body: { ...metadata, error: labels[effective] + ' ' + message } };
  };
}

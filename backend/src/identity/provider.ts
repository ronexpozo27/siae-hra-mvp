export type IdentityNames = { dni: string; names: string; surnames: string };
export type Identity = IdentityNames & { birthDate: string; sex: 'M' | 'F' };
type Failure = 'not-found' | 'incomplete' | 'transient' | 'rejected' | 'credentials' | 'credits' | 'timeout' | 'connection' | 'unconfigured';
export type Result<T = Identity> = { kind: 'found'; identity: T } | { kind: Failure };
export type Provider<T = Identity> = (dni: string, signal?: AbortSignal) => Promise<Result<T>>;
export type Config = { endpoint: URL; token: string; timeout: number };

export function object(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

export function validDni(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9]{8}$/.test(value);
}

export function normalizeName(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const text = value.trim().normalize('NFC').replace(/\s+/g, ' ');
  if (text.length <= 160 && /\p{L}/u.test(text) && !/[\p{Cc}\d]/u.test(text)
    && !/^(?:null|undefined|not_available|no disponible|n\/a)$/i.test(text)) return text;
}

function birthDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const raw = value.trim();
  const local = /^(\d{2})([-/])(\d{2})\2(\d{4})$/.exec(raw);
  const iso = local ? `${local[4]}-${local[3]}-${local[1]}` : raw;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
  const date = new Date(iso);
  if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso && +date <= Date.now()) return iso;
}

export function normalize(dni: string, received: unknown, given: unknown, family: unknown, date: unknown, sex: unknown): Result {
  const names = normalizeName(given);
  const surnames = normalizeName(family);
  const birth = birthDate(date);
  const normalizedSex = typeof sex === 'string' ? sex.trim().toUpperCase() : '';
  const canonicalSex = ['M', 'MASCULINO'].includes(normalizedSex) ? 'M'
    : ['F', 'FEMENINO'].includes(normalizedSex) ? 'F' : undefined;
  if (received !== dni || !names || !surnames || !birth || !canonicalSex) return { kind: 'incomplete' };
  return { kind: 'found', identity: { dni, names, surnames, birthDate: birth, sex: canonicalSex } };
}

export async function queryProvider<T>(config: Config, url: URL, parse: (status: number, body: unknown) => Result<T>,
  fetcher: typeof fetch, errors?: { http: (status: number) => Failure | undefined; transport: (error: unknown) => Failure },
  body?: object, deadline?: AbortSignal): Promise<Result<T>> {
  try {
    const response = await fetcher(url, {
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers: { Authorization: 'Bearer ' + config.token, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      redirect: 'manual',
      signal: deadline ? AbortSignal.any([deadline, AbortSignal.timeout(config.timeout)]) : AbortSignal.timeout(config.timeout),
    });
    const failure = errors?.http(response.status);
    if (failure) {
      await response.body?.cancel();
      return { kind: failure };
    }
    if (response.status === 429 || response.status >= 500) {
      await response.body?.cancel();
      return { kind: 'transient' };
    }
    if (!response.ok && response.status !== 404) {
      await response.body?.cancel();
      return { kind: 'rejected' };
    }
    try {
      return parse(response.status, await response.json());
    } catch (error) {
      if (error instanceof SyntaxError) return { kind: 'incomplete' };
      return { kind: errors?.transport(error) ?? 'transient' };
    }
  } catch (error) {
    return { kind: errors?.transport(error) ?? 'transient' };
  }
}

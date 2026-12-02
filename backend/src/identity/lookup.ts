import { mbl } from './mbl';
import { validDni, type Config, type Provider, type Result } from './provider';
import { verifik } from './verifik';

type Lookup = { status: number; body: object };
type ObserveProvider = (provider: 'A' | 'B', outcome: Result['kind']) => void;

export function createIdentityLookup(a?: Provider, b?: Provider, simulated = false) {
  function audit(provider: 'A' | 'B', result: Result): void {
    console.info(JSON.stringify({ event: 'identity.lookup', provider, fallback: provider === 'B', outcome: result.kind, simulated }));
  }

  return async (input: unknown, observe?: ObserveProvider): Promise<Lookup> => {
    if (!validDni(input)) return { status: 400, body: { error: 'El DNI debe tener ocho dígitos.' } };
    const unavailable = { status: 503, body: { error: 'Consulta de identidad no disponible.' } };
    if (!a || !b) return unavailable;

    const first = await a(input);
    audit('A', first);
    observe?.('A', first.kind);
    if (first.kind === 'found') return { status: 200, body: { identity: first.identity, provider: 'A', simulated } };
    if (first.kind === 'not-found') return { status: 404, body: { error: 'DNI no encontrado.' } };
    if (first.kind === 'rejected') return unavailable;

    const second = await b(input);
    audit('B', second);
    observe?.('B', second.kind);
    if (second.kind === 'found') return { status: 200, body: { identity: second.identity, provider: 'B', simulated } };
    if (first.kind === 'incomplete' || second.kind === 'incomplete') {
      return { status: 502, body: { error: 'No se obtuvo una identidad completa.' } };
    }
    return unavailable;
  };
}

function config(provider: 'A' | 'B', expected: string): Config | undefined {
  const prefix = 'IDENTITY_' + provider;
  const url = process.env[prefix + '_BASE_URL'];
  const token = process.env[prefix + '_TOKEN'];
  const timeout = Number(process.env[prefix + '_TIMEOUT_MS'] || 4000);
  if (url !== expected || !token || /\s/.test(token) || !Number.isInteger(timeout) || timeout < 1 || timeout > 30000) return;
  return { endpoint: new URL(url), token, timeout };
}

export function configuredIdentityLookup() {
  if (process.env.IDENTITY_MODE === 'stub' && process.env.NODE_ENV !== 'production') {
    const fixture: Provider = async dni => dni === '00000001' || dni === '00000002'
      ? { kind: 'found', identity: { dni, names: 'Persona Ficticia', surnames: 'Ejemplo de desarrollo', birthDate: '1990-01-01', sex: 'F' } }
      : { kind: 'not-found' };
    return createIdentityLookup(fixture, fixture, true);
  }
  if (process.env.IDENTITY_MODE === 'real' && process.env.IDENTITY_REAL_AUTHORIZED === 'true') {
    const a = config('A', 'https://api.verifik.co/v3/pe/cedula/extra');
    const b = config('B', 'https://mblapirest.com/api/v1/dni/plus');
    if (a && b) return createIdentityLookup(verifik(a), mbl(b));
  }
  return createIdentityLookup();
}

import { apiPeruProvider } from './apiperu';
import { createProviderLookup, type ProviderSelection, type ProviderTrace } from './selection';
import { endpointProvider, type EndpointIdentity } from './endpoint';
import { validDni, type Provider, type Result } from './provider';

type Lookup = { status: number; body: object };
type ObserveProvider = (provider: 'A' | 'B', outcome: Result['kind']) => void;
export type LookupSelection = { provider: ProviderSelection; observe?: (trace: ProviderTrace) => void };

export function createIdentityLookup(a?: Provider, b?: Provider, simulated = false) {
  function audit(provider: 'A' | 'B', result: Result): void {
    console.info(JSON.stringify({ event: 'identity.lookup', provider, fallback: provider === 'B', outcome: result.kind, simulated }));
  }

  return async (input: unknown, observe?: ObserveProvider, selection?: LookupSelection): Promise<Lookup> => {
    if (!validDni(input)) return { status: 400, body: { error: 'El DNI debe tener ocho dígitos.' } };
    if (selection?.provider === 'apiperu') {
      selection.observe?.({ selected: 'apiperu', attempted: 'apiperu', outcome: 'unconfigured', cached: false, fallback: false });
      return { status: 503, body: { error: 'ApiPeruDev no está configurado o habilitado.' } };
    }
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

export function createEndpointLookup(provider: Provider<EndpointIdentity>, simulated = false) {
  const pending = new Map<string, ReturnType<typeof provider>>();
  const errors: Record<Exclude<Result['kind'], 'found'>, [number, string]> = {
    unconfigured: [503, 'Endpoint.pe no está configurado o habilitado.'],
    'not-found': [404, 'DNI no encontrado.'],
    incomplete: [502, 'Endpoint.pe no devolvió los nombres y apellidos requeridos.'],
    credentials: [503, 'Endpoint.pe rechazó las credenciales. Contacta al administrador.'],
    credits: [503, 'Endpoint.pe no tiene créditos disponibles.'],
    timeout: [504, 'Endpoint.pe no respondió a tiempo.'],
    connection: [503, 'No se pudo conectar con Endpoint.pe.'],
    transient: [503, 'Endpoint.pe está temporalmente indisponible.'],
    rejected: [503, 'Endpoint.pe rechazó la consulta.'],
  };
  return async (input: unknown, observe?: ObserveProvider): Promise<Lookup> => {
    if (!validDni(input)) return { status: 400, body: { error: 'El DNI debe tener ocho dígitos.' } };
    let operation = pending.get(input);
    if (!operation) {
      operation = provider(input).finally(() => pending.delete(input));
      pending.set(input, operation);
    }
    const result = await operation;
    observe?.('A', result.kind);
    if (result.kind === 'found') {
      const { dni, names, surnames } = result.identity;
      return { status: 200, body: { identity: { dni, names, surnames }, provider: 'endpoint', simulated } };
    }
    const [status, error] = errors[result.kind];
    return { status, body: { error } };
  };
}

export function authorizedPrivateDeployment(): boolean {
  const supportedRuntime =
    Boolean(process.env.K_SERVICE) || process.env.RENDER === 'true';

  return process.env.NODE_ENV === 'production'
    && supportedRuntime
    && process.env.IDENTITY_PRIVATE_DEPLOYMENT === 'true';
}

export function configuredIdentityLookup() {
  const privateRuntime = process.env.NODE_ENV !== 'production' && !process.env.K_SERVICE;
  if (process.env.IDENTITY_MODE === 'endpoint-stub' && privateRuntime) {
    return createProviderLookup(async dni => dni === '00000001'
      ? { kind: 'found', identity: { dni, names: 'Persona Ficticia', surnames: 'Ejemplo Prueba', source: 'RENIEC' } }
      : { kind: 'not-found' }, undefined, true);
  }
  if (process.env.IDENTITY_MODE === 'endpoint-live' && process.env.IDENTITY_REAL_AUTHORIZED === 'true'
    && (privateRuntime || authorizedPrivateDeployment()) && process.env.CI !== 'true') {
    return createProviderLookup(endpointProvider(), apiPeruProvider());
  }
  if (process.env.IDENTITY_MODE === 'stub' && process.env.NODE_ENV !== 'production') {
    const fixture: Provider = async dni => dni === '00000001' || dni === '00000002'
      ? { kind: 'found', identity: { dni, names: 'Persona Ficticia', surnames: 'Ejemplo de desarrollo', birthDate: '1990-01-01', sex: 'F' } }
      : { kind: 'not-found' };
    return createIdentityLookup(fixture, fixture, true);
  }
  return createProviderLookup();
}

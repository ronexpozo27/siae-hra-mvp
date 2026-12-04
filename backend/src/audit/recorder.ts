import { randomUUID } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import type { Pool } from 'pg';
import type { SessionUser } from '../access/modules';
import { object, validDni } from '../identity/provider';
import type { ProviderTrace } from '../identity/selection';
import type { Result } from '../identity/provider';
import type { AuditAction, AuditModule, AuditOutcome } from './types';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
type Reference = { kind: 'dni' | 'id'; value: string };
type Secondary = { module: AuditModule; action: AuditAction; outcome: AuditOutcome; reference?: Reference; identityTrace?: ProviderTrace };
type Context = { extra: Secondary[]; id?: string; action?: AuditAction; outcome?: AuditOutcome };

const requests = new WeakMap<Response, Context>();
const authActions: Record<string, AuditAction> = { 'POST /login': 'login', 'POST /logout': 'logout', 'POST /recovery': 'recovery', 'GET /me': 'session' };

function describe(request: Request, module: AuditModule, navigation: boolean) {
  const path = request.path.replace(/\/$/, '') || '/';
  const { method } = request;
  const segments = path.split('/').slice(1);
  const id = segments.find(segment => uuid.test(segment));
  const reference = id ? { kind: 'id' as const, value: id.toLowerCase() } : undefined;
  let action: AuditAction = 'access';
  if (navigation) action = 'navigate';
  else if (module === 'auth') action = authActions[method + ' ' + path] ?? 'access';
  else if (method === 'GET') action = id ? 'read' : 'list';
  else if (method === 'PATCH') action = 'update';
  else if (method === 'DELETE') action = 'delete';
  else if (method === 'POST') {
    if (['/query', '/lookup', '/preview', '/patient-lookup'].includes(path)) action = 'manual_query';
    else if (path === '/search') action = 'search';
    else if (id && segments[1] === 'retry') action = 'retry';
    else if (path === '/' || path === '/records') action = 'create';
  }
  return { action, reference, hasDni: action === 'manual_query' || (action === 'create' && module !== 'users') };
}

export function httpAuditOutcome(status: number, integration = false): AuditOutcome {
  if (status < 400) return 'success';
  if ([401, 403, 429].includes(status)) return 'denied';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status < 500) return 'invalid';
  return integration ? 'integration_error' : 'error';
}

export function auditReference(response: Response, id: unknown): void {
  const context = requests.get(response);
  if (context && typeof id === 'string' && uuid.test(id)) context.id = id.toLowerCase();
}

export function auditAccessPeriod(response: Response, renewed: boolean): void {
  const context = requests.get(response);
  if (context) context.action = renewed ? 'access_renewal' : 'access_period';
}

export function auditOutcome(response: Response, outcome: AuditOutcome): void {
  const context = requests.get(response);
  if (context) context.outcome = outcome;
}

export function auditQuery(response: Response, module: AuditModule,
  action: 'automatic_query' | 'provider_a' | 'provider_b', outcome: AuditOutcome, dni: unknown): void {
  const context = requests.get(response);
  if (context && validDni(dni)) context.extra.push({ module, action, outcome, reference: { kind: 'dni', value: dni } });
}

export function auditIdentityProvider(response: Response, dni: unknown, provider: 'A' | 'B', result: Result['kind']): void {
  const outcome = result === 'found' ? 'available' : result === 'not-found' ? 'absent' : 'integration_error';
  auditQuery(response, 'patients', provider === 'A' ? 'provider_a' : 'provider_b', outcome, dni);
}

export function auditIdentityTrace(response: Response, dni: unknown, trace: ProviderTrace): void {
  const context = requests.get(response);
  if (!context || !validDni(dni)) return;
  context.extra.push({
    module: 'patients', action: trace.attempted === 'endpoint' ? 'provider_a' : 'provider_b',
    outcome: trace.outcome === 'found' ? 'available' : trace.outcome === 'not-found' ? 'absent' : 'integration_error',
    reference: { kind: 'dni', value: dni }, identityTrace: trace,
  });
}

export function createAuditRecorder(pool: Pool, digest?: (value: string) => string) {
  return (module: AuditModule, options: { navigation?: boolean; integration?: boolean } = {}): RequestHandler => {
    return (request, response, next) => {
      const correlation = randomUUID();
      const context: Context = { extra: [] };
      const entry = describe(request, module, options.navigation === true);
      requests.set(response, context);
      response.set('X-Correlation-Id', correlation);
      const end = response.end;
      let ending = false;
      // Las respuestas JSON se cierran después del INSERT. Los argumentos de end se reenvían sin inspección.
      response.end = (...args: unknown[]) => {
        if (ending) return response;
        ending = true;
        if (module === 'audit' && !options.navigation && response.statusCode < 400) return Reflect.apply(end, response, args);
        const actor = response.locals.user as SessionUser | undefined;
        const dni: unknown = entry.hasDni ? object(request.body)?.dni : undefined;
        const reference = context.id ? { kind: 'id' as const, value: context.id }
          : (entry.reference ?? (validDni(dni) ? { kind: 'dni' as const, value: dni } : undefined));
        const events: Secondary[] = [
          { module, action: context.action ?? entry.action, outcome: context.outcome ?? httpAuditOutcome(response.statusCode, !!actor && options.integration), reference },
          ...context.extra,
        ];
        const values = events.map(event => ({
          module: event.module, action: event.action, outcome: event.outcome, identity_trace: event.identityTrace,
          reference: event.reference && digest ? digest('audit:' + event.reference.kind + ':' + event.reference.value) : null,
        }));
        void pool.query(`
          INSERT INTO siae_hra.audit_events (actor_id, role, correlation_id, module, action, outcome, reference, identity_trace)
          SELECT $1, $2, $3, module, action, outcome, reference, identity_trace
          FROM jsonb_to_recordset($4::jsonb) AS e(module text, action text, outcome text, reference text, identity_trace jsonb)
        `, [actor?.id, actor?.role, correlation, JSON.stringify(values)]).catch(() => {
          console.error('No se pudo persistir el registro de auditoría.');
        }).then(() => {
          if (!response.destroyed) Reflect.apply(end, response, args);
        });
        return response;
      };
      next();
    };
  };
}

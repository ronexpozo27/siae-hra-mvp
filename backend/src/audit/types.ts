import { modules, type ModuleId, type Role } from '../access/modules';

export type AuditModule = ModuleId | 'auth';
export const auditModules = [{ id: 'auth', label: 'Autenticación' }, ...modules] as const;
export const actions = {
  login: 'Inicio de sesión', logout: 'Cierre de sesión', recovery: 'Recuperación simulada',
  session: 'Verificación de sesión', navigate: 'Acceso a módulo', access: 'Acceso a API',
  list: 'Listado', search: 'Búsqueda', read: 'Detalle', manual_query: 'Consulta manual',
  automatic_query: 'Consulta automática', provider_a: 'Proveedor de identidad A', provider_b: 'Proveedor de identidad B',
  create: 'Creación', update: 'Edición', delete: 'Baja', retry: 'Reintento',
  access_period: 'Cambio de vigencia', access_renewal: 'Renovación de vigencia',
} as const;
export const outcomes = {
  success: 'Correcto', denied: 'Rechazado', invalid: 'Datos inválidos', not_found: 'Sin coincidencia',
  conflict: 'Conflicto', integration_error: 'Fallo de integración', error: 'Error',
  available: 'Disponible', absent: 'No disponible',
} as const;
export type AuditAction = keyof typeof actions;
export type AuditOutcome = keyof typeof outcomes;
export type AuditRow = {
  id: string; timestamp: string; actorId: string | null; username: string | null;
  role: Role | null; module: AuditModule; action: AuditAction; reference: string | null;
  outcome: AuditOutcome; correlationId: string;
  identityTrace?: { selected: string; attempted: string; outcome: string; cached: boolean; fallback: boolean };
};

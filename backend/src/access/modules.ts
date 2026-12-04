export type Role = 'ADMIN_TI' | 'MEDICO' | 'ENFERMERIA';

export const roleLabels: Record<Role, string> = {
  ADMIN_TI: 'Administrador TI',
  MEDICO: 'Médico',
  ENFERMERIA: 'Enfermería',
};

const allRoles = ['ADMIN_TI', 'MEDICO', 'ENFERMERIA'] as const;
const admin = ['ADMIN_TI'] as const;

export const modules = [
  { id: 'home', label: 'Inicio', path: 'inicio', roles: allRoles, api: [] },
  { id: 'users', label: 'Usuarios', path: 'usuarios', roles: admin, api: ['/users'] },
  { id: 'patients', label: 'Pacientes', path: 'pacientes', roles: allRoles, api: ['/patients', '/identity'] },
  { id: 'hc', label: 'Historial clínico', path: 'historial-clinico', roles: allRoles, api: ['/services/hc'] },
  { id: 'lab', label: 'Laboratorio', path: 'laboratorio', roles: allRoles, api: ['/services/lab'] },
  { id: 'img', label: 'Imágenes', path: 'imagenes', roles: allRoles, api: ['/services/img'] },
  { id: 'insurance', label: 'Seguros', path: 'seguros', roles: allRoles, api: ['/services/insurance'] },
  { id: 'prescriptions', label: 'Recetas', path: 'recetas', roles: allRoles, api: ['/prescriptions'] },
  { id: 'orders', label: 'Órdenes', path: 'ordenes', roles: ['ADMIN_TI', 'MEDICO'], api: ['/orders'] },
  { id: 'pharmacy', label: 'Farmacia', path: 'farmacia', roles: allRoles, api: ['/pharmacy-requests', '/services/pharmacy'] },
  { id: 'audit', label: 'Auditoría', path: 'auditoria', roles: admin, api: ['/audit'] },
] as const;

export type ModuleId = typeof modules[number]['id'];
export type SessionUser = { id: string; username: string; role: Role; displayName?: string };

export function canAccess(role: Role, id: ModuleId): boolean {
  return modules.some(module => module.id === id && module.roles.some(allowed => allowed === role));
}

import type { RequestHandler } from 'express';
import type { createSessions } from '../auth/session';
import { canAccess, type ModuleId, type Role } from './modules';

export function authorizeModule(sessions: ReturnType<typeof createSessions>, id: ModuleId): RequestHandler {
  return authorize(sessions, role => canAccess(role, id));
}

export function authorizeRole(sessions: ReturnType<typeof createSessions>, required: Role): RequestHandler {
  return authorize(sessions, role => role === required);
}

function authorize(sessions: ReturnType<typeof createSessions>, allowed: (role: Role) => boolean): RequestHandler {
  return async (request, response, next) => {
    response.set('Cache-Control', 'no-store');
    try {
      const user = await sessions.read(request);
      if (!user) {
        response.status(401).json({ error: 'Sesión no válida.' });
        return;
      }
      response.locals.user = user;
      if (!allowed(user.role)) {
        response.status(403).json({ error: 'Acceso denegado.' });
        return;
      }
      next();
    } catch {
      response.status(503).json({ error: 'Autenticación no disponible.' });
    }
  };
}

import type { RequestHandler } from 'express';
import type { createSessions } from '../auth/session';
import { canAccess, type ModuleId } from './modules';

export function authorizeModule(sessions: ReturnType<typeof createSessions>, id: ModuleId): RequestHandler {
  return async (request, response, next) => {
    response.set('Cache-Control', 'no-store');
    try {
      const user = await sessions.read(request);
      if (!user) {
        response.status(401).json({ error: 'Sesión no válida.' });
        return;
      }
      response.locals.user = user;
      if (!canAccess(user.role, id)) {
        response.status(403).json({ error: 'Acceso denegado.' });
        return;
      }
      next();
    } catch {
      response.status(503).json({ error: 'Autenticación no disponible.' });
    }
  };
}

import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';
import { canAccess, type ModuleId } from '../../backend/src/access/modules';
import { SessionService } from './session.service';

export function requireModule(id?: ModuleId): CanActivateFn {
  return async () => {
    const session = inject(SessionService);
    const router = inject(Router);
    const user = await session.resolve();
    if (id) {
      try {
        const access = await fetch('/api/v1/navigation/' + id, { method: 'POST', signal: AbortSignal.timeout(4000) });
        if (access.status === 401 && user) {
          session.set(null);
          return router.parseUrl('/login');
        }
        if (access.status === 403 && user) return router.parseUrl('/acceso-denegado');
      } catch {
        // Conserva el guard de la sesión local si no se puede registrar la navegación.
      }
    }
    if (!user) return router.parseUrl('/login');
    return !id || canAccess(user.role, id) ? true : router.parseUrl('/acceso-denegado');
  };
}

export const onlyAnonymous: CanActivateFn = async () => {
  const session = inject(SessionService);
  const router = inject(Router);
  return await session.resolve() ? router.parseUrl('/inicio') : true;
};

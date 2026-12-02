import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';
import { canAccess, type ModuleId } from '../../backend/src/access/modules';
import { SessionService } from './session.service';

export function requireModule(id?: ModuleId): CanActivateFn {
  return async () => {
    const session = inject(SessionService);
    const router = inject(Router);
    const user = await session.resolve();
    if (!user) return router.parseUrl('/login');
    return !id || canAccess(user.role, id) ? true : router.parseUrl('/acceso-denegado');
  };
}

export const onlyAnonymous: CanActivateFn = async () => {
  const session = inject(SessionService);
  const router = inject(Router);
  return await session.resolve() ? router.parseUrl('/inicio') : true;
};

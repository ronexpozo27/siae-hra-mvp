import { Injectable, signal } from '@angular/core';
import type { SessionUser } from '../../backend/src/access/modules';

export const authPath = '/api/v1/auth';

@Injectable({ providedIn: 'root' })
export class SessionService {
  private readonly current = signal<SessionUser | null>(null);
  readonly user = this.current.asReadonly();
  readonly unavailable = signal(false);
  private loading?: Promise<SessionUser | null>;

  resolve(): Promise<SessionUser | null> {
    return this.loading ??= this.restore();
  }

  set(user: SessionUser | null): void {
    this.current.set(user);
    this.loading = Promise.resolve(user);
    this.unavailable.set(false);
  }

  private async restore(): Promise<SessionUser | null> {
    try {
      const response = await fetch(authPath + '/me', { signal: AbortSignal.timeout(7000) });
      if (response.ok) {
        const { user } = await response.json() as { user: SessionUser };
        this.current.set(user);
      } else if (response.status !== 401) {
        this.unavailable.set(true);
      }
    } catch {
      this.unavailable.set(true);
    }
    return this.current();
  }
}

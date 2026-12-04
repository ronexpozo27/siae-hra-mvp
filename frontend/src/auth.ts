import { UiIcon } from './ui-icon';
import { Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { SessionUser } from '../../backend/src/access/modules';
import { authPath, SessionService } from './session.service';

@Component({ imports: [UiIcon],
  templateUrl: './auth.html',
})
export class AuthComponent {
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  readonly busy = signal(false);
  readonly recovering = signal(false);
  readonly showPassword = signal(false);
  readonly username = signal('');
  readonly error = signal(this.session.unavailable() ? 'El servicio de autenticación no está disponible.' : '');
  readonly notice = signal('');

  switchMode(recovering: boolean, username = ''): void {
    this.username.set(username);
    this.recovering.set(recovering);
    this.showPassword.set(false);
    this.error.set('');
    this.notice.set('');
  }

  async login(event: Event, username: string, password: HTMLInputElement): Promise<void> {
    event.preventDefault();
    const credentials = { username, password: password.value };
    this.username.set(username);
    this.showPassword.set(false);
    password.value = '';
    await this.submit('/login', credentials, async response => {
      const { user } = await response.json() as { user: SessionUser };
      this.session.set(user);
      await this.router.navigateByUrl('/inicio', { replaceUrl: true });
    });
  }

  async recover(event: Event, username: string): Promise<void> {
    event.preventDefault();
    this.username.set(username);
    await this.submit('/recovery', { username }, () => {
      this.notice.set('Solicitud simulada. Contacta al administrador TI.');
    });
  }

  private async submit(path: string, body: object, onSuccess: (response: Response) => void | Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      const response = await fetch(authPath + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(7000),
      });
      if (response.ok) {
        await onSuccess(response);
      } else {
        const { error } = await response.json() as { error: string };
        this.error.set(error);
      }
    } catch {
      this.error.set('No se pudo conectar con el servicio de autenticación.');
    } finally {
      this.busy.set(false);
    }
  }
}

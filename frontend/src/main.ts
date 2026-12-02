import { Component, signal } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';

type Role = 'ADMIN_TI' | 'MEDICO' | 'ENFERMERIA';
type User = { id: string; username: string; role: Role };

const authPath = '/api/v1/auth';
const roleLabels: Record<Role, string> = {
  ADMIN_TI: 'Administrador TI',
  MEDICO: 'Médico',
  ENFERMERIA: 'Enfermería',
};

@Component({
  selector: 'app-root',
  templateUrl: './auth.html',
})
class AppComponent {
  readonly user = signal<User | null>(null);
  readonly busy = signal(true);
  readonly recovering = signal(false);
  readonly showPassword = signal(false);
  readonly username = signal('');
  readonly error = signal('');
  readonly notice = signal('');
  readonly roleLabels = roleLabels;

  constructor() {
    void this.restoreSession();
  }

  private async restoreSession(): Promise<void> {
    try {
      const response = await fetch(authPath + '/me', { signal: AbortSignal.timeout(7000) });
      if (response.ok) {
        const { user } = await response.json() as { user: User };
        this.user.set(user);
      } else if (response.status !== 401) {
        this.error.set('El servicio de autenticación no está disponible.');
      }
    } catch {
      this.error.set('No se pudo conectar con el servicio de autenticación.');
    } finally {
      this.busy.set(false);
    }
  }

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
    const response = await this.submit('/login', credentials);
    if (response?.ok) {
      const { user } = await response.json() as { user: User };
      this.user.set(user);
    }
  }

  async recover(event: Event, username: string): Promise<void> {
    event.preventDefault();
    this.username.set(username);
    const response = await this.submit('/recovery', { username });
    if (response?.ok) this.notice.set('Solicitud simulada. Contacta al administrador TI.');
  }

  async logout(): Promise<void> {
    const response = await this.submit('/logout', {});
    if (response?.ok || response?.status === 401) {
      this.user.set(null);
      this.switchMode(false);
    }
  }

  private async submit(path: string, body: object): Promise<Response | undefined> {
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
      if (!response.ok) {
        const { error } = await response.json() as { error: string };
        this.error.set(error);
      }
      return response;
    } catch {
      this.error.set('No se pudo conectar con el servicio de autenticación.');
      return;
    } finally {
      this.busy.set(false);
    }
  }
}

bootstrapApplication(AppComponent).catch(() => console.error('No se pudo iniciar la interfaz.'));

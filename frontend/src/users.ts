import { UiIcon } from './ui-icon';
import { limaDate } from '../../backend/src/auth/access-period';
import { Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { roleLabels, type Role } from '../../backend/src/access/modules';
import { SessionService } from './session.service';

type User = { id: string; username: string; displayName: string; role: Role; active: boolean;
  accessStartDate: string; accessEndDate: string | null; accessStatus: string };
type Mode = 'list' | 'create' | 'detail' | 'edit';

@Component({ imports: [UiIcon], templateUrl: './users.html' })
export class UsersComponent {
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private query = new URLSearchParams();
  readonly roles = Object.keys(roleLabels) as Role[];
  readonly labels = roleLabels;
  readonly accessType = signal<'temporary' | 'indefinite'>('temporary');
  readonly accessStart = signal(limaDate());
  readonly accessEnd = signal('');
  readonly duration = computed(() => {
    if (this.accessType() === 'indefinite') return 'Indefinida';
    const days = (Date.parse(this.accessEnd()) - Date.parse(this.accessStart())) / 86_400_000 + 1;
    return days > 0 ? String(days) : '—';
  });

  resetPeriod(): void {
    this.accessStart.set(limaDate());
    this.accessEnd.set('');
    this.accessType.set('temporary');
  }

  readonly me = this.session.user;
  readonly mode = signal<Mode>('create');
  readonly selected = signal<User | null>(null);
  readonly users = signal<User[]>([]);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');

  create(): void {
    this.resetPeriod();
    this.mode.set('create');
    this.selected.set(null);
    this.error.set('');
    this.notice.set('');
  }

  async list(): Promise<void> {
    this.query = new URLSearchParams();
    this.mode.set('list');
    this.selected.set(null);
    await this.load();
  }

  async filter(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = new FormData(event.currentTarget as HTMLFormElement);
    this.query = new URLSearchParams();
    for (const key of ['q', 'role', 'active']) {
      const value = String(form.get(key) ?? '').trim();
      if (value) this.query.set(key, value);
    }
    await this.load();
  }

  private async load(): Promise<void> {
    const result = await this.request<{ users: User[] }>('?' + this.query, 'GET');
    this.users.set(result?.users ?? []);
  }

  async inspect(id: string, mode: 'detail' | 'edit'): Promise<void> {
    const result = await this.request<{ user: User }>('/' + id, 'GET');
    if (result) {
      this.selected.set(result.user);
      this.accessType.set(result.user.accessEndDate === null ? 'indefinite' : 'temporary');
      this.accessStart.set(result.user.accessStartDate);
      this.accessEnd.set(result.user.accessEndDate ?? '');
      this.mode.set(mode);
    }
  }

  async save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLFormElement;
    const form = new FormData(element);
    const password = String(form.get('password') ?? '');
    const input: Record<string, unknown> = {
      displayName: form.get('displayName'), role: form.get('role'),
      accessStartDate: form.get('accessStartDate'),
      accessEndDate: this.accessType() === 'temporary' ? form.get('accessEndDate') : null,
    };
    const selected = this.selected();
    if (!selected) input['username'] = form.get('username');
    if (password) input['password'] = password;
    const result = await this.request<{ user: User }>(selected ? '/' + selected.id : '', selected ? 'PATCH' : 'POST', input);
    if (!result) return;
    if (selected && selected.id === this.me()?.id && (password || selected.accessStartDate !== result.user.accessStartDate
      || selected.accessEndDate !== result.user.accessEndDate)) {
      await this.returnToLogin();
      return;
    }
    if (selected) {
      this.selected.set(result.user);
      this.mode.set('detail');
    } else element.reset();
    this.notice.set('Registro guardado.');
  }

  async toggle(user: User): Promise<void> {
    if (await this.request('/' + user.id, 'PATCH', { active: !user.active })) {
      await this.load();
      if (!this.error()) this.notice.set(user.active ? 'Cuenta desactivada.' : 'Cuenta activada.');
    }
  }

  async remove(user: User): Promise<void> {
    if (!confirm('¿Eliminar este usuario de demostración?')) return;
    if (await this.request('/' + user.id, 'DELETE')) {
      await this.load();
      if (!this.error()) this.notice.set('Cuenta eliminada.');
    }
  }

  private async returnToLogin(): Promise<void> {
    this.session.set(null);
    await this.router.navigateByUrl('/login', { replaceUrl: true });
  }

  private async request<T>(path: string, method: string, body?: object): Promise<T | undefined> {
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      const response = await fetch('/api/v1/users' + path, {
        method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(7000),
      });
      if (response.status === 401) {
        await this.returnToLogin();
        return;
      }
      if (response.status === 403) {
        this.error.set('Acceso denegado.');
        return;
      }
      if (response.status === 204) return {} as T;
      const data = await response.json();
      if (response.ok) return data as T;
      this.error.set(data.error ?? 'No se pudo completar la operación.');
    } catch {
      this.error.set('No se pudo conectar con el servicio de usuarios.');
    } finally {
      this.busy.set(false);
    }
  }
}

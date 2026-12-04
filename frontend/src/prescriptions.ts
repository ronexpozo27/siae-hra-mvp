import { UiIcon } from './ui-icon';
import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { SessionService } from './session.service';

type Prescription = {
  id: string;
  dni: string;
  patient: string;
  prescriber: string;
  medication: string;
  instructions: string;
  createdAt: string;
  registeredBy: string;
  simulated: true;
};

@Component({
  templateUrl: './prescriptions.html',
  imports: [UiIcon, DatePipe],
  styles: `textarea { width: 100%; min-height: 5rem; padding: 10px; font: inherit; resize: vertical;
    border: 1px solid #cbd5e1; border-radius: 6px; }
    .prescription-text { white-space: pre-wrap; overflow-wrap: anywhere; }`,
})
export class PrescriptionsComponent {
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private filters: Record<string, string> = {};
  readonly mode = signal<'create' | 'list' | 'detail' | 'edit'>('create');
  readonly rows = signal<Prescription[]>([]);
  readonly selected = signal<Prescription | null>(null);
  readonly patient = signal('');
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly page = signal(1);
  readonly hasMore = signal(false);

  create(): void {
    this.mode.set('create');
    this.selected.set(null);
    this.patient.set('');
    this.notice.set('');
    this.error.set('');
  }

  async list(): Promise<void> {
    this.mode.set('list');
    this.selected.set(null);
    this.filters = {};
    await this.load(1);
  }

  async load(page: number): Promise<void> {
    const result = await this.request<{ prescriptions: Prescription[]; hasMore: boolean }>('/search', 'POST', { ...this.filters, page });
    this.rows.set(result?.prescriptions ?? []);
    this.hasMore.set(result?.hasMore ?? false);
    if (result) this.page.set(page);
  }

  async filter(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = new FormData(event.currentTarget as HTMLFormElement);
    this.filters = {};
    for (const field of ['q', 'from', 'to']) {
      const value = String(form.get(field) ?? '').trim();
      if (value) this.filters[field] = value;
    }
    await this.load(1);
  }

  async lookup(dni: string): Promise<void> {
    this.patient.set('');
    const result = await this.request<{ patient: { name: string } }>('/patient-lookup', 'POST', { dni });
    if (result) this.patient.set(result.patient.name);
  }

  async inspect(id: string, mode: 'detail' | 'edit'): Promise<void> {
    const result = await this.request<{ prescription: Prescription }>('/' + id);
    if (!result) return;
    this.selected.set(result.prescription);
    this.patient.set(result.prescription.patient);
    this.mode.set(mode);
  }

  async save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLFormElement;
    const data = Object.fromEntries(new FormData(element));
    const original = this.selected();
    const result = await this.request<{ prescription: Prescription }>(
      original ? '/' + original.id : '', original ? 'PATCH' : 'POST', data,
    );
    if (!result) return;
    if (original) {
      this.selected.set(result.prescription);
      this.mode.set('detail');
    } else {
      element.reset();
      this.patient.set('');
    }
    this.notice.set('Receta simulada guardada.');
  }

  async remove(id: string): Promise<void> {
    if (!confirm('¿Eliminar esta receta simulada?')) return;
    if (!await this.request('/' + id, 'DELETE')) return;
    await this.load(this.page());
    if (!this.error() && this.page() > 1 && !this.rows().length) await this.load(this.page() - 1);
    if (!this.error()) this.notice.set('Receta eliminada.');
  }

  private async request<T>(path: string, method = 'GET', body?: object): Promise<T | undefined> {
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      const response = await fetch('/api/v1/prescriptions' + path, {
        method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined, cache: 'no-store', signal: AbortSignal.timeout(10000),
      });
      if (response.status === 401) {
        this.session.set(null);
        await this.router.navigateByUrl('/login', { replaceUrl: true });
        return;
      }
      if (response.status === 204) return { removed: true } as T;
      const result = await response.json();
      if (response.ok) return result as T;
      this.error.set(result.error ?? 'No se pudo completar la operación.');
    } catch {
      this.error.set('No se pudo conectar con el servicio de recetas.');
    } finally {
      this.busy.set(false);
    }
  }
}

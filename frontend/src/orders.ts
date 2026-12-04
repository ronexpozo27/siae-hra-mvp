import { UiIcon } from './ui-icon';
import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { destinations, orderStatuses, priorities, type Destination, type Order, type OrderStatus } from '../../backend/src/orders/types';
import { SessionService } from './session.service';

type Mode = 'create' | 'list' | 'detail' | 'edit';
type Saved = { order?: Order; removed?: true };

@Component({
  templateUrl: './orders.html',
  imports: [UiIcon, DatePipe],
  styles: `textarea { width: 100%; min-height: 5rem; padding: 10px; font: inherit; resize: vertical;
    border: 1px solid #cbd5e1; border-radius: 6px; } .order-text { white-space: pre-wrap; overflow-wrap: anywhere; }`,
})
export class OrdersComponent {
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private filters: Record<string, string> = {};
  private createKey: string | undefined;
  readonly mode = signal<Mode>('create');
  readonly rows = signal<Order[]>([]);
  readonly selected = signal<Order | null>(null);
  readonly patient = signal('');
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly page = signal(1);
  readonly hasMore = signal(false);
  readonly destinations = destinations;
  readonly destinationKeys = Object.keys(destinations) as Destination[];
  readonly states = orderStatuses;
  readonly stateKeys = Object.keys(orderStatuses) as OrderStatus[];
  readonly priorities = priorities;

  start(): void {
    this.mode.set('create');
    this.selected.set(null);
    this.patient.set('');
    this.error.set('');
    this.notice.set('');
  }

  clear(): void {
    this.createKey = undefined;
    this.patient.set('');
    this.error.set('');
  }

  async list(): Promise<void> {
    this.mode.set('list');
    this.selected.set(null);
    this.filters = {};
    await this.load(1);
  }

  async load(page: number): Promise<void> {
    const data = await this.request<{ orders: Order[]; hasMore: boolean }>('/search', 'POST', { ...this.filters, page });
    this.rows.set(data?.orders ?? []);
    this.hasMore.set(data?.hasMore ?? false);
    if (data) this.page.set(page);
  }

  async filter(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = new FormData(event.currentTarget as HTMLFormElement);
    this.filters = Object.fromEntries([...form.entries()].filter(([, value]) => value !== '')) as Record<string, string>;
    await this.load(1);
  }

  async lookup(dni: string): Promise<void> {
    this.patient.set('');
    const data = await this.request<{ patient: { name: string } }>('/patient-lookup', 'POST', { dni });
    if (data) this.patient.set(data.patient.name);
  }

  async inspect(id: string, mode: 'detail' | 'edit'): Promise<void> {
    const data = await this.request<{ order: Order }>('/' + id);
    if (!data) return;
    this.selected.set(data.order);
    this.mode.set(mode === 'edit' && data.order.pendingAction ? 'detail' : mode);
  }

  async save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLFormElement;
    const payload = Object.fromEntries(new FormData(element));
    const edit = this.selected();
    if (!edit) this.createKey ??= crypto.randomUUID();
    const data = await this.request<Saved>(edit ? '/' + edit.id : '', edit ? 'PATCH' : 'POST', payload,
      edit ? undefined : this.createKey);
    if (!data?.order) return;
    if (!edit) {
      this.createKey = undefined;
      this.patient.set('');
    }
    this.selected.set(data.order);
    this.mode.set('detail');
    if (!data.order.pendingAction) this.notice.set(edit ? 'Cambios guardados.' : 'Orden simulada confirmada por el simulador.');
  }

  async retry(id: string): Promise<void> {
    const data = await this.request<Saved>('/' + id + '/retry', 'POST', {});
    if (data?.removed) {
      await this.list();
      if (!this.error()) this.notice.set('Baja confirmada por el simulador.');
    } else if (data?.order) {
      this.rows.update(rows => rows.map(row => row.id === id ? data.order as Order : row));
      this.selected.set(data.order);
      this.mode.set('detail');
      if (!data.order.pendingAction) this.notice.set('Cambio confirmado por el simulador.');
    }
  }

  async remove(id: string): Promise<void> {
    if (!confirm('¿Eliminar esta orden simulada?')) return;
    const data = await this.request<Saved>('/' + id, 'DELETE');
    if (data?.removed) {
      await this.list();
      if (!this.error()) this.notice.set('Baja confirmada por el simulador.');
    } else if (data?.order) {
      this.selected.set(data.order);
      this.mode.set('detail');
    }
  }

  integration(order: Order): string {
    if (!order.pendingAction) return 'Confirmada por el simulador';
    const messages = { send: 'Envío', status: 'Cambio de estado', delete: 'Baja' };
    return messages[order.pendingAction] + (order.syncFailed ? ' sin confirmar. Reintenta la operación.' : ' pendiente de confirmación.');
  }

  private async request<T>(path: string, method = 'GET', data?: object, key?: string): Promise<T | undefined> {
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      const response = await fetch('/api/v1/orders' + path, {
        method, headers: {
          ...(data ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'Idempotency-Key': key } : {}),
        },
        body: data ? JSON.stringify(data) : undefined, cache: 'no-store', signal: AbortSignal.timeout(12000),
      });
      if (response.status === 401) {
        this.session.set(null);
        await this.router.navigateByUrl('/login', { replaceUrl: true });
        return;
      }
      if (response.status === 204) return { removed: true } as T;
      const body = await response.json();
      if (response.ok) return body as T;
      this.error.set(body.error ?? 'No se pudo completar la operación.');
      if (response.status === 503 && body.order) return body as T;
    } catch {
      this.error.set('No se pudo comprobar el resultado. Revisa el listado o reintenta la misma operación.');
    } finally {
      this.busy.set(false);
    }
  }
}

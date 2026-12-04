import { UiIcon } from './ui-icon';
import { DatePipe } from '@angular/common';
import { Component, inject, signal, type OnInit } from '@angular/core';
import { Router } from '@angular/router';
import { roleLabels } from '../../backend/src/access/modules';
import { actions, auditModules, outcomes, type AuditAction, type AuditOutcome, type AuditRow } from '../../backend/src/audit/types';
import { SessionService } from './session.service';

@Component({
  templateUrl: './audit.html',
  imports: [UiIcon, DatePipe],
  styles: '.audit-key { overflow-wrap: anywhere; min-width: 10ch; }',
})
export class AuditComponent implements OnInit {
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private filters: Record<string, string> = {};
  readonly modules = auditModules;
  readonly moduleLabels = Object.fromEntries(auditModules.map(module => [module.id, module.label]));
  readonly roles = roleLabels;
  readonly roleKeys = Object.keys(roleLabels) as (keyof typeof roleLabels)[];
  readonly actions = actions;
  readonly actionKeys = Object.keys(actions) as AuditAction[];
  readonly outcomes = outcomes;
  readonly outcomeKeys = Object.keys(outcomes) as AuditOutcome[];
  readonly rows = signal<AuditRow[]>([]);
  readonly page = signal(1);
  readonly hasMore = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');

  ngOnInit(): void { void this.load(1); }

  async filter(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const input = new FormData(event.currentTarget as HTMLFormElement);
    this.filters = Object.fromEntries([...input].filter(([, value]) => value !== '')) as Record<string, string>;
    await this.load(1);
  }

  async load(page: number): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      const response = await fetch('/api/v1/audit/search', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...this.filters, page }), signal: AbortSignal.timeout(10000),
      });
      if (response.status === 401) {
        this.session.set(null);
        await this.router.navigateByUrl('/login', { replaceUrl: true });
      } else if (response.status === 403) {
        await this.router.navigateByUrl('/acceso-denegado', { replaceUrl: true });
      } else {
        const result = await response.json();
        if (!response.ok) {
          this.error.set(result.error ?? 'No se pudo consultar la bitácora.');
          return;
        }
        this.rows.set(result.events);
        this.page.set(result.page);
        this.hasMore.set(result.hasMore);
      }
    } catch {
      this.error.set('No se pudo conectar con la bitácora. Puedes reintentar.');
    } finally {
      this.busy.set(false);
    }
  }
}

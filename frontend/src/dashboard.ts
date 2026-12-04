import { DatePipe } from '@angular/common';
import type { DashboardSummary } from '../../backend/src/dashboard/types';
import { UiIcon, type UiIconName } from './ui-icon';
import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { canAccess, modules, roleLabels, type ModuleId } from '../../backend/src/access/modules';
import { authPath, SessionService } from './session.service';

function accessibleModules(session: SessionService) {
  const user = session.user();
  return user ? modules.filter(module => canAccess(user.role, module.id)) : [];
}

@Component({
  imports: [RouterLink, RouterLinkActive, RouterOutlet, UiIcon],
  template: `
    <div class="layout">
      <aside class="sidebar">
        <nav aria-label="Módulos">
          @for (module of navigation(); track module.id) {
            <a [routerLink]="['/', module.path]" routerLinkActive="active"
              [routerLinkActiveOptions]="{ exact: true }" ariaCurrentWhenActive="page"><app-icon [name]="module.id" /> {{ module.label }}</a>
          }
          <button type="button" (click)="logout()" [disabled]="busy()"><app-icon name="logout" /> Cerrar sesión</button>
        </nav>
      </aside>
      <main class="dashboard-content">
        @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
        <router-outlet />
      </main>
    </div>
  `,
})
export class DashboardLayout {
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  readonly navigation = computed(() => accessibleModules(this.session));
  readonly busy = signal(false);
  readonly error = signal('');

  async logout(): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      const response = await fetch(authPath + '/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(7000),
      });
      if (response.ok || response.status === 401) {
        this.session.set(null);
        await this.router.navigateByUrl('/login', { replaceUrl: true });
      } else {
        this.error.set('No se pudo cerrar la sesión.');
      }
    } catch {
      this.error.set('No se pudo cerrar la sesión.');
    } finally {
      this.busy.set(false);
    }
  }
}

@Component({
  imports: [RouterLink, DatePipe, UiIcon],
  templateUrl: './dashboard-home.html',
})
export class DashboardHome {
  private readonly session = inject(SessionService);
  readonly user = this.session.user;
  readonly roles = roleLabels;
  readonly isAdmin = computed(() => this.user()?.role === 'ADMIN_TI');
  readonly summary = signal<DashboardSummary | null>(null);
  readonly loading = signal(false);
  readonly failed = signal(false);
  readonly indicators = [
    { key: 'activeUsers', icon: 'users', label: 'Usuarios activos', description: 'Cuentas habilitadas en el sistema' },
    { key: 'patients', icon: 'patients', label: 'Pacientes registrados', description: 'Registros vigentes de pacientes' },
    { key: 'admitted', icon: 'hospital', label: 'Pacientes internados', description: 'Condición actual de internamiento' },
    { key: 'discharged', icon: 'discharged', label: 'Pacientes de alta', description: 'Condición actual de alta' },
  ] as const;
  readonly severity = [
    { key: 'mild', label: 'Leve' }, { key: 'moderate', label: 'Medio' }, { key: 'severe', label: 'Grave' },
  ] as const;
  readonly insurance = [
    { key: 'insured', label: 'Con seguro', icon: 'insurance' },
    { key: 'uninsured', label: 'Sin seguro', icon: 'uninsured' },
    { key: 'unknown', label: 'Desconocido', icon: 'pending' },
  ] as const;
  readonly infrastructure = [
    { key: 'postgres', label: 'PostgreSQL', icon: 'database' },
    { key: 'redis', label: 'Redis', icon: 'redis' },
    { key: 'simulator', label: 'APIs simuladas', icon: 'simulator' },
  ] as const;
  readonly health = {
    operational: { icon: 'success', label: 'Operativo' },
    unavailable: { icon: 'warning', label: 'No disponible' },
    error: { icon: 'error', label: 'Error' },
  } as const;
  readonly dailyMax = computed(() => Math.max(1, ...(this.summary()?.metrics?.daily ?? [])
    .flatMap(day => [day.registrations, day.discharges ?? 0])));

  readonly cards = computed(() => {
    const metrics = this.summary()?.metrics;
    return accessibleModules(this.session).filter(module => module.id !== 'home').map(module => {
      const id = module.id;
      if (id === 'users') return { ...module, count: metrics?.activeUsers, unit: 'usuarios activos' };
      if (id === 'patients') return { ...module, count: metrics?.patients, unit: 'pacientes registrados' };
      const unit = id === 'audit' ? 'eventos de auditoría'
        : ['hc', 'lab', 'img', 'insurance'].includes(id) ? 'consultas registradas' : 'registros vigentes';
      return { ...module, count: metrics?.counts[id], unit };
    });
  });

  readonly quickCards = computed(() => {
    const role = this.user()?.role;
    if (!role || role === 'ADMIN_TI') return [];
    const order: ModuleId[] = role === 'ENFERMERIA'
      ? ['patients', 'hc', 'lab', 'img', 'insurance']
      : ['patients', 'hc', 'lab', 'img', 'prescriptions', 'orders', 'pharmacy', 'insurance'];
    const links = order.flatMap(id => {
      const module = modules.find(item => item.id === id);
      return module && canAccess(role, id)
        ? [{ path: module.path, label: id === 'patients' ? 'Ver pacientes' : module.label, icon: id as UiIconName, list: id === 'patients' }]
        : [];
    });
    if (role === 'ENFERMERIA' && canAccess(role, 'patients')) {
      links.unshift({ path: 'pacientes', label: 'Registrar paciente', icon: 'register', list: false });
    }
    return links;
  });

  constructor() {
    if (this.isAdmin()) void this.refresh();
  }

  percent(value: number, total: number): number {
    return total > 0 ? value / total * 100 : 0;
  }

  async refresh(): Promise<void> {
    if (!this.isAdmin() || this.loading()) return;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const response = await fetch('/api/v1/dashboard/summary', { cache: 'no-store', signal: AbortSignal.timeout(7000) });
      if (!response.ok) throw new Error();
      this.summary.set(await response.json() as DashboardSummary);
    } catch {
      this.summary.set(null);
      this.failed.set(true);
    } finally {
      this.loading.set(false);
    }
  }
}

@Component({
  imports: [RouterLink, UiIcon],
  template: `
    <h1><app-icon [name]="denied ? 'lock' : 'home'" /> {{ title }}</h1>
    <p class="breadcrumb">Panel institucional / {{ title }}</p>
    <section class="panel">
      <p>{{ denied ? 'Tu rol no tiene acceso a este módulo.' : 'Este módulo aún no está disponible.' }}</p>
      <a routerLink="/inicio"><app-icon name="back" /> Volver a inicio</a>
    </section>
  `,
})
export class ModuleView {
  private readonly route = inject(ActivatedRoute);
  readonly denied = this.route.snapshot.data['denied'] === true;
  readonly title = this.denied ? 'Acceso denegado' :
    modules.find(module => module.id === (this.route.snapshot.data['module'] as ModuleId))?.label;
}

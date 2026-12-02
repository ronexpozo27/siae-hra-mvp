import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { canAccess, modules, roleLabels, type ModuleId } from '../../backend/src/access/modules';
import { authPath, SessionService } from './session.service';

function accessibleModules(session: SessionService) {
  const user = session.user();
  return user ? modules.filter(module => canAccess(user.role, module.id)) : [];
}

@Component({
  imports: [RouterLink, RouterLinkActive, RouterOutlet],
  template: `
    <div class="layout">
      <aside class="sidebar">
        <nav aria-label="Módulos">
          @for (module of navigation(); track module.id) {
            <a [routerLink]="['/', module.path]" routerLinkActive="active"
              [routerLinkActiveOptions]="{ exact: true }" ariaCurrentWhenActive="page">{{ module.label }}</a>
          }
          <button type="button" (click)="logout()" [disabled]="busy()">Cerrar sesión</button>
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
  imports: [RouterLink],
  template: `
    <h1>Inicio</h1>
    <p class="breadcrumb">Panel institucional / Inicio</p>
    @if (user(); as currentUser) {
      <section class="panel">
        <h2>Bienvenido, {{ currentUser.username }}</h2>
        <p>{{ roles[currentUser.role] }}</p>
        <p class="notice">Entorno de demostración. Usa exclusivamente datos ficticios.</p>
      </section>
    }
    <div class="cards" aria-label="Accesos a módulos">
      @for (module of cards(); track module.id) {
        <a class="module-card" [routerLink]="['/', module.path]">
          <strong>{{ module.label }}</strong>
          <span>Ver módulo</span>
        </a>
      }
    </div>
  `,
})
export class DashboardHome {
  private readonly session = inject(SessionService);
  readonly user = this.session.user;
  readonly roles = roleLabels;
  readonly cards = computed(() => accessibleModules(this.session).filter(module => module.id !== 'home'));
}

@Component({
  imports: [RouterLink],
  template: `
    <h1>{{ title }}</h1>
    <p class="breadcrumb">Panel institucional / {{ title }}</p>
    <section class="panel">
      <p>{{ denied ? 'Tu rol no tiene acceso a este módulo.' : 'Este módulo aún no está disponible.' }}</p>
      <a routerLink="/inicio">Volver a inicio</a>
    </section>
  `,
})
export class ModuleView {
  private readonly route = inject(ActivatedRoute);
  readonly denied = this.route.snapshot.data['denied'] === true;
  readonly title = this.denied ? 'Acceso denegado' :
    modules.find(module => module.id === (this.route.snapshot.data['module'] as ModuleId))?.label;
}

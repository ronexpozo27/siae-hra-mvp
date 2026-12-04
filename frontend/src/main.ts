import { Component, inject } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter, RouterOutlet, type Routes } from '@angular/router';
import { modules, roleLabels } from '../../backend/src/access/modules';
import { AuthComponent } from './auth';
import { DashboardHome, DashboardLayout, ModuleView } from './dashboard';
import { onlyAnonymous, requireModule } from './route-guards';
import { UiIcon } from './ui-icon';
import { SessionService } from './session.service';
import { UsersComponent } from './users';
import { PatientsComponent } from './patients';
import { ExternalServicesComponent } from './external-services';
import { PrescriptionsComponent } from './prescriptions';
import { OrdersComponent } from './orders';
import { PharmacyComponent } from './pharmacy';
import { AuditComponent } from './audit';
import { services } from '../../backend/src/services/types';

const routes: Routes = [
  { path: 'login', component: AuthComponent, canActivate: [onlyAnonymous] },
  {
    path: '',
    component: DashboardLayout,
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'inicio' },
      ...modules.map(module => ({
        path: module.path,
        component: module.id === 'home' ? DashboardHome
          : module.id === 'users' ? UsersComponent
          : module.id === 'patients' ? PatientsComponent
          : module.id === 'prescriptions' ? PrescriptionsComponent
          : module.id === 'orders' ? OrdersComponent
          : module.id === 'pharmacy' ? PharmacyComponent
          : module.id === 'audit' ? AuditComponent
          : services.some(service => service === module.id) ? ExternalServicesComponent : ModuleView,
        canActivate: [requireModule(module.id)],
        data: { module: module.id },
      })),
      { path: 'acceso-denegado', component: ModuleView, canActivate: [requireModule()], data: { denied: true } },
    ],
  },
  { path: '**', redirectTo: 'inicio' },
];

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, UiIcon],
  template: `
    <header>
      <div>
        <h1><app-icon name="brand" /> SIAE-HRA</h1>
        <p>Hospital Regional de Ayacucho · Servicio de Emergencia</p>
      </div>
      @if (user(); as currentUser) {
        <span class="identity">{{ currentUser.username }} · {{ roles[currentUser.role] }}</span>
      }
    </header>
    <div class="academic-banner"><app-icon name="info" /> Entorno académico · Usa exclusivamente datos ficticios.</div>
    <router-outlet />
  `,
})
class AppComponent {
  readonly user = inject(SessionService).user;
  readonly roles = roleLabels;
}

bootstrapApplication(AppComponent, { providers: [provideRouter(routes)] })
  .catch(() => console.error('No se pudo iniciar la interfaz.'));

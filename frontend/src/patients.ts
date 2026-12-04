import { UiIcon } from './ui-icon';
import { DatePipe } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import type { ProviderSelection } from '../../backend/src/identity/selection';
import type { Identity } from '../../backend/src/identity/provider';
import type { Profiles } from '../../backend/src/patients/types';
import type { ClinicalHistory } from '../../backend/src/services/types';
import { ClinicalHistoryComponent } from './clinical-history';
import { SessionService } from './session.service';

type Patient = Identity & { id: string; phone: string | null; severity: string; condition: string; identitySource: string; profiles: Profiles; insuranceAtRegistration?: Profiles['insurance'] & { consultedAt: string } };
type Preview = { identity: {
  identity?: Pick<Identity, 'dni' | 'names' | 'surnames'> & Partial<Pick<Identity, 'birthDate' | 'sex'>>;
  simulated?: boolean; source?: string; proof?: string; error?: string; status?: number;
  provider?: string; cached?: boolean; fallback?: boolean;
} };
type Mode = 'create' | 'list' | 'detail' | 'edit';

@Component({ templateUrl: './patients.html', imports: [UiIcon, ClinicalHistoryComponent, DatePipe] })
export class PatientsComponent {
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private sequence = 0;
  private currentDni = '';
  private profileTimer?: ReturnType<typeof setTimeout>;
  private profileRequest?: AbortController;

  private filters: Record<string, string> = {};
  readonly mode = signal<Mode>('create');
  readonly selected = signal<Patient | null>(null);
  readonly rows = signal<Patient[]>([]);
  readonly identityProvider = signal<ProviderSelection>('endpoint');
  readonly draftNames = signal('');
  readonly draftSurnames = signal('');
  readonly preview = signal<Preview | null>(null);
  readonly draftInsurance = signal<Profiles['insurance'] | null>(null);
  readonly draftHistory = signal<Profiles['hc'] | null>(null);
  readonly profilesPending = signal(false);
  readonly previewMessage = signal('');
  readonly lookingUp = signal(false);
  readonly namesEdited = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly clinicalHistory = signal<ClinicalHistory | null>(null);
  readonly page = signal(1);
  readonly hasMore = signal(false);
  readonly levels = ['Leve', 'Medio', 'Grave'];
  readonly conditions = ['Internado', 'En alta'];

  constructor() {
    inject(DestroyRef).onDestroy(() => this.resetPreview());
    if (inject(ActivatedRoute).snapshot.queryParamMap.get('vista') === 'lista') void this.list();
  }

  changeDni(dni: string): void {
    if (dni === this.currentDni) return;
    this.resetPreview(true);
    this.currentDni = dni;
    if (!/^[0-9]{8}$/.test(dni)) return;
    this.profilesPending.set(true);
    this.profileTimer = setTimeout(() => void this.lookupProfiles(dni), 300);
  }

  private async lookupProfiles(dni: string): Promise<void> {
    const controller = new AbortController();
    this.profileRequest = controller;
    await Promise.all([
      this.lookupProfile(dni, 'insurance', controller.signal, value => this.draftInsurance.set(value)),
      this.lookupProfile(dni, 'hc', controller.signal, value => this.draftHistory.set(value)),
    ]);
    if (!controller.signal.aborted) this.profileRequest = undefined;
  }

  private async lookupProfile<K extends keyof Profiles>(dni: string, scope: K, signal: AbortSignal,
    publish: (value: Profiles[K]) => void): Promise<void> {
    try {
      const response = await fetch('/api/v1/patients/preview', {
        ...this.options('POST', { dni, scope }), cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      });
      if (signal.aborted) return;
      if (response.status === 401) { await this.returnToLogin(); return; }
      if (!response.ok) throw new Error();
      const result = await response.json() as { profile: Profiles[K] };
      if (!signal.aborted) publish(result.profile);
    } catch {
      if (!signal.aborted) publish({ status: 'error' });
    }
  }

  create(): void {
    if (this.mode() !== 'create') this.resetPreview();
    this.selected.set(null);
    this.mode.set('create');
    this.error.set('');
    this.notice.set('');
  }

  resetPreview(keepSelection = false): void {
    this.clearIdentity(keepSelection);
    if (!keepSelection) this.identityProvider.set('endpoint');
    this.currentDni = '';
    clearTimeout(this.profileTimer);
    this.profileRequest?.abort();
    this.profileRequest = undefined;
    this.draftInsurance.set(null);
    this.draftHistory.set(null);
    this.profilesPending.set(false);
    this.clinicalHistory.set(null);
  }

  private clearIdentity(keepManual: boolean): void {
    this.sequence++;
    this.preview.set(null);
    this.previewMessage.set('');
    this.lookingUp.set(false);
    if (!keepManual || !this.namesEdited()) {
      this.draftNames.set('');
      this.draftSurnames.set('');
      this.namesEdited.set(false);
    }
  }

  selectIdentityProvider(provider: string): void {
    if ((provider !== 'endpoint' && provider !== 'apiperu') || provider === this.identityProvider()) return;
    this.identityProvider.set(provider);
    this.clearIdentity(true);
  }

  editName(field: 'names' | 'surnames', value: string): void {
    (field === 'names' ? this.draftNames : this.draftSurnames).set(value);
    this.namesEdited.set(true);
  }

  async lookup(dni: string): Promise<void> {
    if (!/^[0-9]{8}$/.test(dni) || this.lookingUp()) return;
    const seq = ++this.sequence;
    this.lookingUp.set(true);
    this.previewMessage.set('Consultando nombres y apellidos…');
    try {
      const response = await fetch('/api/v1/patients/preview', this.options('POST', { dni, scope: 'identity', provider: this.identityProvider() }));
      if (seq !== this.sequence) return;
      if (response.status === 401) { await this.returnToLogin(); return; }
      if (!response.ok) throw new Error();
      const result = await response.json() as Preview;
      if (seq !== this.sequence) return;
      this.preview.set(result);
      if (!this.namesEdited() && result.identity.identity) {
        this.draftNames.set(result.identity.identity.names);
        this.draftSurnames.set(result.identity.identity.surnames);
      }
      this.previewMessage.set(result.identity.simulated ? 'Datos ficticios del stub. Identidad sin verificar.'
        : result.identity.error ?? (this.namesEdited()
          ? 'Consulta completada. Se conservaron los datos ingresados manualmente.'
          : 'Completa la fecha de nacimiento y el sexo manualmente.'));
    } catch {
      if (seq === this.sequence) {
        this.previewMessage.set('No se pudo completar la consulta. Puedes reintentar o registrar los datos manualmente.');
      }
    } finally {
      if (seq === this.sequence) this.lookingUp.set(false);
    }
  }

  async list(): Promise<void> {
    this.resetPreview();
    this.selected.set(null);
    this.mode.set('list');
    this.filters = {};
    await this.load(1);
  }

  async filter(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    this.filters = {};
    const form = new FormData(event.currentTarget as HTMLFormElement);
    for (const field of ['q', 'severity', 'condition']) {
      const value = String(form.get(field) ?? '').trim();
      if (value) this.filters[field] = value;
    }
    await this.load(1);
  }

  async load(page: number): Promise<void> {
    this.clinicalHistory.set(null);
    const found = await this.request<{ patients: Patient[]; hasMore: boolean }>('/search', 'POST', { ...this.filters, page });
    this.rows.set(found?.patients ?? []);
    this.hasMore.set(found?.hasMore ?? false);
    if (found) this.page.set(page);
  }

  async inspect(id: string, mode: 'detail' | 'edit'): Promise<void> {
    this.resetPreview();
    const found = await this.request<{ patient: Patient }>('/' + id, 'GET');
    if (found) {
      this.selected.set(found.patient);
      this.mode.set(mode);
    }
  }

  async save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const element = event.currentTarget as HTMLFormElement;
    const form = new FormData(element);
    const selected = this.selected();
    const input: Record<string, unknown> = {};
    for (const field of ['names', 'surnames', 'birthDate', 'sex', 'phone', 'severity']) input[field] = form.get(field);
    if (selected) input['condition'] = form.get('condition');
    else {
      input['dni'] = form.get('dni');
      const proof = this.preview()?.identity.proof;
      if (proof && !this.namesEdited()) input['identityProof'] = proof;
    }
    const result = await this.request<{ patient: Omit<Patient, 'profiles'> }>(selected ? '/' + selected.id : '', selected ? 'PATCH' : 'POST', input);
    if (!result) return;
    if (selected) {
      this.selected.set({ ...result.patient, profiles: selected.profiles });
      this.mode.set('detail');
    } else element.reset();
    this.notice.set('Registro guardado.');
  }

  nameOrigin(source?: string): string {
    if (source === 'apiperu') return 'Origen de identidad: ApiPeruDev';
    if (source === 'endpoint') return 'Origen de identidad: Endpoint.pe';
    if (source === 'stub' || source === 'endpoint-stub') return 'Nombres y apellidos simulados';
    if (source === 'A' || source === 'B') return 'Nombres y apellidos consultados (registro anterior)';
    return 'Origen de identidad: Registro manual';
  }

  async remove(patient: Patient): Promise<void> {
    if (!confirm('¿Eliminar este registro de demostración?')) return;
    const result = await this.request('/' + patient.id, 'DELETE');
    if (result) {
      await this.load(this.page());
      if (!this.error()) this.notice.set('Paciente eliminado.');
    }
  }

  insurance({ insurance }: Profiles): string {
    return this.insuranceName(insurance);
  }

  insuranceName(insurance: Profiles['insurance']): string {
    return insurance.status === 'available' ? insurance.data.plan?.name ?? insurance.data.insurer
      : insurance.status === 'absent' ? 'No disponible' : 'Error de conexión o respuesta';
  }

  history(profiles: Profiles): string {
    return profiles.hc.status === 'available' ? 'Disponible'
      : profiles.hc.status === 'absent' ? 'No disponible' : 'Error de conexión o respuesta';
  }

  showHistory(profiles: Profiles): void {
    this.showHistoryResult(profiles.hc);
  }

  showHistoryResult(hc: Profiles['hc']): void {
    this.clinicalHistory.set(hc.status === 'available' ? hc.data : null);
  }

  private async returnToLogin(): Promise<void> {
    this.session.set(null);
    await this.router.navigateByUrl('/login', { replaceUrl: true });
  }

  private options(method: string, data?: object): RequestInit {
    return { method, headers: data ? { 'Content-Type': 'application/json' } : undefined,
      body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(15000) };
  }

  private async request<T>(path: string, method: string, data?: object): Promise<T | undefined> {
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try {
      const response = await fetch('/api/v1/patients' + path, this.options(method, data));
      if (response.status === 401) { await this.returnToLogin(); return; }
      if (response.status === 204) return {} as T;
      const result = await response.json();
      if (response.ok) return result as T;
      this.error.set(result.error ?? 'No se pudo completar la operación.');
    } catch {
      this.error.set('No se pudo conectar con el servicio de pacientes.');
    } finally {
      this.busy.set(false);
    }
  }
}

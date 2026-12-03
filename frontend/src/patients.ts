import { Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import type { Identity } from '../../backend/src/identity/provider';
import type { Profiles, Attention } from '../../backend/src/patients/types';
import { SessionService } from './session.service';

type Patient = Identity & { id: string; phone: string | null; severity: string; condition: string; identitySource: string; profiles: Profiles };
type Preview = { identity: {
  identity?: Pick<Identity, 'dni' | 'names' | 'surnames'> & Partial<Pick<Identity, 'birthDate' | 'sex'>>;
  simulated?: boolean; source?: string; proof?: string; error?: string; status?: number;
}; profiles: Profiles };
type Mode = 'create' | 'list' | 'detail' | 'edit';

@Component({ templateUrl: './patients.html' })
export class PatientsComponent {
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private sequence = 0;
  private lastLookup?: { dni: string; until: number };
  private filters: Record<string, string> = {};
  readonly mode = signal<Mode>('create');
  readonly selected = signal<Patient | null>(null);
  readonly rows = signal<Patient[]>([]);
  readonly preview = signal<Preview | null>(null);
  readonly previewMessage = signal('');
  readonly lookingUp = signal(false);
  readonly namesEdited = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly attentions = signal<Attention[]>([]);
  readonly page = signal(1);
  readonly hasMore = signal(false);
  readonly levels = ['Leve', 'Medio', 'Grave'];
  readonly conditions = ['Internado', 'En alta'];

  create(): void {
    this.resetPreview();
    this.selected.set(null);
    this.mode.set('create');
    this.error.set('');
    this.notice.set('');
  }

  resetPreview(): void {
    this.sequence++;
    this.preview.set(null);
    this.previewMessage.set('');
    this.lookingUp.set(false);
    this.namesEdited.set(false);
    this.lastLookup = undefined;
    this.attentions.set([]);
  }

  async lookup(dni: string): Promise<void> {
    if (!/^[0-9]{8}$/.test(dni) || this.lookingUp()
      || (this.lastLookup?.dni === dni && this.lastLookup.until > Date.now())) return;
    const seq = ++this.sequence;
    this.lookingUp.set(true);
    this.previewMessage.set('Consultando identidad, seguro e historial clínico…');
    try {
      const response = await fetch('/api/v1/patients/preview', this.options('POST', { dni }));
      if (seq !== this.sequence) return;
      if (response.status === 401) { await this.returnToLogin(); return; }
      if (!response.ok) throw new Error();
      const result = await response.json() as Preview;
      if (seq !== this.sequence) return;
      this.preview.set(result);
      this.namesEdited.set(false);
      if (result.identity.proof || result.identity.status === 404) this.lastLookup = { dni, until: Date.now() + 9 * 60000 };
      this.previewMessage.set(result.identity.simulated ? 'Datos ficticios del stub. Identidad sin verificar.'
        : result.identity.error ?? (result.identity.source === 'endpoint'
          ? 'Nombres y apellidos consultados en Endpoint.pe. Completa el nacimiento y sexo manualmente.'
          : 'Identidad obtenida del proveedor.'));
    } catch {
      if (seq === this.sequence) {
        this.previewMessage.set('No se pudo completar la consulta. Puedes reintentar o registrar los datos manualmente.');
        this.preview.set({ identity: {}, profiles: { insurance: { status: 'error' }, hc: { status: 'error' } } });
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
    this.attentions.set([]);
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
    if (source === 'endpoint') return 'Nombres y apellidos consultados en Endpoint.pe';
    if (source === 'stub' || source === 'endpoint-stub') return 'Nombres y apellidos simulados';
    if (source === 'A' || source === 'B') return 'Nombres y apellidos consultados (registro anterior)';
    return 'Nombres y apellidos de ingreso manual';
  }

  async remove(patient: Patient): Promise<void> {
    if (!confirm('¿Eliminar este registro de demostración?')) return;
    const result = await this.request('/' + patient.id, 'DELETE');
    if (result) {
      await this.load(this.page());
      if (!this.error()) this.notice.set('Paciente eliminado.');
    }
  }

  insurance(profiles: Profiles): string {
    return profiles.insurance.status === 'available' ? profiles.insurance.data.insurer
      : profiles.insurance.status === 'absent' ? 'No disponible' : 'Error de conexión o respuesta';
  }

  history(profiles: Profiles): string {
    return profiles.hc.status === 'available' ? 'Disponible'
      : profiles.hc.status === 'absent' ? 'No disponible' : 'Error de conexión o respuesta';
  }

  showHistory(profiles: Profiles): void {
    this.attentions.set(profiles.hc.status === 'available' ? profiles.hc.data.attentions : []);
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

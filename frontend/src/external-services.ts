import { UiIcon } from './ui-icon';
import { DatePipe } from '@angular/common';
import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { modules } from '../../backend/src/access/modules';
import { catalog, imageModalities, type ImageModality, type ImageResult, type InsuranceData, type InsurancePlan, type ClinicalHistory, type ImageReference, type LabPanel, type ServiceData, type Consultation, type Outcome, type Profile, type Service, type SimulatedRecord } from '../../backend/src/services/types';
import { ClinicalHistoryComponent } from './clinical-history';
import { ImageStudyComponent } from './image-study';
import { LabResultsComponent } from './lab-results';
import { SessionService } from './session.service';

type Field = { key: string; label: string; options?: readonly string[]; date?: boolean };
const date: Field = { key: 'date', label: 'Fecha', date: true };
const layouts: Record<Service, { key: string; fields: Field[] }> = {
  hc: { key: 'attentions', fields: [date, { key: 'type', label: 'Atención clínica', options: catalog.type }] },
  lab: { key: 'results', fields: [
    date, { key: 'exam', label: 'Examen', options: catalog.exam },
    { key: 'result', label: 'Resultado ficticio', options: catalog.result },
    { key: 'status', label: 'Estado', options: ['disponible'] },
  ] },
  img: { key: 'reports', fields: [
    date, { key: 'study', label: 'Estudio', options: catalog.study },
    { key: 'report', label: 'Informe ficticio', options: catalog.report },
  ] },
  insurance: { key: '', fields: [{ key: 'insurer', label: 'Aseguradora' }] },
};
type Entry = Record<string, string>;
type View = 'query' | 'recent' | 'records';
type Edited = { type: 'record'; mode: 'read' | 'edit' | 'create'; record?: SimulatedRecord }
  | { type: 'consultation'; mode: 'read' | 'edit'; row: Consultation };

@Component({
  templateUrl: './external-services.html',
  imports: [UiIcon, DatePipe, ClinicalHistoryComponent, LabResultsComponent, ImageStudyComponent],
  styles: `.external-editor { width: min(760px, 95vw); max-height: 90vh; overflow: auto;
    border: 1px solid #cbd5e1; border-radius: 12px; padding: 24px; color: #163449; }
    .external-editor::backdrop { background: #16344966; }
    .image-modalities { margin-top: 12px; border: 1px solid #cbd5e1; border-radius: 8px; }
    .image-modalities label { display: block; margin-block: 4px; }
    .image-modalities input { width: auto; margin-inline-end: 6px; }`,
})
export class ExternalServicesComponent {
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('editor');
  readonly service = inject(ActivatedRoute).snapshot.data['module'] as Service;
  readonly title = modules.find(module => module.id === this.service)?.label;
  readonly layout = layouts[this.service];
  readonly queryLabel = this.service === 'hc' ? 'Buscar historial por DNI' : this.service === 'insurance'
    ? 'Consultar seguro por DNI' : this.service === 'img' ? 'Buscar imágenes por DNI' : 'Buscar resultado por DNI';
  readonly view = signal<View>('query');
  readonly result = signal<(Profile & { patient: string | null }) | null>(null);
  readonly imageOptions = Object.keys(imageModalities) as ImageModality[];
  readonly imageModalities = imageModalities;
  readonly selectedModalities = signal<ImageModality[]>([]);
  readonly imageResults = signal<ImageResult[]>([]);
  readonly consultations = signal<Consultation[]>([]);
  readonly plans = signal<InsurancePlan[]>([]);
  readonly records = signal<SimulatedRecord[]>([]);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly edited = signal<Edited | null>(null);
  readonly available = signal(true);
  readonly entries = signal<Entry[]>([]);
  readonly outcomes: Outcome[] = ['Disponible', 'No disponible', 'Error de integración'];
  readonly today = new Date().toISOString().slice(0, 10);

  clinicalHistory(profile?: Profile): ClinicalHistory | null {
    return this.service === 'hc' && profile?.available ? profile.data as ClinicalHistory : null;
  }

  labPanel(profile?: Profile): LabPanel | undefined {
    if (this.service === 'lab' && profile?.available) return (profile.data as ServiceData['lab']).panel;
  }

  imageReference(profile?: Profile): ImageReference | undefined {
    if (this.service === 'img' && profile?.available) return (profile.data as ServiceData['img']).image;
  }

  insuranceData(profile?: Profile): InsuranceData | undefined {
    if (this.service === 'insurance' && profile?.available) return profile.data as InsuranceData;
  }

  rows(profile: Profile): Entry[] {
    if (!profile.available) return [];
    const data = profile.data as Record<string, unknown>;
    return this.layout.key ? data[this.layout.key] as Entry[] : [{ insurer: this.insuranceData(profile)?.plan?.name ?? String(data['insurer']) }];
  }

  async show(view: View): Promise<void> {
    if (this.view() !== view) this.selectedModalities.set([]);
    this.imageResults.set([]);
    this.view.set(view);
    this.result.set(null);
    this.error.set('');
    if (view === 'recent') {
      this.consultations.set([]);
      const data = await this.request<{ consultations: Consultation[] }>('/consultations?limit=10');
      this.consultations.set(data?.consultations ?? []);
    }
    if (view === 'records') {
      this.records.set([]);
      const data = await this.request<{ records: SimulatedRecord[] }>('/records');
      this.records.set(data?.records ?? []);
    }
  }

  setModality(modality: ImageModality, checked: boolean): void {
    this.selectedModalities.update(current => checked ? [...current, modality] : current.filter(item => item !== modality));
    this.imageResults.set([]);
  }

  selectAllImages(checked: boolean): void {
    this.selectedModalities.set(checked ? this.imageOptions : []);
    this.imageResults.set([]);
  }

  clearImages(form: HTMLFormElement): void {
    form.reset();
    this.selectAllImages(false);
    this.error.set('');
  }

  async search(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    this.result.set(null);
    const form = new FormData(event.currentTarget as HTMLFormElement);
    if (this.service === 'img') {
      this.imageResults.set([]);
      const dni = form.get('dni');
      const modalities = this.imageOptions.filter(modality => this.selectedModalities().includes(modality));
      if (typeof dni !== 'string' || !/^[0-9]{8}$/.test(dni) || !modalities.length) return;
      const response = await this.request<{ results: ImageResult[] }>('/query', 'POST', { dni, modalities });
      this.imageResults.set(response?.results ?? []);
      return;
    }
    this.result.set(await this.request<Profile & { patient: string | null }>('/query', 'POST', { dni: form.get('dni') }) ?? null);
  }

  async editRecord(mode: 'read' | 'edit' | 'create', id?: string): Promise<void> {
    const record = id ? await this.request<SimulatedRecord>('/records/' + id) : undefined;
    if (id && !record) return;
    if (this.service === 'insurance' && mode !== 'read') {
      const catalog = await this.request<{ plans: InsurancePlan[] }>('/catalog');
      if (!catalog) return;
      this.plans.set(catalog.plans);
    }
    this.edited.set({ type: 'record', mode, record });
    this.available.set(record?.available ?? true);
    this.entries.set(record?.available ? this.rows(record) : [{}]);
    this.error.set('');
    this.dialog().nativeElement.showModal();
  }

  async editConsultation(mode: 'read' | 'edit', id: string): Promise<void> {
    const data = await this.request<{ consultation: Consultation }>('/consultations/' + id);
    if (!data) return;
    this.edited.set({ type: 'consultation', mode, row: data.consultation });
    this.dialog().nativeElement.showModal();
  }

  changeEntries(form: HTMLFormElement, index?: number): void {
    const rows = this.formEntries(new FormData(form));
    if (index === undefined) rows.push({});
    else rows.splice(index, 1);
    this.entries.set(rows);
  }

  private formEntries(form: FormData): Entry[] {
    return this.entries().map((_, i) => Object.fromEntries(
      this.layout.fields.map(field => [field.key, String(form.get(field.key + i) ?? '')]),
    ));
  }

  async save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const edited = this.edited();
    if (!edited || edited.mode === 'read') return;
    const form = new FormData(event.currentTarget as HTMLFormElement);
    let saved: unknown;
    if (edited.type === 'consultation') {
      saved = await this.request('/consultations/' + edited.row.id, 'PATCH', { outcome: form.get('outcome') });
    } else {
      const available = this.available();
      const rows = this.formEntries(form);
      const code = form.get('insurance-code');
      const data = !available ? null : this.service === 'insurance'
        ? (code === 'legacy' ? { insurer: this.insuranceData(edited.record)?.insurer } : { code })
        : this.layout.key ? { [this.layout.key]: rows } : rows[0];
      saved = edited.record
        ? await this.request('/records/' + edited.record.id, 'PATCH', { available, data })
        : await this.request('/records', 'POST', { dni: form.get('dni'), available, data, ...(this.service === 'img' ? { modality: form.get('modality') } : {}) });
    }
    if (saved) {
      this.close();
      await this.show(this.view());
    }
  }

  close(): void {
    this.dialog().nativeElement.close();
    this.edited.set(null);
    this.error.set('');
  }

  async remove(resource: 'records' | 'consultations', id: string): Promise<void> {
    if (!confirm(resource === 'records' ? '¿Eliminar este registro simulado?' : '¿Eliminar esta consulta del historial visible?')) return;
    if (await this.request('/' + resource + '/' + id, 'DELETE')) await this.show(this.view());
  }

  private async request<T>(path: string, method = 'GET', data?: object): Promise<T | undefined> {
    this.busy.set(true);
    this.error.set('');
    try {
      const response = await fetch('/api/v1/services/' + this.service + path, {
        method, headers: data ? { 'Content-Type': 'application/json' } : undefined,
        body: data ? JSON.stringify(data) : undefined, cache: 'no-store', signal: AbortSignal.timeout(15000),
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
    } catch {
      this.error.set('Error de conexión. Puedes reintentar.');
    } finally {
      this.busy.set(false);
    }
  }
}

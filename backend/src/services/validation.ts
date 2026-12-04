import { object } from '../identity/provider';
import { catalog, imageModalities, type ImageModality, type InsurancePlan, type ProfileInput, type Service } from './types';

const groups = {
  hc: { key: 'attentions', fields: ['type'] },
  lab: { key: 'results', fields: ['exam', 'result', 'status'] },
  img: { key: 'reports', fields: ['study', 'report'] },
} as const;

function date(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
    && value <= new Date().toISOString().slice(0, 10);
}

const text = (value: unknown) => typeof value === 'string' && !!value.trim() && value.length <= 160;

function validClinicalSummary(input: unknown, listed: number): boolean {
  const summary = object(input);
  if (!summary || Object.keys(summary).length !== 7) return false;
  const { code, bloodGroup, rh, allergies, reviewCount, medications, background } = summary;
  return typeof code === 'string' && /^HC-SIM-(00[1-9]|0[1-9][0-9]|100)$/.test(code)
    && typeof bloodGroup === 'string' && ['O', 'A', 'B', 'AB'].includes(bloodGroup)
    && (rh === '+' || rh === '-')
    && Array.isArray(allergies) && allergies.length <= 20 && allergies.every(text)
    && typeof reviewCount === 'number' && Number.isSafeInteger(reviewCount) && reviewCount >= listed
    && Array.isArray(medications) && medications.length <= 20 && medications.every(item => {
      const row = object(item);
      return row && Object.keys(row).length === 2 && date(row.date) && text(row.name);
    }) && text(background);
}

const labGroups = new Map([
  ['Hematología', 4], ['Bioquímica', 3], ['Perfil lipídico', 4], ['Coagulación', 2], ['Examen de orina', 5],
]);

function validLabPanel(value: unknown): boolean {
  const panel = object(value);
  if (!panel || Object.keys(panel).length !== 3 || typeof panel.code !== 'string'
    || !/^LAB-SIM-(00[1-9]|0[1-9][0-9]|100)$/.test(panel.code) || !date(panel.date)
    || !Array.isArray(panel.groups) || panel.groups.length !== labGroups.size) return false;
  const seen = new Set<string>();
  for (const item of panel.groups) {
    const group = object(item);
    if (!group || Object.keys(group).length !== 2 || typeof group.name !== 'string') return false;
    const name = group.name === 'Hemograma' ? 'Hematología' : group.name;
    if (seen.has(name) || !Array.isArray(group.rows) || group.rows.length !== labGroups.get(name)) return false;
    seen.add(name);
    for (const measure of group.rows) {
      const row = object(measure);
      if (!row || Object.keys(row).length !== 3 || !text(row.exam) || !text(row.result)
        || typeof row.unit !== 'string' || row.unit.length > 40) return false;
    }
  }
  return true;
}

export function isImageModality(value: unknown): value is ImageModality {
  return typeof value === 'string' && Object.hasOwn(imageModalities, value);
}

export function readImageModalities(value: unknown): ImageModality[] | undefined {
  if (Array.isArray(value) && value.length && value.length <= 4
    && value.every(isImageModality) && new Set(value).size === value.length) return value;
}

export const imageAsset = /^(organamnist|breastmnist|pneumoniamnist|rm-sim)-(00[1-9]|01[0-9]|02[0-5])\.png$/;

function validImageReference(value: unknown): boolean {
  const image = object(value);
  if (!image || Object.keys(image).length !== 3 || typeof image.code !== 'string' || typeof image.asset !== 'string') return false;
  const parts = imageAsset.exec(image.asset);
  if (!parts) return false;
  if (parts[1] === 'rm-sim') return image.dataset === 'figshare-brain-mri' && image.code === 'RM-SIM-' + parts[2];
  return parts[1] === image.dataset && /^IMG-SIM-(00[1-9]|0[1-6][0-9]|07[0-5])$/.test(image.code);
}

export function validInsurancePlan(value: unknown): value is InsurancePlan {
  const plan = object(value);
  if (!plan || typeof plan.code !== 'string' || !/^SEG-(00[1-9]|010)$/.test(plan.code)
    || typeof plan.sourceUrl !== 'string' || !['name', 'kind', 'description', 'coverage'].every(key =>
      typeof plan[key] === 'string' && !!plan[key].trim() && plan[key].length <= 400)) return false;
  try { return new URL(plan.sourceUrl).protocol === 'https:'; } catch { return false; }
}

export function insuranceWrite(available: unknown, value: unknown) {
  const data = object(value);
  if (available === true && data && Object.keys(data).length === 1 && typeof data.code === 'string'
    && /^SEG-(00[1-9]|01[01])$/.test(data.code)) return { available: true as const, data: { code: data.code } };
  return parseProfile('insurance', available, value, true);
}

export function parseProfile<S extends Service>(service: S, available: unknown, input: unknown, strict = false): ProfileInput<S> | undefined {
  if (available === false && input === null) return { available: false, data: null };
  const data = object(input);
  if (available !== true || !data) return;
  const detailed = service === 'hc' && !strict && Object.hasOwn(data, 'summary');
  const labPanel = service === 'lab' && !strict && Object.hasOwn(data, 'panel');
  const image = service === 'img' && !strict && Object.hasOwn(data, 'image');
  const insuranceDetails = service === 'insurance' && !strict && (Object.hasOwn(data, 'plan') || Object.hasOwn(data, 'uninsured'));
  if (Object.keys(data).length !== (detailed || labPanel || image || insuranceDetails ? 2 : 1)) return;
  if (insuranceDetails && !(Object.hasOwn(data, 'plan') ? validInsurancePlan(data.plan)
    : data.uninsured === true && data.insurer === 'Sin seguro')) return;
  if (image && !validImageReference(data.image)) return;
  if (labPanel && !validLabPanel(data.panel)) return;
  const validText = (field: keyof typeof catalog, value: unknown) => typeof value === 'string'
    && (strict ? (catalog[field] as readonly string[]).includes(value) : !!value.trim() && value.length <= 160);
  if (service === 'insurance') {
    if (!text(data.insurer)) return;
  } else {
    const { key, fields } = groups[service as keyof typeof groups];
    const entries = data[key];
    if (!Array.isArray(entries) || !entries.length || entries.length > 20) return;
    if (detailed && !validClinicalSummary(data.summary, entries.length)) return;
    for (const entry of entries) {
      const row = object(entry);
      if (!row || Object.keys(row).length !== fields.length + 1 || !date(row.date)
        || !fields.every(field => field === 'status' ? row.status === 'disponible' : validText(field, row[field]))) return;
    }
  }
  return { available: true, data } as ProfileInput<S>;
}

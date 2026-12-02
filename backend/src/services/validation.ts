import { object } from '../identity/provider';
import { catalog, type ProfileInput, type Service } from './types';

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

export function parseProfile<S extends Service>(service: S, available: unknown, input: unknown, strict = false): ProfileInput<S> | undefined {
  if (available === false && input === null) return { available: false, data: null };
  const data = object(input);
  if (available !== true || !data || Object.keys(data).length !== 1) return;
  const validText = (field: keyof typeof catalog, value: unknown) => typeof value === 'string'
    && (strict ? (catalog[field] as readonly string[]).includes(value) : !!value.trim() && value.length <= 160);
  if (service === 'insurance') {
    if (!validText('insurer', data.insurer)) return;
  } else {
    const { key, fields } = groups[service as keyof typeof groups];
    const entries = data[key];
    if (!Array.isArray(entries) || !entries.length || entries.length > 20) return;
    for (const entry of entries) {
      const row = object(entry);
      if (!row || Object.keys(row).length !== fields.length + 1 || !date(row.date)
        || !fields.every(field => field === 'status' ? row.status === 'disponible' : validText(field, row[field]))) return;
    }
  }
  return { available: true, data } as ProfileInput<S>;
}

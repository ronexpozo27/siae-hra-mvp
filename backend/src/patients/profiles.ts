import { createHmac } from 'node:crypto';
import { object, validDni } from '../identity/provider';
import type { Attention, External, Profiles } from './types';

function config() {
  try {
    const url = new URL(process.env.MOCK_BASE_URL ?? '');
    const token = process.env.MOCK_INTERNAL_TOKEN;
    const secret = process.env.MOCK_HMAC_SECRET;
    const local = process.env.NODE_ENV !== 'production' && url.protocol === 'http:'
      && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash
      || !token || /\s/.test(token) || !secret || Buffer.byteLength(secret) < 32) return;
    return { url, token, secret };
  } catch {
    return;
  }
}

function insurance(value: unknown) {
  const insurer = object(value)?.insurer;
  if (typeof insurer === 'string' && insurer.trim() && insurer.length <= 120) return { insurer };
}

function history(value: unknown) {
  const attentions = object(value)?.attentions;
  if (!Array.isArray(attentions) || !attentions.length || attentions.length > 20) return;
  const result: Attention[] = [];
  for (const item of attentions) {
    const row = object(item);
    if (typeof row?.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)
      || typeof row.type !== 'string' || !row.type.trim() || row.type.length > 160) return;
    result.push({ date: row.date, type: row.type });
  }
  return { attentions: result };
}

export function createPatientProfiles(fetcher = fetch) {
  return async (dni: string): Promise<Profiles> => {
    const settings = config();
    if (!validDni(dni) || !settings) return { insurance: { status: 'error' }, hc: { status: 'error' } };
    const { url, token, secret } = settings;
    const subjectKey = createHmac('sha256', secret).update(dni).digest('hex');

    async function query<T>(service: 'insurance' | 'hc', parse: (value: unknown) => T | undefined): Promise<External<T>> {
      try {
        const response = await fetcher(new URL('/mock/v1/' + service + '/query', url), {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ subjectKey }),
          redirect: 'manual',
          signal: AbortSignal.timeout(4000),
        });
        if (!response.ok) {
          await response.body?.cancel();
          return { status: 'error' };
        }
        const body = object(await response.json());
        if (body?.simulated !== true || !Number.isInteger(body.version)) return { status: 'error' };
        if (body.available === false && body.data === null) return { status: 'absent' };
        const data = body.available === true ? parse(body.data) : undefined;
        return data ? { status: 'available', data } : { status: 'error' };
      } catch {
        return { status: 'error' };
      }
    }

    const [insuranceProfile, hcProfile] = await Promise.all([query('insurance', insurance), query('hc', history)]);
    return { insurance: insuranceProfile, hc: hcProfile };
  };
}

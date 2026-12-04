import { createHmac } from 'node:crypto';
import { object, validDni } from '../identity/provider';
import { imageModalities, type ImageModality, type ImageResult, type Profile, type ProfileWrite, type InsurancePlan, type Service } from './types';
import { imageAsset, isImageModality, parseProfile, validInsurancePlan } from './validation';
import { isOrderStatus, type Destination, type OrderStatus } from '../orders/types';
import type { PharmacyChange, PharmacyFields } from '../pharmacy/types';
import type { HealthStatus } from '../dashboard/types';
import { cloudRunIdentity } from './cloud-run-identity';

export const recordId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function subjectKey(dni: string): string | undefined {
  const secret = process.env.MOCK_HMAC_SECRET;
  if (validDni(dni) && secret && Buffer.byteLength(secret) >= 32) {
    return createHmac('sha256', secret).update(dni).digest('hex');
  }
}

function config() {
  try {
    const url = new URL(process.env.MOCK_BASE_URL ?? '');
    const token = process.env.MOCK_INTERNAL_TOKEN;
    const audience = process.env.MOCK_IAM_AUDIENCE || undefined;
    const local = process.env.NODE_ENV !== 'production' && url.protocol === 'http:'
      && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash
      || !token || /\s/.test(token)) return;
    if ((process.env.K_SERVICE && !audience) || (audience && (url.protocol !== 'https:' || audience !== url.origin))) return;
    return { url, token, audience };
  } catch {
    return;
  }
}

export class SimulatorError extends Error {
  constructor(readonly status: number = 503) { super('Error del simulador.'); }
}

function profile<S extends Service>(service: S, value: unknown): Profile<S> {
  const row = object(value);
  const version = row?.version;
  if (row?.simulated !== true || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) throw new SimulatorError();
  const parsed = parseProfile(service, row.available, row.data);
  if (!parsed) throw new SimulatorError();
  return { ...parsed, simulated: true, version };
}

type RemoteRecord = Profile & { id: string; subjectKey: string; modality?: ImageModality | '' };

function record(service: Service, value: unknown): RemoteRecord {
  const row = object(value);
  if (typeof row?.id !== 'string' || !recordId.test(row.id)
    || typeof row.subjectKey !== 'string' || !/^[0-9a-f]{64}$/.test(row.subjectKey)) throw new SimulatorError();
  const modality = service === 'img' && (row.modality === '' || isImageModality(row.modality)) ? row.modality : undefined;
  return { ...profile(service, value), id: row.id, subjectKey: row.subjectKey, ...(modality !== undefined ? { modality } : {}) };
}

function pharmacyRecord(value: unknown, key: string) {
  const row = object(value);
  if (row?.simulated !== true || row.subjectKey !== key || typeof row.id !== 'string' || !recordId.test(row.id)
    || typeof row.section !== 'string' || typeof row.room !== 'string' || typeof row.bed !== 'string'
    || typeof row.medication !== 'string' || typeof row.quantity !== 'number' || !Number.isInteger(row.quantity)
    || row.quantity < 1 || row.quantity > 2147483647 || !isOrderStatus(row.status)) throw new SimulatorError();
  const { id, section, room, bed, medication, quantity, status, simulated } = row;
  return { id, section, room, bed, medication, quantity, status, simulated };
}

export function createSimulatorClient(fetcher = fetch, metadataFetcher = fetch) {
  const identity = cloudRunIdentity(metadataFetcher);
  async function request(service: Service | 'orders' | 'pharmacy', path: string, method: string, body?: object, idempotencyKey?: string, png = false) {
    const settings = config();
    if (!settings) throw new SimulatorError();
    try {
      const iamToken = settings.audience ? await identity(settings.audience) : undefined;
      const response = await fetcher(new URL('/mock/v1/' + service + path, settings.url), {
        method,
        headers: {
          Authorization: 'Bearer ' + settings.token, ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(iamToken ? { 'X-Serverless-Authorization': 'Bearer ' + iamToken } : {}),
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'manual',
        cache: 'no-store',
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new SimulatorError([400, 404, 409].includes(response.status) ? response.status : 503);
      }
      if (png) {
        const size = Number(response.headers.get('content-length'));
        if (response.headers.get('content-type') !== 'image/png' || !Number.isSafeInteger(size) || size < 8 || size > 1024 * 1024) {
          await response.body?.cancel();
          throw new SimulatorError();
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > 1024 * 1024 || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new SimulatorError();
        return bytes;
      }
      return await response.json() as unknown;
    } catch (error) {
      if (error instanceof SimulatorError) throw error;
      throw new SimulatorError();
    }
  }

  return {
    async health(): Promise<HealthStatus> {
      const settings = config();
      if (!settings) return 'unavailable';
      const iamToken = settings.audience ? await identity(settings.audience) : undefined;
      const response = await fetcher(new URL('/healthz', settings.url), {
        headers: iamToken ? { 'X-Serverless-Authorization': 'Bearer ' + iamToken } : undefined,
        redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(2500),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return 'unavailable';
      }
      return object(await response.json())?.status === 'ok' ? 'operational' : 'error';
    },
    async insuranceCatalog(): Promise<InsurancePlan[]> {
      const result = object(await request('insurance', '/catalog', 'GET'));
      if (result?.simulated !== true || !Array.isArray(result.plans) || !result.plans.every(validInsurancePlan)) throw new SimulatorError();
      return result.plans;
    },
    async image(name: string): Promise<Buffer> {
      if (!imageAsset.test(name)) throw new SimulatorError(404);
      const bytes = await request('img', '/assets/' + name, 'GET', undefined, undefined, true);
      if (!Buffer.isBuffer(bytes)) throw new SimulatorError();
      return bytes;
    },
    async queryImages(dni: string, modalities: ImageModality[]): Promise<ImageResult[]> {
      const key = subjectKey(dni);
      if (!key) throw new SimulatorError();
      const response = object(await request('img', '/query', 'POST', { subjectKey: key, modalities }));
      if (response?.simulated !== true || !Array.isArray(response.results)
        || response.results.length !== modalities.length) throw new SimulatorError();
      return response.results.map((entry, index) => {
        const modality = modalities[index];
        if (object(entry)?.modality !== modality) throw new SimulatorError();
        const parsed = profile('img', entry);
        if (parsed.available && parsed.data.image?.dataset !== imageModalities[modality].dataset) throw new SimulatorError();
        return { ...parsed, modality };
      });
    },
    async query<S extends Service>(service: S, dni: string): Promise<Profile<S>> {
      const key = subjectKey(dni);
      if (!key) throw new SimulatorError();
      return profile(service, await request(service, '/query', 'POST', { subjectKey: key }));
    },
    async list(service: Service): Promise<RemoteRecord[]> {
      const result = object(await request(service, '/records', 'GET'));
      if (result?.simulated !== true || !Array.isArray(result.records)) throw new SimulatorError();
      return result.records.map(value => record(service, value));
    },
    async create(service: Service, dni: string, input: ProfileWrite, modality?: ImageModality): Promise<RemoteRecord> {
      const key = subjectKey(dni);
      if (!key) throw new SimulatorError();
      return record(service, await request(service, '/records', 'POST', { ...input, subjectKey: key, ...(modality ? { modality } : {}) }));
    },
    async manage(service: Service, id: string, method: 'GET' | 'PATCH' | 'DELETE', input?: ProfileWrite): Promise<RemoteRecord> {
      if (!recordId.test(id)) throw new SimulatorError(400);
      return record(service, await request(service, '/records/' + id, method, input));
    },
    async sendOrder(key: string, destination: Destination, idempotencyKey: string) {
      const row = object(await request('orders', '', 'POST', { subjectKey: key, destination }, idempotencyKey));
      if (row?.simulated !== true || typeof row.id !== 'string' || !recordId.test(row.id)
        || row.destination !== destination || !isOrderStatus(row.status)) throw new SimulatorError();
      return { id: row.id, status: row.status };
    },
    async changeOrder(id: string, key: string, destination: Destination, operation: 'PATCH' | 'DELETE', status: OrderStatus) {
      try {
        const row = object(await request('orders', '/' + id, operation, operation === 'PATCH' ? { status } : undefined));
        if (row?.simulated !== true || row.id !== id || row.subjectKey !== key
          || row.destination !== destination || row.status !== status) throw new SimulatorError();
      } catch (error) {
        // Una baja anterior pudo completarse aunque se perdiera la respuesta.
        if (!(operation === 'DELETE' && error instanceof SimulatorError && error.status === 404)) throw error;
      }
    },
    async sendPharmacy(key: string, input: PharmacyFields, idempotencyKey: string) {
      const row = pharmacyRecord(await request('pharmacy', '', 'POST', { subjectKey: key, ...input }, idempotencyKey), key);
      if (Object.entries(input).some(([field, expected]) => row[field as keyof PharmacyFields] !== expected)) throw new SimulatorError();
      return row;
    },
    async patchPharmacy(id: string, key: string, patch: PharmacyChange) {
      const row = pharmacyRecord(await request('pharmacy', '/' + id, 'PATCH', patch), key);
      if (row.id !== id || Object.entries(patch).some(([field, expected]) => row[field as keyof PharmacyChange] !== expected)) throw new SimulatorError();
      return row;
    },
    async deletePharmacy(id: string, key: string) {
      try {
        const row = pharmacyRecord(await request('pharmacy', '/' + id, 'DELETE'), key);
        if (row.id !== id || row.status !== 'cancelada') throw new SimulatorError();
      } catch (error) {
        if (!(error instanceof SimulatorError && error.status === 404)) throw error;
      }
    },
    async queryPharmacy(key: string) {
      const result = object(await request('pharmacy', '/query', 'POST', { subjectKey: key }));
      if (result?.simulated !== true || !Array.isArray(result.records)) throw new SimulatorError();
      return result.records.map(row => pharmacyRecord(row, key));
    },
  };
}

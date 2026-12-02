import { createSimulatorClient } from '../services/client';
import type { Service } from '../services/types';
import type { Profiles } from './types';

export function createPatientProfiles(fetcher = fetch) {
  const client = createSimulatorClient(fetcher);
  async function query<S extends Service>(service: S, dni: string) {
    try {
      const result = await client.query(service, dni);
      return result.available ? { status: 'available', data: result.data } as const : { status: 'absent' } as const;
    } catch {
      return { status: 'error' } as const;
    }
  }
  return async (dni: string): Promise<Profiles> => {
    const [insurance, hc] = await Promise.all([query('insurance', dni), query('hc', dni)]);
    return { insurance, hc };
  };
}

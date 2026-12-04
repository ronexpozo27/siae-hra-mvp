import { createSimulatorClient } from '../services/client';
import type { Service } from '../services/types';
import type { Profiles } from './types';

export async function patientProfile<S extends Service>(client: ReturnType<typeof createSimulatorClient>, service: S, dni: string) {
  try {
    const result = await client.query(service, dni);
    return result.available ? { status: 'available', data: result.data } as const : { status: 'absent' } as const;
  } catch {
    return { status: 'error' } as const;
  }
}

export function createPatientProfiles(fetcher = fetch) {
  const client = createSimulatorClient(fetcher);
  return async (dni: string): Promise<Profiles> => {
    const [insurance, hc] = await Promise.all([patientProfile(client, 'insurance', dni), patientProfile(client, 'hc', dni)]);
    return { insurance, hc };
  };
}

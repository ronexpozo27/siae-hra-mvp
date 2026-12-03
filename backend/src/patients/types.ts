import type { ClinicalHistory } from '../services/types';
export type External<T> = { status: 'available'; data: T } | { status: 'absent' | 'error' };
export type Profiles = { insurance: External<{ insurer: string }>; hc: External<ClinicalHistory> };

import type { ClinicalHistory, InsuranceData } from '../services/types';
export type External<T> = { status: 'available'; data: T } | { status: 'absent' | 'error' };
export type Profiles = { insurance: External<InsuranceData>; hc: External<ClinicalHistory> };

import type { OrderStatus, Priority } from '../orders/types';

export const sections = ['Triaje', 'Tópico de medicina', 'Tópico de cirugía', 'Observación',
  'Sala de reanimación', 'Pediatría', 'Otra sección'] as const;
export const pharmacyLabels = ['section', 'room', 'bed', 'medication'] as const;
export type PharmacyFields = Record<typeof pharmacyLabels[number], string> & { quantity: number };
export type PharmacyChange = Partial<PharmacyFields & { status: OrderStatus }>;
export type PharmacyRequest = PharmacyFields & {
  id: string; dni: string; patient: string; reference: string; priority: Priority; notes: string;
  status: OrderStatus; externalId: string | null; actor: string; createdAt: string; simulated: true;
  pendingAction: 'send' | 'update' | 'delete' | null; syncFailed: boolean;
};

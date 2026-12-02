export const destinations = {
  lab: 'Laboratorio', blood: 'Banco de sangre', img: 'Imágenes', pharmacy: 'Farmacia',
} as const;
export type Destination = keyof typeof destinations;
export const orderStatuses = {
  pendiente: 'Pendiente', atendida: 'Atendida', cancelada: 'Cancelada',
} as const;
export type OrderStatus = keyof typeof orderStatuses;
export const priorities = ['Normal', 'Urgente'] as const;
export type Priority = typeof priorities[number];
export type Order = {
  id: string; dni: string; patient: string; destination: Destination; detail: string; priority: Priority;
  notes: string; status: OrderStatus; externalId: string | null; actor: string; createdAt: string; simulated: true;
  pendingAction: 'send' | 'status' | 'delete' | null; syncFailed: boolean;
};

export function isDestination(value: unknown): value is Destination {
  return typeof value === 'string' && Object.hasOwn(destinations, value);
}

export function isOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === 'string' && Object.hasOwn(orderStatuses, value);
}

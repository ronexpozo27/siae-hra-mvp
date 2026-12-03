export const services = ['hc', 'lab', 'img', 'insurance'] as const;
export type Service = typeof services[number];

export const catalog = {
  insurer: ['SIS', 'EsSalud', 'MAPFRE', 'Pacífico', 'Rímac', 'La Positiva', 'Sanitas', 'Otra'],
  type: ['Evaluación simulada', 'Control simulado', 'Seguimiento simulado'],
  exam: ['Hemograma simulado', 'Panel simulado de laboratorio'],
  result: ['Resultado ficticio A', 'Resultado ficticio B'],
  study: ['Radiografía simulada', 'Ecografía simulada', 'Tomografía simulada', 'Resonancia magnética simulada'],
  report: ['Informe ficticio A', 'Informe ficticio B', 'Ejemplo académico sin interpretación diagnóstica'],
} as const;

export type ClinicalHistory = {
  attentions: { date: string; type: string }[];
  summary?: {
    code: string;
    bloodGroup: string;
    rh: string;
    allergies: string[];
    reviewCount: number;
    medications: { date: string; name: string }[];
    background: string;
  };
};

export type LabPanel = {
  code: string;
  date: string;
  groups: { name: string; rows: { exam: string; result: string; unit: string }[] }[];
};

export type ImageReference = {
  code: string;
  dataset: 'organamnist' | 'breastmnist' | 'pneumoniamnist' | 'figshare-brain-mri';
  asset: string;
};

export type ServiceData = {
  hc: ClinicalHistory;
  lab: { results: { date: string; exam: string; result: string; status: 'disponible' }[]; panel?: LabPanel };
  img: { reports: { date: string; study: string; report: string }[]; image?: ImageReference };
  insurance: { insurer: string };
};

export type ProfileInput<S extends Service = Service> =
  { available: true; data: ServiceData[S] } | { available: false; data: null };
export type Profile<S extends Service = Service> = ProfileInput<S> & { simulated: true; version: number };
export type SimulatedRecord = Profile & { id: string; dni: string | null };
export type Outcome = 'Disponible' | 'No disponible' | 'Error de integración';
export type Consultation = {
  id: string;
  createdAt: string;
  patient: string | null;
  dni: string | null;
  actor: string;
  outcome: Outcome;
};

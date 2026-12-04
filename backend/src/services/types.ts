export const services = ['hc', 'lab', 'img', 'insurance'] as const;
export type Service = typeof services[number];

export const catalog = {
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

export const imageModalities = {
  tac: { label: 'Tomografías (TAC)', dataset: 'organamnist' },
  eco: { label: 'Ecografías', dataset: 'breastmnist' },
  rx: { label: 'Radiografías', dataset: 'pneumoniamnist' },
  rm: { label: 'Resonancias magnéticas', dataset: 'figshare-brain-mri' },
} as const;

export type ImageModality = keyof typeof imageModalities;
export type ImageResult = Profile<'img'> & { modality: ImageModality };

export type ImageReference = {
  code: string;
  dataset: 'organamnist' | 'breastmnist' | 'pneumoniamnist' | 'figshare-brain-mri';
  asset: string;
};

export type InsurancePlan = {
  code: string; name: string; kind: string; description: string; coverage: string; sourceUrl: string;
};
export type InsuranceData = { insurer: string; plan?: InsurancePlan; uninsured?: true };
export type ProfileWrite = ProfileInput | { available: true; data: { code: string } };

export type ServiceData = {
  hc: ClinicalHistory;
  lab: { results: { date: string; exam: string; result: string; status: 'disponible' }[]; panel?: LabPanel };
  img: { reports: { date: string; study: string; report: string }[]; image?: ImageReference };
  insurance: InsuranceData;
};

export type ProfileInput<S extends Service = Service> =
  { available: true; data: ServiceData[S] } | { available: false; data: null };
export type Profile<S extends Service = Service> = ProfileInput<S> & { simulated: true; version: number };
export type SimulatedRecord = Profile & { id: string; dni: string | null; modality?: ImageModality | '' };
export type Outcome = 'Disponible' | 'No disponible' | 'Error de integración';
export type Consultation = {
  id: string;
  createdAt: string;
  patient: string | null;
  dni: string | null;
  actor: string;
  outcome: Outcome;
};

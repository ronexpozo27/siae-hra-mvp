export type HealthStatus = 'operational' | 'unavailable' | 'error';

export type DashboardMetrics = {
  activeUsers: number;
  patients: number;
  admitted: number;
  discharged: number;
  severity: { mild: number; moderate: number; severe: number };
  insurance: { insured: number; uninsured: number; unknown: number };
  counts: {
    hc: number; lab: number; img: number; insurance: number;
    prescriptions: number; orders: number; pharmacy: number; audit: number;
  };
  daily: { day: string; registrations: number; discharges: number | null }[];
  trackingStartedAt: string | null;
};

export type DashboardSummary = {
  metrics: DashboardMetrics | null;
  infrastructure: { postgres: HealthStatus; redis: HealthStatus; simulator: HealthStatus };
  updatedAt: string;
};

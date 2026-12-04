import type { Pool } from 'pg';
import { checkRedis } from '../infrastructure';
import type { DashboardMetrics, DashboardSummary, HealthStatus } from './types';

const aggregate = `
  WITH patient_totals AS (
    SELECT count(*)::int AS patients,
      count(*) FILTER (WHERE condition = 'Internado')::int AS admitted,
      count(*) FILTER (WHERE condition = 'En alta')::int AS discharged,
      count(*) FILTER (WHERE severity = 'Leve')::int AS mild,
      count(*) FILTER (WHERE severity = 'Medio')::int AS moderate,
      count(*) FILTER (WHERE severity = 'Grave')::int AS severe,
      count(*) FILTER (WHERE insurance_at_registration->>'status' = 'available'
        AND insurance_at_registration #>> '{data,uninsured}' IS DISTINCT FROM 'true')::int AS insured,
      count(*) FILTER (WHERE insurance_at_registration->>'status' = 'available'
        AND insurance_at_registration #>> '{data,uninsured}' = 'true')::int AS uninsured
    FROM siae_hra.patients WHERE deleted_at IS NULL
  ), audit_totals AS (
    SELECT count(*)::int AS audit,
      count(*) FILTER (WHERE module = 'hc' AND action IN ('manual_query', 'automatic_query') AND outcome IN ('available', 'absent'))::int AS hc,
      count(*) FILTER (WHERE module = 'lab' AND action IN ('manual_query', 'automatic_query') AND outcome IN ('available', 'absent'))::int AS lab,
      count(*) FILTER (WHERE module = 'img' AND action IN ('manual_query', 'automatic_query') AND outcome IN ('available', 'absent'))::int AS img,
      count(*) FILTER (WHERE module = 'insurance' AND action IN ('manual_query', 'automatic_query') AND outcome IN ('available', 'absent'))::int AS insurance
    FROM siae_hra.audit_events
  ), dashboard_window AS (
    SELECT (now() AT TIME ZONE 'America/Lima')::date AS today,
      (SELECT applied_at FROM public.schema_migrations WHERE filename = '012_dashboard_discharges.sql') AS started_at
  ), day_counts AS (
    SELECT (created_at AT TIME ZONE 'America/Lima')::date AS day, count(*)::int AS registrations
    FROM siae_hra.patients
    WHERE created_at >= ((SELECT today - 6 FROM dashboard_window)::timestamp AT TIME ZONE 'America/Lima')
    GROUP BY 1
  ), daily AS (
    SELECT w.today - n AS day, w.started_at, coalesce(p.registrations, 0) AS registrations,
      CASE WHEN w.today - n >= (w.started_at AT TIME ZONE 'America/Lima')::date THEN coalesce(d.total, 0) END AS discharges
    FROM dashboard_window w CROSS JOIN generate_series(0, 6) AS n
    LEFT JOIN day_counts p ON p.day = w.today - n
    LEFT JOIN siae_hra.daily_discharges d ON d.day = w.today - n
  )
  SELECT p.patients, p.admitted, p.discharged,
    (SELECT count(*)::int FROM siae_hra.users WHERE deleted_at IS NULL AND siae_hra.effective_access(active, access_start_date, access_end_date, $1::date)) AS "activeUsers",
    jsonb_build_object('mild', p.mild, 'moderate', p.moderate, 'severe', p.severe) AS severity,
    jsonb_build_object('insured', p.insured, 'uninsured', p.uninsured,
      'unknown', p.patients - p.insured - p.uninsured) AS insurance,
    jsonb_build_object('hc', a.hc, 'lab', a.lab, 'img', a.img, 'insurance', a.insurance, 'audit', a.audit,
      'prescriptions', (SELECT count(*)::int FROM siae_hra.prescriptions WHERE deleted_at IS NULL),
      'orders', (SELECT count(*)::int FROM siae_hra.orders WHERE deleted_at IS NULL),
      'pharmacy', (SELECT count(*)::int FROM siae_hra.pharmacy_requests WHERE deleted_at IS NULL)) AS counts,
    (SELECT started_at FROM dashboard_window) AS "trackingStartedAt",
    (SELECT jsonb_agg(jsonb_build_object('day', day, 'registrations', registrations, 'discharges', discharges) ORDER BY day)
      FROM daily) AS daily
  FROM patient_totals p CROSS JOIN audit_totals a
`;

export async function dashboardSummary(pool: Pool, simulatorHealth: () => Promise<HealthStatus>, today: string): Promise<DashboardSummary> {
  const [metrics, postgres, redis, simulator] = await Promise.allSettled([
    pool.query<DashboardMetrics>(aggregate, [today]).then(result => result.rows[0]),
    pool.query('SELECT 1'),
    checkRedis(),
    simulatorHealth(),
  ]);
  return {
    metrics: metrics.status === 'fulfilled' ? metrics.value : null,
    infrastructure: {
      postgres: postgres.status === 'fulfilled' ? 'operational' : 'error',
      redis: redis.status === 'fulfilled' ? (redis.value ? 'operational' : 'unavailable') : 'error',
      simulator: simulator.status === 'fulfilled' ? simulator.value : 'error',
    },
    updatedAt: new Date().toISOString(),
  };
}

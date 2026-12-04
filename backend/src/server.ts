import express from 'express';
import { resolve } from 'node:path';
import { checkRedis, createDatabasePool } from './infrastructure';
import { authRouter, requestHasTrustedOrigin } from './auth/router';
import { createSessions } from './auth/session';
import { authorizeModule, authorizeRole } from './access/authorize';
import { modules } from './access/modules';
import { usersRouter } from './users/router';
import { authorizedPrivateDeployment, configuredIdentityLookup } from './identity/lookup';
import { identityRouter } from './identity/router';
import { patientsRouter } from './patients/router';
import { createPatientProfiles } from './patients/profiles';
import { createSimulatorClient } from './services/client';
import { serviceRouter } from './services/router';
import { services } from './services/types';
import { prescriptionsRouter } from './prescriptions/router';
import { ordersRouter } from './orders/router';
import { pharmacyRouters } from './pharmacy/router';
import { createAuditRecorder } from './audit/recorder';
import { auditRouter } from './audit/router';
import { dashboardSummary } from './dashboard/summary';

const frontendPath = resolve(__dirname, '../frontend/browser');

export function createApp(lookup = configuredIdentityLookup(), profiles = createPatientProfiles(), simulator = createSimulatorClient(), clock = () => new Date()) {
  const app = express();
  const database = createDatabasePool();
  const sessions = createSessions(database, clock);
  const audit = createAuditRecorder(database, sessions.configured ? sessions.digest : undefined);
  database.on('error', () => console.error('Conexión inactiva de PostgreSQL interrumpida.'));

  app.get('/healthz', (_request, response) => {
    response.json({ status: 'ok' });
  });

  app.get('/readyz', async (_request, response) => {
    const [postgresResult, redisResult] = await Promise.allSettled([
      database.query('SELECT 1'),
      checkRedis(),
    ]);
    const postgres = postgresResult.status === 'fulfilled';
    const redis = redisResult.status === 'fulfilled' && redisResult.value;
    const ready = postgres && redis;

    response.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'unavailable',
      postgres,
      redis,
    });
  });

  app.get('/api/v1/dashboard/summary', authorizeRole(sessions, 'ADMIN_TI'), async (_request, response) => {
    response.json(await dashboardSummary(database, () => simulator.health(), sessions.today()));
  });

  app.use('/api/v1/auth', audit('auth'), authRouter(database, sessions));
  for (const module of modules) {
    const authorize = authorizeModule(sessions, module.id);
    app.post('/api/v1/navigation/' + module.id, audit(module.id, { navigation: true }), authorize, (request, response) => {
      if (!requestHasTrustedOrigin(request)) {
        response.status(403).json({ error: 'Origen no permitido.' });
        return;
      }
      response.sendStatus(204);
    });
    for (const path of module.api) {
      const integration = path.startsWith('/services/') || ['/identity', '/orders', '/pharmacy-requests'].includes(path);
      app.use('/api/v1' + path, audit(module.id, { integration }), authorize);
    }
  }
  app.use('/api/v1/users', usersRouter(database, sessions));
  app.use('/api/v1/identity', identityRouter(lookup));
  app.use('/api/v1/patients', patientsRouter(database, lookup, profiles, simulator));
  app.use('/api/v1/prescriptions', prescriptionsRouter(database));
  app.use('/api/v1/orders', ordersRouter(database, simulator));
  const pharmacy = pharmacyRouters(database, simulator);
  app.use('/api/v1/pharmacy-requests', pharmacy.management);
  app.use('/api/v1/services/pharmacy', pharmacy.service);
  for (const service of services) app.use('/api/v1/services/' + service, serviceRouter(database, service, simulator));
  app.use('/api/v1/audit', auditRouter(database));
  app.use('/api/v1', (_request, response) => response.status(404).json({ error: 'Ruta no implementada.' }));
  app.use(express.static(frontendPath));
  app.get(['/login', '/acceso-denegado', ...modules.map(module => '/' + module.path)], (_request, response) => {
    response.sendFile(resolve(frontendPath, 'index.html'));
  });

  return { app, closeDatabase: () => database.end() };
}

if (require.main === module) {
  const { app } = createApp();
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.IDENTITY_MODE === 'endpoint-live' && !authorizedPrivateDeployment() ? '127.0.0.1' : undefined;
  app.listen({ port, host }, () => {
    console.log(`SIAE-HRA escucha en el puerto ${port}`);
  });
}

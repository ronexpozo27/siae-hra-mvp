import express from 'express';
import { resolve } from 'node:path';
import { checkRedis, createDatabasePool } from './infrastructure';
import { authRouter } from './auth/router';

const frontendPath = resolve(__dirname, '../frontend/browser');

export function createApp() {
  const app = express();
  const database = createDatabasePool();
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

  app.use('/api/v1/auth', authRouter(database));
  app.use(express.static(frontendPath));

  return { app, closeDatabase: () => database.end() };
}

if (require.main === module) {
  const { app } = createApp();
  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, () => {
    console.log(`SIAE-HRA escucha en el puerto ${port}`);
  });
}

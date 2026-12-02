import { Pool } from 'pg';
import { createClient } from 'redis';

export function createDatabasePool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  const localConfig = {
    host: '127.0.0.1',
    port: Number(process.env.POSTGRES_PORT ?? 15432),
    database: process.env.POSTGRES_DB ?? 'siae_hra',
    user: process.env.POSTGRES_USER ?? 'siae_hra',
    password: process.env.POSTGRES_PASSWORD,
  };

  return new Pool({
    ...(connectionString ? { connectionString } : localConfig),
    connectionTimeoutMillis: 2000,
    query_timeout: 2000,
  });
}

export async function withRedis<T>(operation: (client: ReturnType<typeof createClient>) => Promise<T>): Promise<T> {
  const client = createClient({
    url: process.env.REDIS_URL || `redis://127.0.0.1:${process.env.REDIS_PORT ?? 16379}`,
    socket: { connectTimeout: 2000, socketTimeout: 2000, reconnectStrategy: false },
  });

  client.on('error', () => {
    // La promesa de conexión o del PING comunica el fallo a /readyz.
  });

  try {
    await client.connect();
    return await operation(client);
  } finally {
    if (client.isOpen) client.destroy();
  }
}

export function checkRedis(): Promise<boolean> {
  return withRedis(async client => (await client.ping()) === 'PONG');
}

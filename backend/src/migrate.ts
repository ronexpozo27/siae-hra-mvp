import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createDatabasePool } from './infrastructure';

async function migrate(): Promise<void> {
  const directory = resolve(__dirname, '../../database/migrations');
  const files = (await readdir(directory)).filter((file) => /^\d+_.+\.sql$/.test(file)).sort();
  if (files.length === 0) throw new Error('No hay migraciones SQL.');

  const pool = createDatabasePool();

  try {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(637915432)');
      await client.query(`
        CREATE TABLE IF NOT EXISTS public.schema_migrations (
          filename text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `);

      const applied = await client.query<{ filename: string }>(
        'SELECT filename FROM public.schema_migrations',
      );
      const appliedFiles = new Set(applied.rows.map(({ filename }) => filename));

      for (const file of files) {
        if (appliedFiles.has(file)) continue;
        await client.query(await readFile(resolve(directory, file), 'utf8'));
        await client.query('INSERT INTO public.schema_migrations (filename) VALUES ($1)', [file]);
      }

      await client.query('COMMIT');
      console.log('Migraciones de PostgreSQL al día.');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

migrate().catch(() => {
  console.error('No se pudieron aplicar las migraciones de PostgreSQL.');
  process.exitCode = 1;
});

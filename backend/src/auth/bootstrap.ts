import { createDatabasePool } from '../infrastructure';
import { hashPassword, normalizeUsername } from './passwords';

async function bootstrapAdmin(): Promise<void> {
  const username = normalizeUsername(process.env.BOOTSTRAP_ADMIN_USERNAME);
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!username || !password || password.length < 12 || Buffer.byteLength(password, 'utf8') > 256) {
    console.error('Configura un usuario válido y una contraseña de 12 caracteres o más mediante variables de entorno.');
    process.exitCode = 1;
    return;
  }

  const passwordHash = await hashPassword(password);
  const pool = createDatabasePool();
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('LOCK TABLE siae_hra.users IN SHARE ROW EXCLUSIVE MODE');
      const result = await client.query(`
        INSERT INTO siae_hra.users (username, password_hash, role)
        SELECT $1, $2, 'ADMIN_TI'
        WHERE NOT EXISTS (SELECT 1 FROM siae_hra.users WHERE role = 'ADMIN_TI')
        ON CONFLICT (username) DO NOTHING
      `, [username, passwordHash]);
      await client.query('COMMIT');
      if (!result.rowCount) {
        console.error('La cuenta inicial ya existe o el usuario está ocupado.');
        process.exitCode = 1;
        return;
      }
      console.log('Cuenta administrativa inicial creada.');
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

bootstrapAdmin().catch(() => {
  console.error('No se pudo inicializar la cuenta administrativa.');
  process.exitCode = 1;
});

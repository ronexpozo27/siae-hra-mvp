import { createHmac } from 'node:crypto';
import type { Request } from 'express';
import type { Pool } from 'pg';
import type { SessionUser } from '../access/modules';
import { withRedis } from '../infrastructure';

export const cookieName = 'siae_session';

export function createSessions(database: Pool) {
  const secret = process.env.SESSION_SECRET ?? '';
  const configured = /^[0-9a-f]{64}$/i.test(secret);
  const digest = (value: string) => createHmac('sha256', Buffer.from(secret, 'hex')).update(value).digest('hex');

  function tokenHash(request: Request): string | undefined {
    const matches = request.get('cookie')?.split(';').map(value => value.trim())
      .filter(value => value.startsWith(cookieName + '='));
    const token = matches?.length === 1 ? matches[0].slice(cookieName.length + 1) : undefined;
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) return digest('session:' + token);
  }

  async function read(request: Request): Promise<SessionUser | undefined> {
    const hash = tokenHash(request);
    if (!hash) return;
    if (!configured) throw new Error('Autenticación no disponible.');
    const revoked = await withRedis(client => client.get('siae:auth:revoked:' + hash)).catch(() => null);
    if (revoked) return;

    const { rows: [user] } = await database.query<SessionUser>(`
      SELECT u.id, u.username, u.role, u.display_name AS "displayName"
      FROM siae_hra.sessions s JOIN siae_hra.users u ON s.user_id = u.id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.active
    `, [hash]);
    return user;
  }

  return { configured, digest, tokenHash, read };
}

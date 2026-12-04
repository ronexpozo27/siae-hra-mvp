import { createHmac } from 'node:crypto';
import type { Request } from 'express';
import type { Pool } from 'pg';
import type { SessionUser } from '../access/modules';
import { withRedis } from '../infrastructure';

import { limaDate } from './access-period';

export const cookieName = 'siae_session';

export function createSessions(database: Pool, clock = () => new Date()) {
  const secret = process.env.SESSION_SECRET ?? '';
  const configured = /^[0-9a-f]{64}$/i.test(secret);
  const digest = (value: string) => createHmac('sha256', Buffer.from(secret, 'hex')).update(value).digest('hex');

  function tokenHash(request: Request): string | undefined {
    const matches = request.get('cookie')?.split(';').map(value => value.trim())
      .filter(value => value.startsWith(cookieName + '='));
    const token = matches?.length === 1 ? matches[0].slice(cookieName.length + 1) : undefined;
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) return digest('session:' + token);
  }

  const today = () => limaDate(clock());

  async function read(request: Request): Promise<SessionUser | undefined> {
    const hash = tokenHash(request);
    if (!hash) return;
    if (!configured) throw new Error('Autenticación no disponible.');
    const revoked = await withRedis(client => client.get('siae:auth:revoked:' + hash)).catch(() => null);
    if (revoked) return;

    const { rows: [user] } = await database.query<SessionUser>(`
      WITH expired AS (
        UPDATE siae_hra.sessions
        SET revoked_at = now()
        WHERE revoked_at IS NULL AND user_id = (
          SELECT u.id FROM siae_hra.sessions s JOIN siae_hra.users u ON u.id = s.user_id
          WHERE s.token_hash = $1 AND u.access_end_date < $2::date
        )
      )
      SELECT u.id, u.username, u.role, u.display_name AS "displayName"
      FROM siae_hra.sessions s JOIN siae_hra.users u ON s.user_id = u.id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.deleted_at IS NULL
        AND siae_hra.effective_access(u.active, u.access_start_date, u.access_end_date, $2::date)
    `, [hash, today()]);
    return user;
  }

  return { configured, digest, tokenHash, read, today };
}

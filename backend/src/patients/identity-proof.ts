import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Identity, IdentityNames } from '../identity/provider';

type Source = 'A' | 'B' | 'stub' | 'endpoint' | 'endpoint-stub' | 'apiperu';
type ProofIdentity = IdentityNames & Partial<Pick<Identity, 'birthDate' | 'sex'>>;
const validity = 10 * 60 * 1000;

export function issueProof(actor: string, identity: ProofIdentity, source: Source): string | undefined {
  return sign(actor, identity, source, Date.now() + validity);
}

function sign(actor: string, identity: ProofIdentity, source: Source, expiry: number): string | undefined {
  const secret = process.env.SESSION_SECRET ?? '';
  if (!/^[0-9a-f]{64}$/i.test(secret)) return;
  const manualDemographics = source === 'endpoint' || source === 'endpoint-stub' || source === 'apiperu';
  const mac = createHmac('sha256', Buffer.from(secret, 'hex')).update(JSON.stringify([
    'patient-identity-v1', actor, source, expiry, identity.dni, identity.names, identity.surnames,
    manualDemographics ? null : identity.birthDate, manualDemographics ? null : identity.sex,
  ])).digest('hex');
  return `${source}.${expiry}.${mac}`;
}

export function proofSource(proof: unknown, actor: string, identity: Identity): Source | undefined {
  if (typeof proof !== 'string') return;
  const parts = /^(A|B|stub|endpoint|endpoint-stub|apiperu)\.(\d{13})\.[0-9a-f]{64}$/.exec(proof);
  if (!parts || Number(parts[2]) <= Date.now()) return;
  const source = parts[1] as Source;
  const expected = sign(actor, identity, source, Number(parts[2]));
  if (expected && timingSafeEqual(Buffer.from(proof), Buffer.from(expected))) return source;
}

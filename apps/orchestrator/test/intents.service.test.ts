import { Keypair } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it } from 'vitest';

import type { IntentsRepository, NewIntent } from '../src/db/intents.repository';
import { IntentsService, IntentValidationError } from '../src/intents/intents.service';
import { FakeVault } from './fakes';
import { signed, VAULT_ID } from './helpers';

describe('IntentsService.submit', () => {
  let vault: FakeVault;
  let inserted: NewIntent[];
  let svc: IntentsService;
  let client: Keypair;

  beforeEach(() => {
    vault = new FakeVault();
    inserted = [];
    const repo = {
      insert: async (i: NewIntent) => {
        inserted.push(i);
        return { ...i, status: 'RECEIVED' };
      },
    } as unknown as IntentsRepository;
    svc = new IntentsService(repo, vault, { vaultContractId: VAULT_ID, minLeadSec: 100, maxLifetimeSec: 600 });
    client = Keypair.random();
    vault.signers.set(client.publicKey(), Buffer.from(client.rawPublicKey()));
  });

  const reject = (body: unknown, msg: RegExp) =>
    expect(svc.submit(body as never)).rejects.toSatisfy(
      (e: unknown) => e instanceof IntentValidationError && msg.test((e as Error).message),
    );

  it('records a valid intent with a recomputed hash', async () => {
    const s = signed(client);
    await svc.submit({ intent: s.intent, signature: s.signature });
    expect(inserted).toHaveLength(1);
    expect(inserted[0].intent_hash).toBe(s.intent_hash);
    expect(inserted[0].dest_wallet).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  });

  it('ignores a caller-supplied hash', async () => {
    const s = signed(client);
    await svc.submit({ ...s, intent_hash: '00'.repeat(32) } as never);
    expect(inserted[0].intent_hash).toBe(s.intent_hash);
  });

  it('rejects a bad signature', async () => {
    const s = signed(client);
    const forged = signed(Keypair.random(), { client: client.publicKey() } as never);
    await reject({ intent: s.intent, signature: forged.signature }, /invalid signature/);
  });

  it('rejects a tampered field', async () => {
    const s = signed(client);
    await reject({ intent: { ...s.intent, amount: '20000000' }, signature: s.signature }, /invalid signature/);
  });

  it('rejects an unregistered client', async () => {
    const stranger = Keypair.random();
    const s = signed(stranger);
    await reject({ intent: s.intent, signature: s.signature }, /deposit first/);
  });

  it('rejects amounts not divisible by 10', async () => {
    const s = signed(client);
    await reject({ intent: { ...s.intent, amount: '1005' }, signature: s.signature }, /multiple of 10/);
  });

  it('rejects the wrong vault and chain', async () => {
    const other = signed(client, { vault: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA' });
    await reject({ intent: other.intent, signature: other.signature }, /not this vault/);
    const base = signed(client, { destChain: 'base' });
    await reject({ intent: base.intent, signature: base.signature }, /unsupported dest_chain/);
  });

  it('rejects expiry too close or too far', async () => {
    const now = Math.floor(Date.now() / 1000);
    const soon = signed(client, { expiry: BigInt(now + 50) });
    await reject({ intent: soon.intent, signature: soon.signature }, /at least/);
    const far = signed(client, { expiry: BigInt(now + 3600) });
    await reject({ intent: far.intent, signature: far.signature }, /at most/);
  });

  it('rejects malformed bodies', async () => {
    await reject(undefined, /body must be/);
    await reject({ intent: {} }, /body must be/);
    const s = signed(client);
    await reject({ intent: s.intent, signature: 'abc' }, /64 bytes/);
  });
});

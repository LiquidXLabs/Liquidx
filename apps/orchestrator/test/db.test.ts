/**
 * Postgres-backed tests. Uses TEST_DATABASE_URL (default: local socket, db `liquidx_test`)
 * and recreates the schema for each run.
 */
import { Keypair } from '@stellar/stellar-sdk';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { inTransaction, migrate } from '../src/db/db';
import { ClientBusyError, DuplicateIntentError, IntentsRepository, type NewIntent } from '../src/db/intents.repository';
import { ExecutorService } from '../src/executor/executor.service';
import {
  AlreadyDrippedError,
  FaucetInputError,
  FaucetLimitError,
  FaucetService,
  type FaucetSender,
} from '../src/faucet/faucet.service';
import { IntentProcessor } from '../src/executor/processor';
import { SweeperService } from '../src/sweeper/sweeper.service';
import type { AppConfig } from '../src/config';
import { FakeAllocation, FakeVault } from './fakes';
import { rowFor, signed } from './helpers';

const url = process.env.TEST_DATABASE_URL ?? 'postgresql:///liquidx_test?host=/tmp';
let pool: Pool;
let repo: IntentsRepository;

function newIntent(client: Keypair, nonce = 1n, expiryIn = 300): NewIntent {
  const r = rowFor(signed(client, { nonce, expiry: BigInt(Math.floor(Date.now() / 1000) + expiryIn) }));
  const { intent_hash, client: c, amount, fee, expiry, dest_wallet, nonce: n, signature, intent_json } = r;
  return { intent_hash, client: c, amount, fee, expiry, dest_wallet, nonce: n, signature, intent_json };
}

beforeAll(async () => {
  pool = new Pool({ connectionString: url });
  await pool.query('DROP TABLE IF EXISTS intents, faucet_drips, schema_migrations');
  await migrate(pool);
  repo = new IntentsRepository(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await pool.query('TRUNCATE intents');
});

describe('intents table', () => {
  it('allows only one in-flight intent per client', async () => {
    const client = Keypair.random();
    await repo.insert(newIntent(client, 1n));
    await expect(repo.insert(newIntent(client, 2n))).rejects.toBeInstanceOf(ClientBusyError);

    // Another client is unaffected.
    await repo.insert(newIntent(Keypair.random(), 1n));
  });

  it('lists recent intents, optionally for one client', async () => {
    const a = Keypair.random();
    const b = Keypair.random();
    await repo.insert(newIntent(a, 1n));
    await repo.insert(newIntent(b, 1n));
    expect(await repo.listRecent(10)).toHaveLength(2);
    const onlyA = await repo.listRecent(10, a.publicKey());
    expect(onlyA.map((r) => r.client)).toEqual([a.publicKey()]);
  });

  it('frees the slot once the intent is terminal', async () => {
    const client = Keypair.random();
    const first = await repo.insert(newIntent(client, 1n));
    for (const status of ['SETTLED', 'RELEASED', 'FAILED'] as const) {
      await repo.update(pool, first.intent_hash, { status });
      const next = await repo.insert(newIntent(client, BigInt(Math.floor(Math.random() * 1e9))));
      await repo.update(pool, next.intent_hash, { status: 'FAILED' });
    }
  });

  it('stamps updated_at when a step finishes, not when its transaction began', async () => {
    const row = await repo.insert(newIntent(Keypair.random()));
    await inTransaction(pool, async (db) => {
      await db.query('SELECT pg_sleep(0.3)');
      await repo.update(db, row.intent_hash, { status: 'FAILED' });
    });
    const after = await repo.get(row.intent_hash);
    expect(after!.updated_at.getTime() - row.created_at.getTime()).toBeGreaterThanOrEqual(300);
  });

  it('rejects the same intent twice', async () => {
    const client = Keypair.random();
    const i = newIntent(client);
    await repo.insert(i);
    await repo.update(pool, i.intent_hash, { status: 'SETTLED' });
    await expect(repo.insert(i)).rejects.toBeInstanceOf(DuplicateIntentError);
  });

  it('SKIP LOCKED hands different rows to concurrent workers', async () => {
    await repo.insert(newIntent(Keypair.random()));
    await repo.insert(newIntent(Keypair.random()));
    const a = await pool.connect();
    const b = await pool.connect();
    try {
      await a.query('BEGIN');
      await b.query('BEGIN');
      const now = Math.floor(Date.now() / 1000);
      const ra = await repo.lockNextRunnable(a, now, 70);
      const rb = await repo.lockNextRunnable(b, now, 70);
      expect(ra && rb).toBeTruthy();
      expect(ra!.intent_hash).not.toBe(rb!.intent_hash);
      const b2 = await pool.connect();
      try {
        await b2.query('BEGIN');
        expect(await repo.lockNextRunnable(b2, now, 70)).toBeUndefined();
        await b2.query('ROLLBACK');
      } finally {
        b2.release();
      }
    } finally {
      await a.query('ROLLBACK');
      await b.query('ROLLBACK');
      a.release();
      b.release();
    }
  });

  it('hands RESERVED rows past the allocation cutoff to the sweeper, not the executor', async () => {
    const i = await repo.insert(newIntent(Keypair.random(), 1n, 50));
    await repo.update(pool, i.intent_hash, { status: 'RESERVED' });
    const now = Math.floor(Date.now() / 1000);
    await inTransaction(pool, async (db) => {
      expect(await repo.lockNextRunnable(db, now, 70)).toBeUndefined();
      expect(await repo.lockExpiredReserved(db, now + 50 + 30, 30)).toHaveLength(1);
      expect(await repo.lockExpiredReserved(db, now + 50 + 29, 30)).toHaveLength(0);
    });
  });
});

describe('executor over Postgres', () => {
  const config = { executorIntervalMs: 10, sweeperIntervalMs: 10, releaseGraceSec: 0 } as AppConfig;

  function services(vault: FakeVault, alloc: FakeAllocation) {
    const processor = new IntentProcessor(vault, alloc, { allocateSafetySec: 10, retryDelaySec: 0 });
    return {
      executor: new ExecutorService(pool, repo, processor, config),
      sweeper: new SweeperService(pool, repo, processor, config),
    };
  }

  async function drain(executor: ExecutorService, max = 20) {
    for (let i = 0; i < max && (await executor.runOnce()); i++);
  }

  it('drives an intent to SETTLED and survives a restart mid-flight', async () => {
    const vault = new FakeVault();
    const alloc = new FakeAllocation();
    const i = await repo.insert(newIntent(Keypair.random()));

    // First process: crashes right after the allocation lands, before recording it.
    alloc.crashAfterAllocate = true;
    const first = services(vault, alloc);
    await first.executor.runOnce(); // RESERVED
    await first.executor.runOnce(); // allocate lands, then "crash"
    expect((await repo.get(i.intent_hash))!.status).toBe('RESERVED');

    // Second process resumes from the DB status and asks the chain first.
    const second = services(vault, alloc);
    await drain(second.executor);
    const row = (await repo.get(i.intent_hash))!;
    expect(row.status).toBe('SETTLED');
    expect(row.reserve_tx).toBe('reserve-1');
    expect(row.solana_sig).toBe('sig-1');
    expect(row.settle_tx).toBe('settle-1');
    expect(vault.submits).toEqual({ reserve: 1, settle: 1, release: 0 });
    expect(alloc.submits).toBe(1);
  });

  it('sweeper releases an expired, unallocated reservation', async () => {
    const vault = new FakeVault();
    const alloc = new FakeAllocation();
    const { executor, sweeper } = services(vault, alloc);
    const i = await repo.insert(newIntent(Keypair.random(), 1n, 65)); // inside the allocation cutoff
    await executor.runOnce(); // RESERVED
    expect(await executor.runOnce()).toBe(false); // not runnable for the executor any more

    vault.now = alloc.now = () => Math.floor(Date.now() / 1000) + 1000;
    await pool.query('UPDATE intents SET expiry = $1 WHERE intent_hash = $2', [
      Math.floor(Date.now() / 1000) - 1,
      i.intent_hash,
    ]);
    expect(await sweeper.runOnce()).toBe(1);
    const row = (await repo.get(i.intent_hash))!;
    expect(row.status).toBe('RELEASED');
    expect(row.release_tx).toBe('release-1');
    expect(alloc.submits).toBe(0);
  });
});

describe('faucet over Postgres', () => {
  class FakeSender implements FaucetSender {
    readonly amount = '2';
    paid: string[] = [];
    failWith?: Error;
    async pay(address: string): Promise<string> {
      if (this.failWith) throw this.failWith;
      this.paid.push(address);
      return `hash-${this.paid.length}`;
    }
  }

  beforeEach(async () => {
    await pool.query('TRUNCATE faucet_drips');
  });

  it('pays each address once', async () => {
    const sender = new FakeSender();
    const faucet = new FaucetService(pool, sender, 50);
    const address = Keypair.random().publicKey();
    await expect(faucet.drip(address)).resolves.toEqual({ hash: 'hash-1', amount: '2' });
    await expect(faucet.drip(address)).rejects.toBeInstanceOf(AlreadyDrippedError);
    expect(sender.paid).toEqual([address]);
  });

  it('frees the address when the payment fails, so it can retry', async () => {
    const sender = new FakeSender();
    const faucet = new FaucetService(pool, sender, 50);
    const address = Keypair.random().publicKey();
    sender.failWith = new FaucetInputError('add the USDC trustline first');
    await expect(faucet.drip(address)).rejects.toBeInstanceOf(FaucetInputError);
    sender.failWith = undefined;
    await expect(faucet.drip(address)).resolves.toMatchObject({ hash: 'hash-1' });
  });

  it('rejects bad addresses and stops at the daily limit', async () => {
    const faucet = new FaucetService(pool, new FakeSender(), 1);
    await expect(faucet.drip('not-an-address')).rejects.toBeInstanceOf(FaucetInputError);
    await faucet.drip(Keypair.random().publicKey());
    await expect(faucet.drip(Keypair.random().publicKey())).rejects.toBeInstanceOf(FaucetLimitError);
  });

  it('reports disabled without a sender', () => {
    expect(new FaucetService(pool, undefined, 50).status()).toEqual({ enabled: false });
  });
});

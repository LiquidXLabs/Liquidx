import { Keypair } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it } from 'vitest';

import type { IntentRow, IntentUpdate } from '../src/db/intents.repository';
import { IntentProcessor } from '../src/executor/processor';
import { FakeAllocation, FakeVault, SimulatedCrash } from './fakes';
import { rowFor, signed } from './helpers';

/** Applies an update the way the repository would, so steps can be chained in memory. */
function apply(row: IntentRow, u: IntentUpdate): IntentRow {
  const { retryInSec: _retry, ...fields } = u;
  return { ...row, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) };
}

describe('IntentProcessor', () => {
  let vault: FakeVault;
  let alloc: FakeAllocation;
  let p: IntentProcessor;
  let client: Keypair;

  beforeEach(() => {
    vault = new FakeVault();
    alloc = new FakeAllocation();
    p = new IntentProcessor(vault, alloc, { allocateSafetySec: 10, retryDelaySec: 5 });
    client = Keypair.random();
  });

  async function runToEnd(row: IntentRow, maxSteps = 10): Promise<IntentRow> {
    for (let i = 0; i < maxSteps && ['RECEIVED', 'RESERVED', 'ALLOCATED'].includes(row.status); i++) {
      row = apply(row, await p.step(row));
    }
    return row;
  }

  it('runs RECEIVED -> RESERVED -> ALLOCATED -> SETTLED', async () => {
    let row = rowFor(signed(client));
    row = apply(row, await p.step(row));
    expect(row.status).toBe('RESERVED');
    expect(row.reserve_tx).toBe('reserve-1');
    row = apply(row, await p.step(row));
    expect(row.status).toBe('ALLOCATED');
    expect(row.solana_sig).toBe('sig-1');
    row = apply(row, await p.step(row));
    expect(row.status).toBe('SETTLED');
    expect(row.settle_tx).toBe('settle-1');
    expect(vault.submits).toEqual({ reserve: 1, settle: 1, release: 0 });
    expect(alloc.submits).toBe(1);
  });

  it('converts 7-decimal amounts to 6 decimals for Solana', async () => {
    const row = await runToEnd(rowFor(signed(client, { amount: 12_3456780n })));
    expect(row.status).toBe('SETTLED');
    expect([...alloc.pdas.values()][0].req.amount).toBe(1_234_5678n);
  });

  describe('crash after each submission does not resubmit on restart', () => {
    it('after reserve', async () => {
      vault.crashAfter = 'reserve';
      let row = rowFor(signed(client));
      const u = await p.step(row);
      expect(u.status).toBeUndefined(); // crash: DB still says RECEIVED
      row = apply(row, u);
      expect(row.status).toBe('RECEIVED');

      row = await runToEnd(row);
      expect(row.status).toBe('SETTLED');
      expect(vault.submits.reserve).toBe(1);
      expect(alloc.submits).toBe(1);
    });

    it('after allocate', async () => {
      alloc.crashAfterAllocate = true;
      let row = rowFor(signed(client));
      row = apply(row, await p.step(row)); // RESERVED
      row = apply(row, await p.step(row)); // crash inside allocate
      expect(row.status).toBe('RESERVED');

      row = await runToEnd(row);
      expect(row.status).toBe('SETTLED');
      expect(row.solana_sig).toBe('sig-1');
      expect(alloc.submits).toBe(1);
    });

    it('after settle', async () => {
      vault.crashAfter = 'settle';
      let row = rowFor(signed(client));
      row = apply(row, await p.step(row));
      row = apply(row, await p.step(row));
      row = apply(row, await p.step(row)); // crash inside settle
      expect(row.status).toBe('ALLOCATED');

      row = await runToEnd(row);
      expect(row.status).toBe('SETTLED');
      expect(vault.submits.settle).toBe(1);
    });

    it('after release', async () => {
      const now = Math.floor(Date.now() / 1000);
      let row = rowFor(signed(client, { expiry: BigInt(now + 120) }));
      row = apply(row, await p.step(row)); // RESERVED, never allocated
      vault.crashAfter = 'release';
      row = apply(row, await p.sweep(row));
      expect(row.status).toBe('RESERVED');
      row = apply(row, await p.sweep(row));
      expect(row.status).toBe('RELEASED');
      expect(vault.submits.release).toBe(1);
    });
  });

  it('never allocates before the reservation exists', async () => {
    const row = rowFor(signed(client));
    // Even if the DB row were wrongly marked RESERVED, the processor only reads the PDA here,
    // so check the ordering via the normal path: allocation count is 0 until reserve lands.
    vault.available = 0n;
    const u = await p.step(row);
    expect(u.status).toBe('FAILED');
    expect(u.error).toMatch(/InsufficientAvailable/);
    expect(alloc.submits).toBe(0);
  });

  it('fails an intent that expired before reserve', async () => {
    const now = Math.floor(Date.now() / 1000);
    const u = await p.step(rowFor(signed(client, { expiry: BigInt(now - 1) })));
    expect(u.status).toBe('FAILED');
    expect(vault.submits.reserve).toBe(0);
  });

  it('does not start an allocation past the cutoff', async () => {
    const now = Math.floor(Date.now() / 1000);
    // Inside margin (60) + safety (10).
    let row = rowFor(signed(client, { expiry: BigInt(now + 65) }));
    row = apply(row, await p.step(row));
    expect(row.status).toBe('RESERVED');
    const u = await p.step(row);
    expect(u.status).toBeUndefined();
    expect(u.error).toMatch(/window closed/);
    expect(alloc.submits).toBe(0);
  });

  it('sweeper releases only when there is no allocation', async () => {
    let row = rowFor(signed(client));
    row = apply(row, await p.step(row)); // RESERVED
    const swept = await p.sweep(row);
    expect(swept.status).toBe('RELEASED');
    expect(vault.submits.release).toBe(1);

    // A reservation that was paid is handed back to settle instead.
    const other = Keypair.random();
    vault.signers.set(other.publicKey(), Buffer.from(other.rawPublicKey()));
    let paid = rowFor(signed(other, { nonce: 9n }));
    paid = apply(paid, await p.step(paid));
    paid = apply(paid, await p.step(paid)); // ALLOCATED
    const sweptPaid = await p.sweep({ ...paid, status: 'RESERVED', solana_sig: null });
    expect(sweptPaid.status).toBe('ALLOCATED');
    expect(sweptPaid.solana_sig).toBe('sig-1');
    expect(vault.submits.release).toBe(1);
  });

  it('flags a reservation released after allocation as critical', async () => {
    let row = rowFor(signed(client));
    row = apply(row, await p.step(row));
    row = apply(row, await p.step(row)); // ALLOCATED
    vault.reservations.get(row.intent_hash)!.status = 'Released';
    const u = await p.step(row);
    expect(u.status).toBe('FAILED');
    expect(u.error).toMatch(/CRITICAL/);
  });

  it('keeps transient errors retryable without changing status', async () => {
    const row = rowFor(signed(client));
    vault.getReservation = async () => {
      throw new Error('rpc down');
    };
    const u = await p.step(row);
    expect(u.status).toBeUndefined();
    expect(u.retryInSec).toBe(5);
    expect(u.error).toBe('rpc down');
  });

  it('surfaces SimulatedCrash as a retryable error', async () => {
    vault.crashAfter = 'reserve';
    const u = await p.step(rowFor(signed(client)));
    expect(u.error).toBe(new SimulatedCrash().message);
  });
});

import { intentHash, VaultContractError, type Intent, type Reservation } from '@liquidx/sdk';
import { Keypair } from '@stellar/stellar-sdk';

import type { AllocationChain, AllocationRequest, VaultChain } from '../src/chains';

/** Thrown by a fake after it has applied its effect, as if the process died before recording it. */
export class SimulatedCrash extends Error {
  constructor() {
    super('simulated crash after submit');
  }
}

/** In-memory model of the vault that counts every state-changing submission. */
export class FakeVault implements VaultChain {
  readonly reservations = new Map<string, Reservation>();
  readonly signers = new Map<string, Buffer>();
  readonly submits = { reserve: 0, settle: 0, release: 0 };
  available = 1_000_0000000n;
  crashAfter: keyof FakeVault['submits'] | undefined;
  now = () => Math.floor(Date.now() / 1000);

  async getSigner(client: string) {
    return this.signers.get(client);
  }

  async getReservation(h: Buffer) {
    const r = this.reservations.get(h.toString('hex'));
    return r && { ...r };
  }

  async reserve(intent: Intent, _sig: Buffer) {
    const key = intentHash(intent).toString('hex');
    if (this.reservations.has(key)) throw new VaultContractError(6, 'ReservationExists');
    if (this.now() >= Number(intent.expiry)) throw new VaultContractError(5, 'Expired');
    const total = intent.amount + intent.fee;
    if (this.available < total) throw new VaultContractError(9, 'InsufficientAvailable', 'failedtx');
    this.available -= total;
    this.submits.reserve++;
    this.reservations.set(key, {
      client: intent.client,
      total,
      fee: intent.fee,
      expiry: intent.expiry,
      status: 'Reserved',
    });
    return this.done('reserve', `reserve-${this.submits.reserve}`);
  }

  async settle(h: Buffer) {
    const r = this.reservations.get(h.toString('hex'));
    if (!r) throw new VaultContractError(7, 'ReservationNotFound');
    if (r.status !== 'Reserved') throw new VaultContractError(8, 'InvalidStatus');
    r.status = 'Settled';
    this.submits.settle++;
    return this.done('settle', `settle-${this.submits.settle}`);
  }

  async release(h: Buffer) {
    const r = this.reservations.get(h.toString('hex'));
    if (!r) throw new VaultContractError(7, 'ReservationNotFound');
    if (r.status !== 'Reserved') throw new VaultContractError(8, 'InvalidStatus');
    r.status = 'Released';
    this.available += r.total;
    this.submits.release++;
    return this.done('release', `release-${this.submits.release}`);
  }

  private done(kind: keyof FakeVault['submits'], tx: string): string {
    if (this.crashAfter === kind) {
      this.crashAfter = undefined;
      throw new SimulatedCrash();
    }
    return tx;
  }
}

/** In-memory model of the allocation program: one PDA per intent hash. */
export class FakeAllocation implements AllocationChain {
  readonly expiryMarginSec = 60;
  readonly pdas = new Map<string, { signature: string; req: AllocationRequest }>();
  submits = 0;
  crashAfterAllocate = false;
  now = () => Math.floor(Date.now() / 1000);

  async getAllocation(h: Buffer) {
    const p = this.pdas.get(h.toString('hex'));
    return p && { signature: p.signature };
  }

  async allocate(req: AllocationRequest) {
    const key = req.intentHash.toString('hex');
    if (this.pdas.has(key)) throw new Error('account already in use');
    if (this.now() >= Number(req.expiry) - this.expiryMarginSec) throw new Error('IntentExpired');
    this.submits++;
    const signature = `sig-${this.submits}`;
    this.pdas.set(key, { signature, req });
    if (this.crashAfterAllocate) {
      this.crashAfterAllocate = false;
      throw new SimulatedCrash();
    }
    return signature;
  }
}

export function newClient() {
  return Keypair.random();
}

import { Keypair } from '@stellar/stellar-sdk';
import { VaultClient, type Intent, type Reservation } from '@liquidx/sdk';

import type { VaultChain } from '../chains';

/** Operator-side vault access: simulate, sign with the operator key, submit, poll. */
export class StellarVaultClient implements VaultChain {
  private readonly operator: Keypair;

  constructor(
    readonly client: VaultClient,
    operatorSecret: string,
  ) {
    this.operator = Keypair.fromSecret(operatorSecret);
  }

  get operatorAddress(): string {
    return this.operator.publicKey();
  }

  getSigner(client: string): Promise<Buffer | undefined> {
    return this.client.getSigner(client);
  }

  getReservation(intentHash: Buffer): Promise<Reservation | undefined> {
    return this.client.getReservation(intentHash);
  }

  async reserve(intent: Intent, signature: Buffer): Promise<string> {
    return (await this.client.reserve(this.operator, intent, signature)).hash;
  }

  async settle(intentHash: Buffer): Promise<string> {
    return (await this.client.settle(this.operator, intentHash)).hash;
  }

  async release(intentHash: Buffer): Promise<string> {
    return (await this.client.release(this.operator, intentHash)).hash;
  }
}

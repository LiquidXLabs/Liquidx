import {
  Connection,
  Keypair,
  NONCE_ACCOUNT_LENGTH,
  NonceAccount,
  PublicKey,
  sendAndConfirmTransaction,
  SystemProgram,
  Transaction,
} from '@solana/web3.js';

export interface LeasedNonce {
  account: PublicKey;
  /** Current nonce value, used as the transaction's `recentBlockhash`. */
  value: string;
}

/**
 * A small pool of durable nonce accounts owned by the operator. Addresses are derived with
 * `createAccountWithSeed`, so the pool needs no extra keys and survives restarts.
 *
 * A transaction built on a durable nonce stays valid until the nonce is advanced, so it can be
 * resent byte-for-byte instead of being rebuilt when a blockhash would have expired.
 */
export class NoncePool {
  private readonly free: PublicKey[] = [];
  private readonly waiters: ((pk: PublicKey) => void)[] = [];

  constructor(
    private readonly connection: Connection,
    private readonly operator: Keypair,
    private readonly size: number,
    private readonly seedPrefix = 'liquidx-nonce-',
  ) {}

  async address(i: number): Promise<PublicKey> {
    return PublicKey.createWithSeed(this.operator.publicKey, `${this.seedPrefix}${i}`, SystemProgram.programId);
  }

  /** Creates any missing nonce accounts. */
  async init(): Promise<void> {
    const rent = await this.connection.getMinimumBalanceForRentExemption(NONCE_ACCOUNT_LENGTH);
    for (let i = 0; i < this.size; i++) {
      const account = await this.address(i);
      if (!(await this.connection.getAccountInfo(account))) {
        const tx = new Transaction().add(
          SystemProgram.createNonceAccount({
            fromPubkey: this.operator.publicKey,
            noncePubkey: account,
            basePubkey: this.operator.publicKey,
            seed: `${this.seedPrefix}${i}`,
            authorizedPubkey: this.operator.publicKey,
            lamports: rent,
          }),
        );
        await sendAndConfirmTransaction(this.connection, tx, [this.operator], { commitment: 'confirmed' });
      }
      this.free.push(account);
    }
  }

  async acquire(): Promise<LeasedNonce> {
    const account = this.free.pop() ?? (await new Promise<PublicKey>((r) => this.waiters.push(r)));
    try {
      return { account, value: await this.currentValue(account) };
    } catch (e) {
      this.release(account);
      throw e;
    }
  }

  release(account: PublicKey): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter(account);
    else this.free.push(account);
  }

  async currentValue(account: PublicKey): Promise<string> {
    const info = await this.connection.getAccountInfo(account, 'confirmed');
    if (!info) throw new Error(`nonce account ${account.toBase58()} not found`);
    return NonceAccount.fromAccountData(info.data).nonce;
  }
}

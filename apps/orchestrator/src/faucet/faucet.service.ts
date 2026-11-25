import { StrKey } from '@stellar/stellar-sdk';
import { Pool } from 'pg';

/** Pays test USDC on Stellar. Throws `FaucetInputError` when the recipient cannot receive it. */
export interface FaucetSender {
  readonly amount: string;
  pay(address: string): Promise<string>;
}

export class FaucetDisabledError extends Error {}
export class FaucetInputError extends Error {}
export class AlreadyDrippedError extends Error {}
export class FaucetLimitError extends Error {}

export interface FaucetStatus {
  enabled: boolean;
  /** USDC per drip, as a decimal string. */
  amount?: string;
}

/**
 * Testnet-only onboarding helper: sends each address a small amount of test USDC once, so new users
 * do not need an external faucet. A row is claimed before paying, so concurrent requests cannot both pay.
 */
export class FaucetService {
  constructor(
    private readonly pool: Pool,
    private readonly sender: FaucetSender | undefined,
    private readonly dailyLimit: number,
  ) {}

  status(): FaucetStatus {
    return this.sender ? { enabled: true, amount: this.sender.amount } : { enabled: false };
  }

  async drip(address: string): Promise<{ hash: string; amount: string }> {
    if (!this.sender) throw new FaucetDisabledError('the faucet is not enabled');
    if (typeof address !== 'string' || !StrKey.isValidEd25519PublicKey(address)) {
      throw new FaucetInputError('address must be a Stellar G... address');
    }
    const today = await this.pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM faucet_drips WHERE created_at > now() - interval '1 day'",
    );
    if (Number(today.rows[0].n) >= this.dailyLimit) throw new FaucetLimitError('the daily faucet limit is reached');

    const claimed = await this.pool.query(
      'INSERT INTO faucet_drips(address) VALUES ($1) ON CONFLICT (address) DO NOTHING',
      [address],
    );
    if (claimed.rowCount === 0) throw new AlreadyDrippedError('this address already received test USDC');

    let hash: string;
    try {
      hash = await this.sender.pay(address);
    } catch (e) {
      // Nothing was paid, so the address may try again (for example after adding its trustline).
      await this.pool.query('DELETE FROM faucet_drips WHERE address = $1', [address]);
      throw e;
    }
    await this.pool.query('UPDATE faucet_drips SET tx_hash = $2 WHERE address = $1', [address, hash]);
    return { hash, amount: this.sender.amount };
  }
}

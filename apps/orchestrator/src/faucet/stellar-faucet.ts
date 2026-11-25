import { Asset, BASE_FEE, Horizon, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

import { FaucetInputError, type FaucetSender } from './faucet.service';

/** Sends classic USDC payments from a funded testnet account through Horizon. */
export class StellarFaucet implements FaucetSender {
  readonly amount: string;
  private readonly horizon: Horizon.Server;
  private readonly key: Keypair;
  private readonly usdc: Asset;
  private readonly networkPassphrase: string;

  constructor(opts: {
    horizonUrl: string;
    networkPassphrase: string;
    secret: string;
    usdcIssuer: string;
    amount: string;
  }) {
    this.horizon = new Horizon.Server(opts.horizonUrl);
    this.key = Keypair.fromSecret(opts.secret);
    this.usdc = new Asset('USDC', opts.usdcIssuer);
    this.amount = opts.amount;
    this.networkPassphrase = opts.networkPassphrase;
  }

  get address(): string {
    return this.key.publicKey();
  }

  async pay(address: string): Promise<string> {
    const dest = await this.horizon.loadAccount(address).catch(() => undefined);
    if (!dest) throw new FaucetInputError('this account does not exist on testnet yet');
    const trusts = dest.balances.some(
      (b) => 'asset_code' in b && b.asset_code === this.usdc.code && b.asset_issuer === this.usdc.issuer,
    );
    if (!trusts) throw new FaucetInputError('add the USDC trustline first');

    const source = await this.horizon.loadAccount(this.key.publicKey());
    const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: this.networkPassphrase })
      .addOperation(Operation.payment({ destination: address, asset: this.usdc, amount: this.amount }))
      .setTimeout(60)
      .build();
    tx.sign(this.key);
    const res = await this.horizon.submitTransaction(tx);
    return res.hash;
  }
}

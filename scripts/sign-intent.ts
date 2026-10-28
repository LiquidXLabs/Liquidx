/**
 * Builds and signs an intent, then prints it as JSON ready for `POST /intents`.
 *
 *   tsx sign-intent.ts --secret S... --amount 1.5 --dest <solana owner base58>
 *                      [--fee 0.01] [--expiry-in 300] [--nonce <n>] [--vault C...]
 *
 * `--identity <name>` reads the secret from the Stellar CLI keystore instead of `--secret`.
 * Amounts are human USDC (e.g. "1.5"); they are converted to 7-decimal Stellar units.
 */
import {
  DEST_CHAIN_SOLANA,
  destWalletFromBase58,
  parseUnits,
  signIntent,
  STELLAR_USDC_DECIMALS,
} from '@liquidx/sdk';
import { Keypair } from '@stellar/stellar-sdk';

import { arg, readDeployment, stellarIdentity } from './lib/env';

function main() {
  const identity = process.argv.includes('--identity') ? arg('identity') : undefined;
  const signer = identity ? stellarIdentity(identity) : Keypair.fromSecret(arg('secret'));
  const vault = process.argv.includes('--vault') ? arg('vault') : readDeployment('testnet', 'stellar').vaultContractId;

  const signed = signIntent(
    {
      vault,
      client: signer.publicKey(),
      amount: parseUnits(arg('amount'), STELLAR_USDC_DECIMALS),
      fee: parseUnits(arg('fee', '0'), STELLAR_USDC_DECIMALS),
      expiry: BigInt(Math.floor(Date.now() / 1000) + Number(arg('expiry-in', '300'))),
      destChain: DEST_CHAIN_SOLANA,
      destWallet: destWalletFromBase58(arg('dest')),
      nonce: BigInt(arg('nonce', String(Date.now()))),
    },
    signer,
  );
  process.stdout.write(`${JSON.stringify(signed, null, 2)}\n`);
}

main();

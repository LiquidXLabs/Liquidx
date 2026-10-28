import {
  destWalletFromBase58,
  destWalletToBase58,
  intentToJson,
  signIntent,
  type Intent,
  type SignedIntent,
} from '@liquidx/sdk';
import { Keypair as SolanaKeypair } from '@solana/web3.js';
import { Keypair } from '@stellar/stellar-sdk';

import type { IntentRow } from '../src/db/intents.repository';

export const VAULT_ID = 'CCUV52TPD2EM4X5ELA3LDFD5S22H7EXAY3Q2G3SHJXX3PVHIGRBUO6RK';

export function makeIntent(client: Keypair, overrides: Partial<Intent> = {}): Intent {
  return {
    vault: VAULT_ID,
    client: client.publicKey(),
    amount: 10_0000000n,
    fee: 1000n,
    expiry: BigInt(Math.floor(Date.now() / 1000) + 300),
    destChain: 'solana',
    destWallet: destWalletFromBase58(SolanaKeypair.generate().publicKey.toBase58()),
    nonce: 1n,
    ...overrides,
  };
}

export function signed(client: Keypair, overrides: Partial<Intent> = {}): SignedIntent {
  return signIntent(makeIntent(client, overrides), client);
}

/** Builds the row the API would insert for a signed intent. */
export function rowFor(s: SignedIntent, overrides: Partial<IntentRow> = {}): IntentRow {
  const now = new Date();
  return {
    intent_hash: s.intent_hash,
    client: s.intent.client,
    amount: s.intent.amount,
    fee: s.intent.fee,
    expiry: s.intent.expiry,
    dest_wallet: destWalletToBase58(Buffer.from(s.intent.dest_wallet, 'hex')),
    nonce: s.intent.nonce,
    signature: s.signature,
    intent_json: s.intent,
    status: 'RECEIVED',
    reserve_tx: null,
    solana_sig: null,
    settle_tx: null,
    release_tx: null,
    error: null,
    attempts: 0,
    next_attempt_at: now,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

export { intentToJson };

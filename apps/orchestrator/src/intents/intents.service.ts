import {
  DEST_CHAIN_SOLANA,
  destWalletToBase58,
  intentFromJson,
  intentHash,
  intentToJson,
  validateIntent,
  verifyIntentSignature,
  type IntentJson,
} from '@liquidx/sdk';

import type { VaultChain } from '../chains';
import type { IntentRow, IntentsRepository } from '../db/intents.repository';

export class IntentValidationError extends Error {}

export interface IntentRules {
  vaultContractId: string;
  minLeadSec: number;
  maxLifetimeSec: number;
  now?: () => number;
}

export interface SubmitIntentBody {
  intent: IntentJson;
  signature: string;
}

/**
 * Validates a signed intent and records it as RECEIVED. Recording happens before any chain
 * transaction is sent; the executor picks it up from the database.
 */
export class IntentsService {
  private readonly now: () => number;

  constructor(
    private readonly repo: IntentsRepository,
    private readonly vault: VaultChain,
    private readonly rules: IntentRules,
  ) {
    this.now = rules.now ?? (() => Math.floor(Date.now() / 1000));
  }

  async submit(body: SubmitIntentBody): Promise<IntentRow> {
    if (!body || typeof body !== 'object' || !body.intent || typeof body.signature !== 'string') {
      throw new IntentValidationError('body must be { intent, signature }');
    }

    let intent;
    try {
      intent = intentFromJson(body.intent);
      validateIntent(intent);
    } catch (e) {
      throw new IntentValidationError((e as Error).message);
    }

    if (intent.vault !== this.rules.vaultContractId) {
      throw new IntentValidationError('intent.vault is not this vault');
    }
    if (intent.destChain !== DEST_CHAIN_SOLANA) {
      throw new IntentValidationError(`unsupported dest_chain ${intent.destChain}`);
    }
    const lead = Number(intent.expiry) - this.now();
    if (lead < this.rules.minLeadSec) {
      throw new IntentValidationError(`expiry must be at least ${this.rules.minLeadSec}s in the future`);
    }
    if (lead > this.rules.maxLifetimeSec) {
      throw new IntentValidationError(`expiry must be at most ${this.rules.maxLifetimeSec}s in the future`);
    }

    const signature = Buffer.from(body.signature, 'hex');
    if (signature.length !== 64 || signature.toString('hex') !== body.signature.toLowerCase()) {
      throw new IntentValidationError('signature must be 64 bytes of hex');
    }

    // Always recompute the hash; never trust one supplied by the caller.
    const hash = intentHash(intent);
    const signer = await this.vault.getSigner(intent.client);
    if (!signer) throw new IntentValidationError('client has no registered signer; deposit first');
    if (!verifyIntentSignature(hash, signature, signer)) {
      throw new IntentValidationError('invalid signature');
    }

    return this.repo.insert({
      intent_hash: hash.toString('hex'),
      client: intent.client,
      amount: intent.amount.toString(),
      fee: intent.fee.toString(),
      expiry: intent.expiry.toString(),
      dest_wallet: destWalletToBase58(intent.destWallet),
      nonce: intent.nonce.toString(),
      signature: signature.toString('hex'),
      intent_json: intentToJson(intent),
    });
  }

  list(limit: number, client?: string): Promise<IntentRow[]> {
    return this.repo.listRecent(Math.min(Math.max(limit, 1), 100), client);
  }

  get(intentHashHex: string): Promise<IntentRow | undefined> {
    return this.repo.get(intentHashHex.toLowerCase());
  }
}

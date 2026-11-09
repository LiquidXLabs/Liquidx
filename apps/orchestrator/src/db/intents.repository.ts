import type { IntentJson } from '@liquidx/sdk';
import type { Pool, PoolClient } from 'pg';

export type IntentStatus = 'RECEIVED' | 'RESERVED' | 'ALLOCATED' | 'SETTLED' | 'RELEASED' | 'FAILED';

export const TERMINAL_STATUSES: IntentStatus[] = ['SETTLED', 'RELEASED', 'FAILED'];

export interface IntentRow {
  intent_hash: string;
  client: string;
  amount: string;
  fee: string;
  expiry: string;
  dest_wallet: string;
  nonce: string;
  signature: string;
  intent_json: IntentJson;
  status: IntentStatus;
  reserve_tx: string | null;
  solana_sig: string | null;
  settle_tx: string | null;
  release_tx: string | null;
  error: string | null;
  attempts: number;
  next_attempt_at: Date;
  created_at: Date;
  updated_at: Date;
}

export type NewIntent = Pick<
  IntentRow,
  'intent_hash' | 'client' | 'amount' | 'fee' | 'expiry' | 'dest_wallet' | 'nonce' | 'signature' | 'intent_json'
>;

/** Fields a processing step may change. */
export type IntentUpdate = Partial<
  Pick<IntentRow, 'status' | 'reserve_tx' | 'solana_sig' | 'settle_tx' | 'release_tx' | 'error'>
> & {
  /** Delay before the row is picked up again. Set on transient failures. */
  retryInSec?: number;
};

export class DuplicateIntentError extends Error {}
export class ClientBusyError extends Error {}

type Queryable = Pool | PoolClient;

export class IntentsRepository {
  constructor(private readonly pool: Pool) {}

  async insert(intent: NewIntent): Promise<IntentRow> {
    try {
      const { rows } = await this.pool.query<IntentRow>(
        `INSERT INTO intents
           (intent_hash, client, amount, fee, expiry, dest_wallet, nonce, signature, intent_json, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'RECEIVED')
         RETURNING *`,
        [
          intent.intent_hash,
          intent.client,
          intent.amount,
          intent.fee,
          intent.expiry,
          intent.dest_wallet,
          intent.nonce,
          intent.signature,
          intent.intent_json,
        ],
      );
      return rows[0];
    } catch (e) {
      const err = e as { code?: string; constraint?: string };
      if (err.code === '23505' && err.constraint === 'one_inflight_per_client') {
        throw new ClientBusyError('client already has an intent in flight');
      }
      if (err.code === '23505' && err.constraint === 'intents_pkey') {
        throw new DuplicateIntentError('intent already submitted');
      }
      throw e;
    }
  }

  async get(intentHash: string, db: Queryable = this.pool): Promise<IntentRow | undefined> {
    const { rows } = await db.query<IntentRow>('SELECT * FROM intents WHERE intent_hash = $1', [intentHash]);
    return rows[0];
  }

  /**
   * Locks the next row the executor can advance. RESERVED rows are only runnable while an
   * allocation can still be accepted on Solana; after that they belong to the sweeper.
   */
  async lockNextRunnable(db: PoolClient, nowSec: number, allocateCutoffSec: number): Promise<IntentRow | undefined> {
    const { rows } = await db.query<IntentRow>(
      `SELECT * FROM intents
        WHERE next_attempt_at <= now()
          AND (status IN ('RECEIVED','ALLOCATED')
               OR (status = 'RESERVED' AND expiry > $1::bigint + $2::bigint))
        ORDER BY next_attempt_at, created_at
        LIMIT 1
        FOR UPDATE SKIP LOCKED`,
      [nowSec, allocateCutoffSec],
    );
    return rows[0];
  }

  /** Locks RESERVED rows whose expiry passed more than `graceSec` ago. */
  async lockExpiredReserved(db: PoolClient, nowSec: number, graceSec: number, limit = 10): Promise<IntentRow[]> {
    const { rows } = await db.query<IntentRow>(
      `SELECT * FROM intents
        WHERE status = 'RESERVED' AND expiry + $2::bigint <= $1::bigint
        ORDER BY expiry
        LIMIT $3
        FOR UPDATE SKIP LOCKED`,
      [nowSec, graceSec, limit],
    );
    return rows;
  }

  async listRecent(limit: number, client?: string): Promise<IntentRow[]> {
    const { rows } = client
      ? await this.pool.query<IntentRow>(
          'SELECT * FROM intents WHERE client = $2 ORDER BY created_at DESC LIMIT $1',
          [limit, client],
        )
      : await this.pool.query<IntentRow>('SELECT * FROM intents ORDER BY created_at DESC LIMIT $1', [limit]);
    return rows;
  }

  async countInFlight(): Promise<number> {
    const { rows } = await this.pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM intents WHERE status NOT IN ('SETTLED','RELEASED','FAILED')`,
    );
    return Number(rows[0].n);
  }

  async update(db: Queryable, intentHash: string, update: IntentUpdate): Promise<void> {
    const { retryInSec, ...fields } = update;
    const sets: string[] = ['updated_at = clock_timestamp()'];
    const values: unknown[] = [];
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      values.push(value);
      sets.push(`${key} = $${values.length}`);
    }
    if (retryInSec !== undefined) {
      values.push(retryInSec);
      sets.push(`attempts = attempts + 1`, `next_attempt_at = clock_timestamp() + make_interval(secs => $${values.length})`);
    } else if (fields.status !== undefined) {
      sets.push('attempts = 0', 'next_attempt_at = clock_timestamp()');
    }
    values.push(intentHash);
    await db.query(`UPDATE intents SET ${sets.join(', ')} WHERE intent_hash = $${values.length}`, values);
  }
}

import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import type { Pool } from 'pg';

import { APP_CONFIG, type AppConfig } from '../config';
import { inTransaction, PG_POOL } from '../db/db';
import { IntentsRepository } from '../db/intents.repository';
import { IntentProcessor } from '../executor/processor';

/**
 * Releases reservations whose allocation window closed without a payout. Safe because the
 * allocation program refuses `allocate` from `expiry - margin`, so past `expiry + grace` the
 * absence of the PDA is final.
 */
@Injectable()
export class SweeperService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(SweeperService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(IntentsRepository) private readonly repo: IntentsRepository,
    @Inject(IntentProcessor) private readonly processor: IntentProcessor,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      this.runOnce().catch((e) => this.log.error(`sweep failed: ${(e as Error).message}`));
    }, this.config.sweeperIntervalMs);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(): Promise<number> {
    const nowSec = Math.floor(Date.now() / 1000);
    return inTransaction(this.pool, async (db) => {
      const rows = await this.repo.lockExpiredReserved(db, nowSec, this.config.releaseGraceSec);
      for (const row of rows) {
        const update = await this.processor.sweep(row);
        await this.repo.update(db, row.intent_hash, update);
        this.log.log(`sweep ${row.intent_hash.slice(0, 12)}: ${update.status ?? update.error}`);
      }
      return rows.length;
    });
  }
}

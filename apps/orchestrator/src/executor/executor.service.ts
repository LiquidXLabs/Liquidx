import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import type { Pool } from 'pg';

import { APP_CONFIG, type AppConfig } from '../config';
import { inTransaction, PG_POOL } from '../db/db';
import { IntentsRepository } from '../db/intents.repository';
import { IntentProcessor } from './processor';

/**
 * Polls for runnable intents and advances each by one step inside a row lock
 * (`FOR UPDATE SKIP LOCKED`), so several executors never work on the same intent.
 * On boot it simply resumes every non-terminal intent from its stored status.
 */
@Injectable()
export class ExecutorService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(ExecutorService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private stopped = false;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(IntentsRepository) private readonly repo: IntentsRepository,
    @Inject(IntentProcessor) private readonly processor: IntentProcessor,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const inFlight = await this.repo.countInFlight();
    this.log.log(`resuming ${inFlight} in-flight intent(s)`);
    this.schedule(0);
  }

  onApplicationShutdown(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.tick(), delayMs);
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    let didWork = false;
    try {
      didWork = await this.runOnce();
    } catch (e) {
      this.log.error(`executor tick failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
      this.schedule(didWork ? 0 : this.config.executorIntervalMs);
    }
  }

  /** Advances at most one intent by one step. Returns whether there was anything to do. */
  async runOnce(): Promise<boolean> {
    const nowSec = Math.floor(Date.now() / 1000);
    return inTransaction(this.pool, async (db) => {
      const row = await this.repo.lockNextRunnable(db, nowSec, this.processor.allocateLeadSec());
      if (!row) return false;
      const update = await this.processor.step(row);
      await this.repo.update(db, row.intent_hash, update);
      const next = update.status ?? row.status;
      if (update.status) {
        this.log.log(`${row.intent_hash.slice(0, 12)} ${row.status} -> ${next}`);
      } else if (update.error) {
        this.log.warn(`${row.intent_hash.slice(0, 12)} ${row.status}: ${update.error}`);
      }
      return true;
    });
  }
}

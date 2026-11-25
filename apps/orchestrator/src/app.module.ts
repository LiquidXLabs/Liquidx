import { Inject, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { VaultClient } from '@liquidx/sdk';
import { Connection, PublicKey } from '@solana/web3.js';
import { Pool } from 'pg';

import { ALLOCATION_CHAIN, VAULT_CHAIN, type AllocationChain } from './chains';
import { APP_CONFIG, loadConfig, loadSolanaKeypair, type AppConfig } from './config';
import { migrate, PG_POOL } from './db/db';
import { IntentsRepository } from './db/intents.repository';
import { ExecutorService } from './executor/executor.service';
import { FaucetController } from './faucet/faucet.controller';
import { FaucetService } from './faucet/faucet.service';
import { StellarFaucet } from './faucet/stellar-faucet';
import { IntentProcessor } from './executor/processor';
import { HealthController } from './health.controller';
import { IntentsController } from './intents/intents.controller';
import { IntentsService } from './intents/intents.service';
import { SolanaAllocClient } from './solana/solana-alloc.client';
import { StellarVaultClient } from './stellar/stellar-vault.client';
import { SweeperService } from './sweeper/sweeper.service';

const ALLOCATE_SAFETY_SEC = 10;
const RETRY_DELAY_SEC = 5;

/** Hosted databases may come up after the app; retry for about a minute before giving up. */
async function waitForDatabase(pool: Pool, attempts = 30, delayMs = 2000): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (e) {
      if (i >= attempts) throw e;
      Logger.warn(`database not reachable yet (attempt ${i}/${attempts})`, 'Database');
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

@Module({
  controllers: [IntentsController, HealthController, FaucetController],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    {
      provide: PG_POOL,
      inject: [APP_CONFIG],
      useFactory: async (config: AppConfig) => {
        const pool = new Pool({ connectionString: config.databaseUrl });
        await waitForDatabase(pool);
        await migrate(pool);
        return pool;
      },
    },
    { provide: IntentsRepository, inject: [PG_POOL], useFactory: (pool: Pool) => new IntentsRepository(pool) },
    {
      provide: VAULT_CHAIN,
      inject: [APP_CONFIG],
      useFactory: async (config: AppConfig) => {
        const client = new StellarVaultClient(
          new VaultClient({
            rpcUrl: config.stellarRpcUrl,
            networkPassphrase: config.stellarNetworkPassphrase,
            contractId: config.vaultContractId,
          }),
          config.operatorSecret,
        );
        const onChain = await client.client.getConfig();
        if (onChain.operator !== client.operatorAddress) {
          throw new Error(`OPERATOR_SECRET is ${client.operatorAddress}, vault operator is ${onChain.operator}`);
        }
        return client;
      },
    },
    {
      provide: ALLOCATION_CHAIN,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        SolanaAllocClient.create({
          connection: new Connection(config.solanaRpcUrl, 'confirmed'),
          programId: new PublicKey(config.allocationProgramId),
          mint: new PublicKey(config.solanaUsdcMint),
          operator: loadSolanaKeypair(config.solanaOperatorKeypair),
          noncePoolSize: config.solanaNoncePoolSize,
          expectedExpiryMarginSec: config.expiryMarginSec,
        }),
    },
    {
      provide: IntentProcessor,
      inject: [VAULT_CHAIN, ALLOCATION_CHAIN],
      useFactory: (vault: StellarVaultClient, allocation: AllocationChain) =>
        new IntentProcessor(vault, allocation, {
          allocateSafetySec: ALLOCATE_SAFETY_SEC,
          retryDelaySec: RETRY_DELAY_SEC,
        }),
    },
    {
      provide: IntentsService,
      inject: [IntentsRepository, VAULT_CHAIN, ALLOCATION_CHAIN, APP_CONFIG],
      useFactory: async (
        repo: IntentsRepository,
        vault: StellarVaultClient,
        allocation: AllocationChain,
        config: AppConfig,
      ) => {
        const vaultConfig = await vault.client.getConfig();
        // An intent must leave room for reserve, then allocate before the program's cutoff.
        const minLead = Math.max(config.minIntentLeadSec, allocation.expiryMarginSec + ALLOCATE_SAFETY_SEC + 30);
        return new IntentsService(repo, vault, {
          vaultContractId: config.vaultContractId,
          minLeadSec: minLead,
          maxLifetimeSec: Number(vaultConfig.maxIntentLifetime),
        });
      },
    },
    {
      provide: FaucetService,
      inject: [PG_POOL, APP_CONFIG],
      useFactory: (pool: Pool, config: AppConfig) => {
        const f = config.faucet;
        if (!f) return new FaucetService(pool, undefined, 0);
        const sender = new StellarFaucet({
          horizonUrl: f.horizonUrl,
          networkPassphrase: config.stellarNetworkPassphrase,
          secret: f.secret,
          usdcIssuer: f.usdcIssuer,
          amount: f.amount,
        });
        Logger.log(`faucet enabled: ${f.amount} USDC per address from ${sender.address}`, 'Faucet');
        return new FaucetService(pool, sender, f.dailyLimit);
      },
    },
    ExecutorService,
    SweeperService,
  ],
})
export class AppModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

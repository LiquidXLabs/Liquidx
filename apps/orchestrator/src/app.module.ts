import { Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { VaultClient } from '@liquidx/sdk';
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { Pool } from 'pg';

import { ALLOCATION_CHAIN, VAULT_CHAIN, type AllocationChain } from './chains';
import { APP_CONFIG, loadConfig, type AppConfig } from './config';
import { migrate, PG_POOL } from './db/db';
import { IntentsRepository } from './db/intents.repository';
import { ExecutorService } from './executor/executor.service';
import { IntentProcessor } from './executor/processor';
import { IntentsController } from './intents/intents.controller';
import { IntentsService } from './intents/intents.service';
import { SolanaAllocClient } from './solana/solana-alloc.client';
import { StellarVaultClient } from './stellar/stellar-vault.client';
import { SweeperService } from './sweeper/sweeper.service';

const ALLOCATE_SAFETY_SEC = 10;
const RETRY_DELAY_SEC = 5;

@Module({
  controllers: [IntentsController],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    {
      provide: PG_POOL,
      inject: [APP_CONFIG],
      useFactory: async (config: AppConfig) => {
        const pool = new Pool({ connectionString: config.databaseUrl });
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
          operator: Keypair.fromSecretKey(
            Uint8Array.from(JSON.parse(readFileSync(config.solanaOperatorKeypair.replace(/^~(?=\/)/, homedir()), 'utf8')) as number[]),
          ),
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

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Keypair } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';

import { loadConfig, loadSolanaKeypair } from '../src/config';

describe('loadSolanaKeypair', () => {
  const kp = Keypair.generate();
  const json = JSON.stringify(Array.from(kp.secretKey));

  it('accepts the JSON byte array inline', () => {
    expect(loadSolanaKeypair(json).publicKey.equals(kp.publicKey)).toBe(true);
  });

  it('accepts a path to a keypair file', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'lqx-')), 'kp.json');
    writeFileSync(file, json);
    expect(loadSolanaKeypair(file).publicKey.equals(kp.publicKey)).toBe(true);
  });
});

describe('loadConfig', () => {
  const base = {
    DATABASE_URL: 'postgresql:///x',
    STELLAR_RPC_URL: 'https://rpc',
    STELLAR_NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    VAULT_CONTRACT_ID: 'C',
    OPERATOR_SECRET: 'S',
    SOLANA_RPC_URL: 'https://sol',
    ALLOCATION_PROGRAM_ID: 'P',
    SOLANA_OPERATOR_KEYPAIR: '[]',
    SOLANA_USDC_MINT: 'M',
  };

  it('parses CORS_ORIGINS as a comma-separated list', () => {
    const c = loadConfig({ ...base, CORS_ORIGINS: 'https://a.app, https://b.app' });
    expect(c.corsOrigins).toEqual(['https://a.app', 'https://b.app']);
    expect(loadConfig(base).corsOrigins).toEqual([]);
  });
});

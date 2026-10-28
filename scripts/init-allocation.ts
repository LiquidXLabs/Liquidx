/**
 * Initializes the allocation program on devnet and records it in deployments/devnet.json.
 *
 *   tsx init-allocation.ts --program <id> --mint <mint> --admin <keypair> --operator <keypair>
 *                          [--expiry-margin 60] [--rpc https://api.devnet.solana.com]
 */
import { buildInitializeInstruction, configPda, decodeConfig, vaultAuthorityPda } from '@liquidx/sdk';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { Connection, Keypair, PublicKey, sendAndConfirmTransaction, Transaction } from '@solana/web3.js';

import { homedir } from 'node:os';

import { arg, loadSolanaKeypair, writeDeployment } from './lib/env';

async function main() {
  const rpcUrl = arg('rpc', 'https://api.devnet.solana.com');
  const programId = new PublicKey(arg('program'));
  const mint = new PublicKey(arg('mint'));
  const adminPath = arg('admin');
  const operatorPath = arg('operator');
  const admin = loadSolanaKeypair(adminPath);
  const operator = loadSolanaKeypair(operatorPath);
  const expiryMargin = BigInt(arg('expiry-margin', '60'));
  const providerWallet = arg('provider', Keypair.generate().publicKey.toBase58());

  const connection = new Connection(rpcUrl, 'confirmed');
  const config = configPda(programId);
  const existing = await connection.getAccountInfo(config);
  if (existing) {
    const c = decodeConfig(existing.data);
    console.log(`already initialized: operator ${c.operator.toBase58()}, mint ${c.mint.toBase58()}`);
  } else {
    const ix = buildInitializeInstruction({
      programId,
      admin: admin.publicKey,
      operator: operator.publicKey,
      mint,
      expiryMargin,
    });
    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [admin]);
    console.log(`initialized: https://explorer.solana.com/tx/${sig}?cluster=devnet`);
  }

  const authority = vaultAuthorityPda(programId);
  const inventory = getAssociatedTokenAddressSync(mint, authority, true);
  writeDeployment('devnet', 'solana', {
    cluster: 'devnet',
    rpcUrl,
    programId: programId.toBase58(),
    usdcMint: mint.toBase58(),
    admin: admin.publicKey.toBase58(),
    operator: operator.publicKey.toBase58(),
    operatorKeypairPath: operatorPath.replace(homedir(), '~'),
    vaultAuthority: authority.toBase58(),
    inventory: inventory.toBase58(),
    expiryMargin: Number(expiryMargin),
    providerWallet,
  });
  console.log(`inventory ATA: ${inventory.toBase58()}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

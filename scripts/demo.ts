/**
 * End-to-end SOW 1 demo against the deployed testnet vault and devnet program.
 * Every transaction is printed with an explorer link and collected in deployments/evidence.json.
 *
 * Requires a running orchestrator (ORCHESTRATOR_URL, default http://localhost:3000), the Stellar
 * CLI identities created by deploy-vault.sh, and the Solana operator keypair.
 */
import {
  allocationPda,
  buildAllocateInstructions,
  DEST_CHAIN_SOLANA,
  destWalletFromBase58,
  formatUnits,
  intentHash,
  parseUnits,
  signIntent,
  solanaExplorerTx,
  stellarExpertContract,
  stellarExpertTx,
  toSolanaAmount,
  VaultClient,
  VaultContractError,
  type Intent,
  type SignedIntent,
} from '@liquidx/sdk';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { Connection, PublicKey, Transaction } from '@solana/web3.js';
import { Address, Keypair, xdr } from '@stellar/stellar-sdk';

import { arg, loadSolanaKeypair, readDeployment, stellarIdentity, writeDeployment } from './lib/env';
import { writeDeploymentsMd } from './lib/evidence';
import { bold, fail, info, link, ok, rejected, step } from './lib/ui';

const ORCHESTRATOR = process.env.ORCHESTRATOR_URL ?? 'http://localhost:3000';
const USDC = (n: bigint) => `${formatUnits(n, 7)} USDC`;

const evidence: Record<string, string> = {};

function record(key: string, value: string, url: string): void {
  evidence[key] = value;
  link(key, url);
}

async function main(): Promise<void> {
  const st = readDeployment('testnet', 'stellar');
  const sol = readDeployment('devnet', 'solana');
  const vault = new VaultClient({
    rpcUrl: st.rpcUrl,
    networkPassphrase: st.networkPassphrase,
    contractId: st.vaultContractId,
  });
  const client = stellarIdentity(arg('client-identity', 'liquidx-client'));
  const operator = stellarIdentity(arg('operator-identity', 'liquidx-operator'));
  const solOperator = loadSolanaKeypair(sol.operatorKeypairPath);
  const connection = new Connection(sol.rpcUrl, 'confirmed');
  const programId = new PublicKey(sol.programId);
  const mint = new PublicKey(sol.usdcMint);
  const provider = new PublicKey(sol.providerWallet);
  const providerAta = getAssociatedTokenAddressSync(mint, provider, true);

  console.log(bold('Liquidx SOW 1 demo'));
  link('vault', stellarExpertContract(st.vaultContractId));
  link('program', `https://explorer.solana.com/address/${sol.programId}?cluster=devnet`);
  info('client', client.publicKey());
  info('provider', provider.toBase58());

  await assertOrchestratorUp();

  const newIntent = (amount: bigint, fee: bigint, expiresInSec: number): Intent => ({
    vault: st.vaultContractId,
    client: client.publicKey(),
    amount,
    fee,
    expiry: BigInt(Math.floor(Date.now() / 1000) + expiresInSec),
    destChain: DEST_CHAIN_SOLANA,
    destWallet: destWalletFromBase58(provider.toBase58()),
    nonce: BigInt(Date.now()),
  });

  // ---------------------------------------------------------------- 1. deposit
  step('Client deposits USDC into the vault (once)');
  const depositAmount = parseUnits(arg('deposit', '3'), 7);
  const dep = await vault.deposit(client, depositAmount);
  record('deposit', dep.hash, stellarExpertTx(dep.hash));
  let bal = await vault.getBalance(client.publicKey());
  info('vault balance', `available ${USDC(bal.available)}, reserved ${USDC(bal.reserved)}`);

  // ---------------------------------------------------------------- 2. sign
  step('Client signs an intent');
  const amount = parseUnits(arg('amount', '1'), 7);
  const fee = parseUnits(arg('fee', '0.01'), 7);
  const signed = signIntent(newIntent(amount, fee, 300), client);
  info('intent_hash', signed.intent_hash);
  info('amount', `${USDC(amount)} + fee ${USDC(fee)} -> ${formatUnits(toSolanaAmount(amount), 6)} USDC on Solana`);

  // ---------------------------------------------------------------- 3. orchestrated flow
  step('POST /intents and wait for SETTLED');
  const providerBefore = await tokenBalance(connection, providerAta);
  const final = await submitAndWait(signed);
  record('reserve', final.reserve_tx, stellarExpertTx(final.reserve_tx));
  record('allocate', final.solana_sig, solanaExplorerTx(final.solana_sig));
  record('settle', final.settle_tx, stellarExpertTx(final.settle_tx));
  const providerAfter = await tokenBalance(connection, providerAta);
  ok(`provider received ${formatUnits(providerAfter - providerBefore, 6)} USDC on Solana`);
  bal = await vault.getBalance(client.publicKey());
  info('vault balance', `available ${USDC(bal.available)}, reserved ${USDC(bal.reserved)}`);

  // ---------------------------------------------------------------- 4. replay on Solana
  step('Send the same intent to the Solana program again (must fail)');
  const hash = Buffer.from(signed.intent_hash, 'hex');
  info('allocation PDA', allocationPda(programId, hash).toBase58());
  const replay = new Transaction().add(
    ...buildAllocateInstructions({
      programId,
      operator: solOperator.publicKey,
      mint,
      recipient: provider,
      intentHash: hash,
      amount: toSolanaAmount(amount),
      expiry: BigInt(signed.intent.expiry),
    }),
  );
  replay.feePayer = solOperator.publicKey;
  replay.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
  replay.sign(solOperator);
  // Skip preflight so the rejection is recorded on-chain with a signature.
  const replaySig = await connection.sendRawTransaction(replay.serialize(), { skipPreflight: true });
  await connection.confirmTransaction(replaySig, 'confirmed').catch(() => undefined);
  const replayTx = await waitForSolanaTx(connection, replaySig);
  if (!replayTx?.meta?.err) fail('replay unexpectedly succeeded');
  rejected((replayTx.meta.logMessages ?? []).find((l) => l.includes('already in use')) ?? 'account already in use');
  record('allocate_replay_failed', replaySig, solanaExplorerTx(replaySig));

  // ---------------------------------------------------------------- 5. insufficient available
  step('Reserve more than the available balance (rejected on-chain)');
  bal = await vault.getBalance(client.publicKey());
  const tooMuch = signIntent(newIntent(bal.available + 10n, 0n, 300), client);
  const tooMuchHash = Buffer.from(tooMuch.intent_hash, 'hex');
  const clientAddr = new Address(client.publicKey()).toScVal();
  const footprint5 = [
    vault.instanceKey(),
    await vault.codeKey(),
    vault.dataKey('Reservation', xdr.ScVal.scvBytes(tooMuchHash), 'temporary'),
    vault.dataKey('SignerKey', clientAddr),
    vault.dataKey('Balance', clientAddr),
  ];
  const insufficient = await expectVaultRejection('InsufficientAvailable', () =>
    vault.forceSubmit(
      operator,
      'reserve',
      vault.reserveArgs(intentFromSigned(tooMuch), Buffer.from(tooMuch.signature, 'hex')),
      { readOnly: footprint5 },
    ),
  );
  record('reserve_insufficient_failed', insufficient, stellarExpertTx(insufficient));

  // ---------------------------------------------------------------- 6. withdraw before delay
  step('request_withdraw, then withdraw immediately (WithdrawLocked)');
  const pending = await vault.getPendingWithdraw(client.publicKey());
  if (pending) {
    info('pending', `${USDC(pending.amount)} unlocks at ${new Date(Number(pending.unlockAt) * 1000).toISOString()}`);
    if (BigInt(Math.floor(Date.now() / 1000)) >= pending.unlockAt) {
      const w = await vault.withdraw(client);
      record('withdraw_previous', w.hash, stellarExpertTx(w.hash));
    }
  }
  if (!(await vault.getPendingWithdraw(client.publicKey()))) {
    const req = await vault.requestWithdraw(client, parseUnits('0.1', 7));
    record('request_withdraw', req.hash, stellarExpertTx(req.hash));
  }
  const locked = await expectVaultRejection('WithdrawLocked', () =>
    vault.forceSubmit(client, 'withdraw', [clientAddr], {
      readOnly: [vault.instanceKey(), footprint5[1], vault.dataKey('PendingWithdraw', clientAddr)],
    }),
  );
  record('withdraw_locked_failed', locked, stellarExpertTx(locked));

  // ---------------------------------------------------------------- 7. expiry + release
  step('Reserve a short-lived intent, never allocate it, release after expiry');
  const shortLived = signIntent(newIntent(parseUnits('0.5', 7), 0n, 25), client);
  const shortHash = Buffer.from(shortLived.intent_hash, 'hex');
  const res = await vault.reserve(operator, intentFromSigned(shortLived), Buffer.from(shortLived.signature, 'hex'));
  record('reserve_short', res.hash, stellarExpertTx(res.hash));
  info('expiry', new Date(Number(shortLived.intent.expiry) * 1000).toISOString());
  const released = await releaseWhenExpired(vault, operator, shortHash);
  record('release_expired', released, stellarExpertTx(released));
  const r = await vault.getReservation(shortHash);
  ok(`reservation status: ${r?.status}`);

  // ---------------------------------------------------------------- evidence
  writeDeployment('testnet', 'evidence', { ...evidence, recordedAt: new Date().toISOString() });
  writeDeploymentsMd();
  console.log(`\n${bold('Done.')} Evidence written to deployments/testnet.json and deployments.md`);
}

function intentFromSigned(s: SignedIntent): Intent {
  return {
    vault: s.intent.vault,
    client: s.intent.client,
    amount: BigInt(s.intent.amount),
    fee: BigInt(s.intent.fee),
    expiry: BigInt(s.intent.expiry),
    destChain: s.intent.dest_chain,
    destWallet: Buffer.from(s.intent.dest_wallet, 'hex'),
    nonce: BigInt(s.intent.nonce),
  };
}

async function assertOrchestratorUp(): Promise<void> {
  try {
    const res = await fetch(`${ORCHESTRATOR}/intents/${'0'.repeat(64)}`);
    if (res.status !== 404) throw new Error(`unexpected status ${res.status}`);
  } catch (e) {
    fail(`orchestrator not reachable at ${ORCHESTRATOR} (${(e as Error).message}). Start it first.`);
  }
}

interface IntentView {
  intent_hash: string;
  status: string;
  reserve_tx: string;
  solana_sig: string;
  settle_tx: string;
  error: string | null;
}

async function submitAndWait(signed: SignedIntent): Promise<IntentView> {
  const res = await fetch(`${ORCHESTRATOR}/intents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ intent: signed.intent, signature: signed.signature }),
  });
  const body = (await res.json()) as IntentView & { message?: string };
  if (res.status !== 202) fail(`POST /intents -> ${res.status}: ${body.message ?? JSON.stringify(body)}`);
  if (body.intent_hash !== intentHash(intentFromSigned(signed)).toString('hex')) fail('hash mismatch');
  ok(`accepted (${res.status}), status ${body.status}`);

  let last = body.status;
  for (let i = 0; i < 180; i++) {
    await sleep(1000);
    const view = (await (await fetch(`${ORCHESTRATOR}/intents/${signed.intent_hash}`)).json()) as IntentView;
    if (view.status !== last) {
      ok(`status ${view.status}`);
      last = view.status;
    }
    if (view.status === 'SETTLED') return view;
    if (['FAILED', 'RELEASED'].includes(view.status)) fail(`intent ended as ${view.status}: ${view.error}`);
  }
  return fail('timed out waiting for SETTLED');
}

async function expectVaultRejection(expected: string, send: () => Promise<{ hash: string }>): Promise<string> {
  try {
    const r = await send();
    return fail(`expected ${expected}, but tx ${r.hash} succeeded`);
  } catch (e) {
    if (e instanceof VaultContractError && e.txHash) {
      if (e.errorName !== expected) fail(`expected ${expected}, got ${e.errorName} (${e.txHash})`);
      rejected(`${e.errorName} (#${e.code})`);
      return e.txHash;
    }
    const txHash = (e as { txHash?: string }).txHash;
    return fail(`expected on-chain ${expected}, got: ${(e as Error).message}${txHash ? ` (${txHash})` : ''}`);
  }
}

async function releaseWhenExpired(vault: VaultClient, operator: Keypair, hash: Buffer): Promise<string> {
  for (let i = 0; i < 60; i++) {
    try {
      return (await vault.release(operator, hash)).hash;
    } catch (e) {
      if (e instanceof VaultContractError && e.errorName === 'TooEarly') {
        if (i === 0) info('waiting', 'reservation not expired yet (TooEarly); retrying');
        await sleep(3000);
        continue;
      }
      throw e;
    }
  }
  return fail('release kept failing with TooEarly');
}

async function tokenBalance(connection: Connection, ata: PublicKey): Promise<bigint> {
  try {
    return BigInt((await connection.getTokenAccountBalance(ata)).value.amount);
  } catch {
    return 0n;
  }
}

async function waitForSolanaTx(connection: Connection, sig: string) {
  for (let i = 0; i < 30; i++) {
    const tx = await connection.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
    if (tx) return tx;
    await sleep(1000);
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

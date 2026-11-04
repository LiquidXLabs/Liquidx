import * as freighter from '@stellar/freighter-api';
import { Asset, hash, Horizon, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

import type { Signer, TxSigner } from '@sdk/vault-client';

import { HORIZON_URL, stellar } from './config';

/**
 * A connected client.
 *
 * - `freighter`: the browser wallet signs Stellar transactions. Intents are signed by a separate
 *   ed25519 key derived from a wallet signature (wallets only sign prefixed messages, SEP-53,
 *   while the vault verifies a raw signature over the intent hash). The vault supports this
 *   split: `deposit` registers whichever key will sign intents.
 * - `secret`: a raw testnet secret key does both (developer mode / Stellar CLI identity).
 */
export interface Session {
  kind: 'freighter' | 'secret';
  address: string;
  signer: Signer;
  /** Signs intents. For Freighter it stays undefined until the user unlocks it. */
  intentKey?: Keypair;
}

const horizon = new Horizon.Server(HORIZON_URL);
export const USDC = new Asset('USDC', stellar.usdcIssuer);
const WALLET_KIND = 'liquidx.wallet';
const SECRET = 'liquidx.clientSecret';
const intentKeySlot = (address: string) => `liquidx.intentKey.${address}`;

// ------------------------------------------------------------------ storage (best effort)

function load(store: () => Storage, key: string): string | undefined {
  try {
    return store().getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function save(store: () => Storage, key: string, value?: string): void {
  try {
    if (value === undefined) store().removeItem(key);
    else store().setItem(key, value);
  } catch {
    /* storage unavailable; the session lives in memory only */
  }
}

const local = () => localStorage;
const session = () => sessionStorage;

// ------------------------------------------------------------------ connect

export async function freighterInstalled(): Promise<boolean> {
  try {
    return (await freighter.isConnected()).isConnected;
  } catch {
    return false;
  }
}

function freighterError(e: unknown): Error {
  const msg = (e as { message?: string })?.message ?? String(e);
  return new Error(/declin|reject|denied/i.test(msg) ? 'Request rejected in Freighter' : msg);
}

function freighterSigner(address: string): TxSigner {
  return {
    publicKey: () => address,
    async signTransaction(txXdr, networkPassphrase) {
      const res = await freighter.signTransaction(txXdr, { networkPassphrase, address });
      if (res.error) throw freighterError(res.error);
      return res.signedTxXdr;
    },
  };
}

async function assertTestnet(): Promise<void> {
  const net = await freighter.getNetworkDetails();
  if (net.error) throw freighterError(net.error);
  if (net.networkPassphrase !== stellar.networkPassphrase) {
    throw new Error(`Freighter is on ${net.network || 'another network'}. Switch it to Testnet and try again.`);
  }
}

function freighterSession(address: string): Session {
  const cached = load(session, intentKeySlot(address));
  return {
    kind: 'freighter',
    address,
    signer: freighterSigner(address),
    intentKey: cached ? Keypair.fromSecret(cached) : undefined,
  };
}

export async function connectFreighter(): Promise<Session> {
  if (!(await freighterInstalled())) throw new Error('Freighter is not installed');
  const res = await freighter.requestAccess();
  if (res.error) throw freighterError(res.error);
  await assertTestnet();
  save(local, WALLET_KIND, 'freighter');
  return freighterSession(res.address);
}

export function connectSecret(secret: string): Session {
  const kp = Keypair.fromSecret(secret.trim());
  save(local, WALLET_KIND, 'secret');
  save(session, SECRET, kp.secret());
  return { kind: 'secret', address: kp.publicKey(), signer: kp, intentKey: kp };
}

/** Restores the previous session without prompting, if the wallet still allows it. */
export async function restoreSession(): Promise<Session | undefined> {
  const kind = load(local, WALLET_KIND);
  if (kind === 'secret') {
    const secret = load(session, SECRET);
    return secret ? connectSecret(secret) : undefined;
  }
  if (kind === 'freighter' && (await freighterInstalled())) {
    const allowed = await freighter.isAllowed().catch(() => ({ isAllowed: false }));
    if (!allowed.isAllowed) return undefined;
    const { address, error } = await freighter.getAddress();
    if (error || !address) return undefined;
    return freighterSession(address);
  }
  return undefined;
}

export function disconnect(s?: Session): void {
  save(local, WALLET_KIND);
  save(session, SECRET);
  if (s) save(session, intentKeySlot(s.address));
}

/** Calls `cb` when the account selected in Freighter changes. Returns a stop function. */
export function watchFreighter(cb: (address: string) => void): () => void {
  const watcher = new freighter.WatchWalletChanges(2000);
  watcher.watch(({ address }) => {
    if (address) cb(address);
  });
  return () => watcher.stop();
}

// ------------------------------------------------------------------ intent key

export function intentKeyMessage(address: string): string {
  return [
    'Liquidx intent key',
    '',
    `Vault: ${stellar.vaultContractId}`,
    `Account: ${address}`,
    `Network: ${stellar.networkPassphrase}`,
    '',
    'Signing this creates the key that authorizes your Liquidx payouts. It does not move any funds.',
  ].join('\n');
}

/**
 * Derives the intent-signing key from a wallet signature. Ed25519 signatures are deterministic,
 * so the same wallet always yields the same key and the user can recover it on any device.
 */
export async function unlockIntentKey(s: Session): Promise<Session> {
  if (s.intentKey) return s;
  const res = await freighter.signMessage(intentKeyMessage(s.address), {
    address: s.address,
    networkPassphrase: stellar.networkPassphrase,
  });
  if (res.error || !res.signedMessage) throw freighterError(res.error ?? 'Freighter returned no signature');
  const sig =
    typeof res.signedMessage === 'string' ? Buffer.from(res.signedMessage, 'utf8') : Buffer.from(res.signedMessage);
  const seed = Buffer.from(hash(Buffer.concat([Buffer.from('liquidx/intent-key/v1:'), sig])));
  const intentKey = Keypair.fromRawEd25519Seed(seed);
  save(session, intentKeySlot(s.address), intentKey.secret());
  return { ...s, intentKey };
}

// ------------------------------------------------------------------ classic account

export interface AccountInfo {
  exists: boolean;
  xlm?: string;
  hasTrustline: boolean;
  /** USDC in the wallet, 7-decimal units. */
  usdc?: bigint;
}

export async function accountInfo(address: string): Promise<AccountInfo> {
  const res = await fetch(`${HORIZON_URL}/accounts/${address}`);
  if (res.status === 404) return { exists: false, hasTrustline: false };
  if (!res.ok) throw new Error(`Horizon ${res.status}`);
  const body = (await res.json()) as {
    balances: { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string }[];
  };
  const xlm = body.balances.find((b) => b.asset_type === 'native')?.balance;
  const line = body.balances.find((b) => b.asset_code === 'USDC' && b.asset_issuer === stellar.usdcIssuer);
  return {
    exists: true,
    xlm,
    hasTrustline: !!line,
    usdc: line ? toUnits(line.balance) : undefined,
  };
}

function toUnits(balance: string): bigint {
  const [whole, frac = ''] = balance.split('.');
  return BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, '0').slice(0, 7));
}

export async function fundWithFriendbot(address: string): Promise<void> {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`);
  if (!res.ok && res.status !== 400) throw new Error(`Friendbot failed (${res.status})`);
}

/** Adds the Circle testnet USDC trustline. Returns the transaction hash. */
export async function addUsdcTrustline(s: Session): Promise<string> {
  const account = await horizon.loadAccount(s.address);
  const tx = new TransactionBuilder(account, { fee: '1000', networkPassphrase: stellar.networkPassphrase })
    .addOperation(Operation.changeTrust({ asset: USDC }))
    .setTimeout(120)
    .build();
  let signed: ReturnType<typeof TransactionBuilder.fromXDR>;
  if ('signTransaction' in s.signer) {
    const xdr = await s.signer.signTransaction(tx.toXDR(), stellar.networkPassphrase);
    signed = TransactionBuilder.fromXDR(xdr, stellar.networkPassphrase);
  } else {
    tx.sign(s.signer);
    signed = tx;
  }
  const res = await horizon.submitTransaction(signed);
  return res.hash;
}

// ------------------------------------------------------------------ Solana recipient

interface InjectedSolana {
  isPhantom?: boolean;
  connect(): Promise<{ publicKey: { toString(): string } }>;
}

function injectedSolana(): InjectedSolana | undefined {
  const w = window as unknown as { phantom?: { solana?: InjectedSolana }; solflare?: InjectedSolana; solana?: InjectedSolana };
  return w.phantom?.solana ?? w.solflare ?? w.solana;
}

export const solanaWalletAvailable = () => !!injectedSolana();

/** Reads the address of the user's Solana wallet, to use as the payout recipient. */
export async function connectSolanaWallet(): Promise<string> {
  const w = injectedSolana();
  if (!w) throw new Error('No Solana wallet found. Install Phantom or Solflare, or paste an address.');
  const { publicKey } = await w.connect();
  return publicKey.toString();
}

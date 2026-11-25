import type { SignedIntent } from '@sdk/intent';

import { ORCHESTRATOR_API } from './config';

export type IntentStatus = 'RECEIVED' | 'RESERVED' | 'ALLOCATED' | 'SETTLED' | 'RELEASED' | 'FAILED';

export interface IntentView {
  intent_hash: string;
  status: IntentStatus;
  client: string;
  amount: string;
  fee: string;
  expiry: number;
  dest_wallet: string;
  reserve_tx: string | null;
  solana_sig: string | null;
  settle_tx: string | null;
  release_tx: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export const TERMINAL: IntentStatus[] = ['SETTLED', 'RELEASED', 'FAILED'];

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (body as { message?: string | string[] }).message;
    throw new Error(`${res.status}: ${Array.isArray(message) ? message.join(', ') : (message ?? res.statusText)}`);
  }
  return body as T;
}

export async function submitIntent(signed: SignedIntent): Promise<IntentView> {
  return json(
    await fetch(`${ORCHESTRATOR_API}/intents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ intent: signed.intent, signature: signed.signature }),
    }),
  );
}

export interface FaucetStatus {
  enabled: boolean;
  amount?: string;
}

export async function faucetStatus(): Promise<FaucetStatus> {
  return json(await fetch(`${ORCHESTRATOR_API}/faucet`));
}

/** Asks the orchestrator's testnet faucet for test USDC. Each address is paid once. */
export async function requestTestUsdc(address: string): Promise<{ hash: string; amount: string }> {
  return json(
    await fetch(`${ORCHESTRATOR_API}/faucet`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address }),
    }),
  );
}

export async function getIntent(hash: string): Promise<IntentView> {
  return json(await fetch(`${ORCHESTRATOR_API}/intents/${hash}`));
}

export async function listIntents(limit = 20, client?: string): Promise<IntentView[]> {
  const q = new URLSearchParams({ limit: String(limit) });
  if (client) q.set('client', client);
  return json(await fetch(`${ORCHESTRATOR_API}/intents?${q}`));
}

/** Whether the orchestrator answers at all (it returns 404 for an unknown hash). */
export async function orchestratorUp(): Promise<boolean> {
  try {
    const res = await fetch(`${ORCHESTRATOR_API}/health`);
    return res.ok;
  } catch {
    return false;
  }
}

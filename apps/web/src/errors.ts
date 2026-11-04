import { VaultContractError } from '@sdk/vault-client';
import type { VaultErrorName } from '@sdk/vault';

const VAULT_MESSAGES: Partial<Record<VaultErrorName, string>> = {
  Paused: 'The vault is paused by its admin.',
  InsufficientAvailable: 'Not enough available balance in the vault.',
  WithdrawLocked: 'This withdrawal is still inside its 15-minute delay.',
  WithdrawPending: 'You already have a pending withdrawal. Complete it first.',
  NoPendingWithdraw: 'There is no pending withdrawal to complete.',
  SignerMismatch: 'This account is registered with a different intent key.',
  InvalidSignature: 'This account has no intent key yet. Make a deposit first.',
  InvalidAmount: 'Amounts must be positive and use at most 6 decimals.',
  Expired: 'The intent expired before it could be locked.',
  ExpiryTooFar: 'The intent expiry is too far in the future.',
};

/** Turns chain, wallet and API errors into one short sentence for a toast. */
export function friendly(e: unknown): string {
  if (e instanceof VaultContractError) return VAULT_MESSAGES[e.errorName] ?? `Vault rejected the call: ${e.errorName}`;
  const msg = (e as Error)?.message ?? String(e);
  if (/409/.test(msg)) return 'You already have an intent in flight. Wait for it to finish.';
  if (/op_underfunded|tx_insufficient_balance/.test(msg)) return 'Not enough XLM to pay the network fee.';
  if (/Account not found|404.*accounts/i.test(msg)) return 'This account does not exist on testnet yet. Fund it with Friendbot.';
  if (/trustline|op_no_trust/i.test(msg)) return 'Add the USDC trustline first.';
  return msg.length > 200 ? `${msg.slice(0, 200)}…` : msg;
}

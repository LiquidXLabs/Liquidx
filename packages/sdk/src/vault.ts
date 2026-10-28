/** Mirrors `contracts/vault/src/errors.rs`. Codes are stable. */
export const VAULT_ERRORS = {
  1: 'NotInitialized',
  2: 'Paused',
  3: 'Unauthorized',
  4: 'InvalidSignature',
  5: 'Expired',
  6: 'ReservationExists',
  7: 'ReservationNotFound',
  8: 'InvalidStatus',
  9: 'InsufficientAvailable',
  10: 'WithdrawLocked',
  11: 'WithdrawPending',
  12: 'SignerMismatch',
  13: 'InvalidAmount',
  14: 'WrongVault',
  15: 'TooEarly',
  16: 'NoPendingWithdraw',
  17: 'ExpiryTooFar',
  18: 'InvalidConfig',
} as const;

export type VaultErrorName = (typeof VAULT_ERRORS)[keyof typeof VAULT_ERRORS];

export type ReservationStatus = 'Reserved' | 'Settled' | 'Released';

export interface Reservation {
  client: string;
  total: bigint;
  fee: bigint;
  expiry: bigint;
  status: ReservationStatus;
}

export interface VaultBalance {
  available: bigint;
  reserved: bigint;
}

/** Extracts the contract error from host diagnostics such as `Error(Contract, #9)`. */
export function parseVaultError(message: string): { code: number; name: VaultErrorName } | undefined {
  const match = /Error\(Contract, #(\d+)\)/.exec(message);
  if (!match) return undefined;
  const code = Number(match[1]);
  const name = VAULT_ERRORS[code as keyof typeof VAULT_ERRORS];
  return name ? { code, name } : undefined;
}

/** Stellar USDC uses 7 decimals, Solana USDC uses 6. Intents are always in Stellar units. */
export const STELLAR_USDC_DECIMALS = 7;
export const SOLANA_USDC_DECIMALS = 6;
export const STELLAR_TO_SOLANA_FACTOR = 10n;

/** Throws unless `amount` is a positive multiple of 10 Stellar units. */
export function assertConvertibleAmount(amount: bigint): void {
  if (amount <= 0n) {
    throw new Error(`amount must be positive, got ${amount}`);
  }
  if (amount % STELLAR_TO_SOLANA_FACTOR !== 0n) {
    throw new Error(`amount must be a multiple of 10 (7 -> 6 decimals), got ${amount}`);
  }
}

/** Converts a 7-decimal Stellar amount into the 6-decimal Solana amount. Lossless by construction. */
export function toSolanaAmount(stellarAmount: bigint): bigint {
  assertConvertibleAmount(stellarAmount);
  return stellarAmount / STELLAR_TO_SOLANA_FACTOR;
}

export function toStellarAmount(solanaAmount: bigint): bigint {
  return solanaAmount * STELLAR_TO_SOLANA_FACTOR;
}

/** Parses a human decimal string ("12.5") into integer units with the given number of decimals. */
export function parseUnits(value: string, decimals: number): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) {
    throw new Error(`invalid decimal amount: ${value}`);
  }
  const [, whole, frac = ''] = match;
  if (frac.length > decimals) {
    throw new Error(`too many decimal places in ${value} (max ${decimals})`);
  }
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
}

export function formatUnits(value: bigint, decimals: number): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

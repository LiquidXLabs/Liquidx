import { describe, expect, it } from 'vitest';

import { formatUnits, parseUnits, toSolanaAmount, toStellarAmount } from '../src';

describe('decimals', () => {
  it('converts 7-decimal Stellar units to 6-decimal Solana units', () => {
    expect(toSolanaAmount(10n)).toBe(1n);
    expect(toSolanaAmount(1_000_0000000n)).toBe(1_000_000000n);
    expect(toStellarAmount(toSolanaAmount(123_4567890n))).toBe(123_4567890n);
  });

  it('rejects amounts that would lose precision or are not positive', () => {
    expect(() => toSolanaAmount(15n)).toThrow(/multiple of 10/);
    expect(() => toSolanaAmount(1n)).toThrow();
    expect(() => toSolanaAmount(0n)).toThrow(/positive/);
    expect(() => toSolanaAmount(-10n)).toThrow(/positive/);
  });

  it('parses and formats human amounts', () => {
    expect(parseUnits('12.5', 7)).toBe(125000000n);
    expect(parseUnits('1', 7)).toBe(10000000n);
    expect(parseUnits('0.0000001', 7)).toBe(1n);
    expect(() => parseUnits('0.00000001', 7)).toThrow();
    expect(() => parseUnits('abc', 7)).toThrow();
    expect(formatUnits(125000000n, 7)).toBe('12.5');
    expect(formatUnits(10000000n, 7)).toBe('1');
  });
});

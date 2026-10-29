import { formatUnits } from '@sdk/decimals';

export const usdc7 = (v?: bigint) => (v === undefined ? '—' : trim(formatUnits(v, 7)));
export const usdc6 = (v?: bigint) => (v === undefined ? '—' : trim(formatUnits(v, 6)));
export const short = (s: string, n = 6) => (s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);

/** Shows at most 4 decimals so balances stay readable. */
function trim(v: string): string {
  const [w, f] = v.split('.');
  if (!f) return w;
  const cut = f.slice(0, 4).replace(/0+$/, '');
  return cut ? `${w}.${cut}` : w;
}

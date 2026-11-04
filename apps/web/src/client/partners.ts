import { useEffect, useState } from 'react';

import { associatedTokenAddress, solanaTokenBalance } from '../chain';
import { solana } from '../config';

/** A payout partner the client funds on another chain. Demo data: devnet wallets only. */
export interface Partner {
  id: string;
  name: string;
  kind: string;
  address: string;
  color: string;
  custom?: boolean;
}

export const DEFAULT_PARTNERS: Partner[] = [
  {
    id: 'northwind',
    name: 'Northwind Payouts',
    kind: 'Card payouts',
    address: solana.providerWallet,
    color: '#14f1c0',
  },
  {
    id: 'bluebay',
    name: 'Bluebay Remit',
    kind: 'Remittance',
    address: '66H74bDDYesk5ym4ZRzv4PiuEJhwGM6LryivkwZAtEdR',
    color: '#7aa2ff',
  },
];

const KEY = 'liquidx.partners';
const COLORS = ['#ffb547', '#ff7ab6', '#a597ff', '#3ddc97'];

function loadCustom(): Partner[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Partner[];
  } catch {
    return [];
  }
}

function saveCustom(list: Partner[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable; keep in memory */
  }
}

export function usePartners() {
  const [custom, setCustom] = useState<Partner[]>(loadCustom);
  const partners = [...DEFAULT_PARTNERS, ...custom];

  function add(name: string, address: string) {
    const next = [
      ...custom,
      { id: `c${Date.now()}`, name, kind: 'Custom partner', address, color: COLORS[custom.length % COLORS.length], custom: true },
    ];
    setCustom(next);
    saveCustom(next);
  }

  function remove(id: string) {
    const next = custom.filter((p) => p.id !== id);
    setCustom(next);
    saveCustom(next);
  }

  return { partners, add, remove };
}

/** Live USDC balances of the partners on Solana, in 6-decimal units. */
export function usePartnerBalances(partners: Partner[], tick: unknown): Record<string, bigint> {
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const key = partners.map((p) => p.address).join(',');
  useEffect(() => {
    let live = true;
    const load = async () => {
      const entries = await Promise.all(
        partners.map(
          async (p) => [p.address, await solanaTokenBalance(associatedTokenAddress(p.address, solana.usdcMint))] as const,
        ),
      );
      if (live) setBalances(Object.fromEntries(entries));
    };
    void load();
    const t = setInterval(() => void load(), 6000);
    return () => {
      live = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  return balances;
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

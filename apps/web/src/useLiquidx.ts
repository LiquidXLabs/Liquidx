import { useCallback, useEffect, useMemo, useState } from 'react';

import { formatUnits } from '@sdk/decimals';
import { stellarExpertTx } from '@sdk/explorer';
import { DEST_CHAIN_SOLANA, signIntent } from '@sdk/intent';
import { destWalletFromBase58 } from '@sdk/solana';

import {
  faucetStatus,
  getIntent,
  listIntents,
  orchestratorUp,
  requestTestUsdc,
  submitIntent,
  TERMINAL,
  type FaucetStatus,
  type IntentView,
} from './api';
import { loadBalances, loadVaultAccount, vault, type Balances, type VaultAccount } from './chain';
import { setupOf, type Busy } from './components/Account';
import type { SendParams } from './components/Console';
import { solana, stellar } from './config';
import { friendly } from './errors';
import { short } from './format';
import {
  accountInfo,
  addUsdcTrustline,
  connectFreighter,
  connectSecret,
  connectSolanaWallet,
  disconnect,
  freighterInstalled,
  fundWithFriendbot,
  restoreSession,
  unlockIntentKey,
  watchFreighter,
  type AccountInfo,
  type Session,
} from './wallet';

export interface Toast {
  id: number;
  kind: 'ok' | 'err';
  text: string;
  href?: string;
}

function validSolana(address: string): boolean {
  try {
    destWalletFromBase58(address);
    return true;
  } catch {
    return false;
  }
}

/**
 * Wallet session, live balances, orchestrator status and every client action. Shared by the
 * client dashboard (`/app`) and the under-the-hood view (`/`).
 */
/** Friendbot returns before Horizon has indexed the new account; wait for it. */
async function waitForAccount(address: string): Promise<AccountInfo> {
  for (let i = 0; i < 15; i++) {
    const info = await accountInfo(address).catch(() => undefined);
    if (info?.exists) return info;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('The new account did not appear on testnet. Try again.');
}

export function useLiquidx(opts: { historyLimit?: number } = {}) {
  const [session, setSession] = useState<Session>();
  const [freighter, setFreighter] = useState<boolean>();
  const [acct, setAcct] = useState<AccountInfo>();
  const [va, setVa] = useState<VaultAccount>();
  const [recipient, setRecipient] = useState(solana.providerWallet);
  const [balances, setBalances] = useState<Balances>({});
  const [online, setOnline] = useState<boolean>();
  const [history, setHistory] = useState<IntentView[]>([]);
  const [mineOnly, setMineOnly] = useState(true);
  const [active, setActive] = useState<IntentView>();
  const [busy, setBusy] = useState<Busy>();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [faucet, setFaucet] = useState<FaucetStatus>();
  /** What account activation is doing right now, for the button label. */
  const [activating, setActivating] = useState<string>();

  const address = session?.address;
  const setup = useMemo(() => setupOf(acct, va, session), [acct, va, session]);
  const limit = opts.historyLimit ?? 15;

  const toast = useCallback((kind: Toast['kind'], text: string, href?: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text, href }].slice(-4));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 8000);
  }, []);

  // ---------------------------------------------------------------- data

  const refresh = useCallback(async () => {
    // Each source updates on its own, so a slow Solana RPC never holds back the Stellar balance.
    const upCheck = orchestratorUp();
    await Promise.all([
      upCheck.then(setOnline),
      loadBalances(address, validSolana(recipient) ? recipient : solana.providerWallet)
        .catch(() => ({}) as Balances)
        .then(setBalances),
      (address ? accountInfo(address).catch(() => undefined) : Promise.resolve(undefined)).then(setAcct),
      (address ? loadVaultAccount(address).catch(() => undefined) : Promise.resolve(undefined)).then(setVa),
    ]);
    if (await upCheck) setHistory(await listIntents(limit, mineOnly ? address : undefined).catch(() => []));
  }, [address, recipient, mineOnly, limit]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 5000);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    if (online) void faucetStatus().then(setFaucet, () => setFaucet({ enabled: false }));
  }, [online]);

  useEffect(() => {
    void freighterInstalled().then(setFreighter);
    // `?demo` on the dev server signs in as the local Stellar CLI client identity.
    if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('demo')) {
      void fetch('/dev/client-secret')
        .then((r) => (r.ok ? (r.json() as Promise<{ secret: string }>) : Promise.reject()))
        .then(({ secret }) => setSession(connectSecret(secret)))
        .catch(() => undefined);
      return;
    }
    void restoreSession().then((s) => s && setSession(s));
  }, []);

  // Follow account switches inside Freighter.
  useEffect(() => {
    if (session?.kind !== 'freighter') return;
    return watchFreighter((addr) => {
      if (addr !== session.address) {
        void connectFreighter()
          .then((s) => {
            setSession(s);
            setActive(undefined);
            toast('ok', `Switched to ${short(s.address, 4)}`);
          })
          .catch(() => undefined);
      }
    });
  }, [session, toast]);

  // Follow the active intent until it reaches a terminal status.
  useEffect(() => {
    if (!active || TERMINAL.includes(active.status)) return;
    const t = setTimeout(async () => {
      try {
        const next = await getIntent(active.intent_hash);
        setActive(next);
        if (next.status !== active.status) void refresh();
        if (next.status !== active.status && next.status === 'FAILED') toast('err', next.error ?? 'Payout failed');
      } catch {
        /* retry on next tick */
      }
    }, 1000);
    return () => clearTimeout(t);
  }, [active, refresh, toast]);

  // ---------------------------------------------------------------- actions

  async function run<T>(kind: Busy, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(kind);
    try {
      return await fn();
    } catch (e) {
      toast('err', friendly(e));
      return undefined;
    } finally {
      setBusy(undefined);
    }
  }

  /** Makes sure the session can sign intents, prompting Freighter once if needed. */
  async function withIntentKey(s: Session): Promise<Session> {
    if (s.intentKey) return s;
    const next = await unlockIntentKey(s);
    setSession(next);
    return next;
  }

  const actions = {
    connectFreighter: () =>
      run('connect', async () => {
        const s = await connectFreighter();
        setSession(s);
        toast('ok', `Connected ${short(s.address, 4)}`);
        return true;
      }),
    connectDev: () =>
      run('connect', async () => {
        const res = await fetch('/dev/client-secret');
        if (!res.ok) throw new Error(`Could not load the CLI identity: ${await res.text()}`);
        const { identity, secret } = (await res.json()) as { identity: string; secret: string };
        setSession(connectSecret(secret));
        toast('ok', `Using testnet identity “${identity}”`);
        return true;
      }),
    connectSecret: (secret: string) =>
      run('connect', async () => {
        setSession(connectSecret(secret));
        return true;
      }),
    disconnect: () => {
      disconnect(session);
      setSession(undefined);
      setActive(undefined);
      setAcct(undefined);
      setVa(undefined);
    },
    /**
     * One-click onboarding: test XLM, the USDC trustline, the intent key and test USDC, skipping
     * whatever is already done. Only the trustline and the intent key need a wallet approval.
     */
    activate: () =>
      run('activate', async () => {
        try {
          let s = session!;
          let info = await accountInfo(s.address);
          if (!info.exists) {
            setActivating('Adding test XLM…');
            await fundWithFriendbot(s.address);
            info = await waitForAccount(s.address);
          }
          if (!info.hasTrustline) {
            setActivating('Approve USDC in your wallet…');
            await addUsdcTrustline(s);
          }
          if (!s.intentKey) {
            setActivating('Sign to create your key…');
            s = await withIntentKey(s);
          }
          const hasFunds = (info.usdc ?? 0n) > 0n || setup.deposited;
          if (faucet?.enabled && !hasFunds) {
            setActivating('Sending you test USDC…');
            await requestTestUsdc(s.address).catch((e: Error) => {
              if (!e.message.startsWith('409')) throw e;
            });
          }
          await refresh();
          toast('ok', 'Account activated');
          return true;
        } finally {
          setActivating(undefined);
        }
      }),
    useSolanaWallet: () =>
      run('connect', async () => {
        const addr = await connectSolanaWallet();
        setRecipient(addr);
        return addr;
      }),
    deposit: (amount: bigint) =>
      run('deposit', async () => {
        let s = session!;
        // The first deposit registers the intent key; later ones repeat the registered key.
        let signerKey = va?.signer;
        if (!signerKey) {
          s = await withIntentKey(s);
          signerKey = Buffer.from(s.intentKey!.rawPublicKey());
        }
        const { hash } = await vault.deposit(s.signer, amount, signerKey);
        toast('ok', `Deposited ${formatUnits(amount, 7)} USDC`, stellarExpertTx(hash));
        await refresh();
        return hash;
      }),
    /** Signs and submits an intent. Resolves with the orchestrator's view of it. */
    send: (p: SendParams) =>
      run('send', async () => {
        const s = await withIntentKey(session!);
        const signed = signIntent(
          {
            vault: stellar.vaultContractId,
            client: s.address,
            amount: p.amount,
            fee: p.fee,
            expiry: BigInt(Math.floor(Date.now() / 1000) + p.lifetimeSec),
            destChain: DEST_CHAIN_SOLANA,
            destWallet: destWalletFromBase58(p.recipient),
            nonce: BigInt(Date.now()),
          },
          s.intentKey!,
        );
        const view = await submitIntent(signed);
        setActive(view);
        return view;
      }),
    requestWithdraw: (amount: bigint) =>
      run('request', async () => {
        const { hash } = await vault.requestWithdraw(session!.signer, amount);
        toast('ok', 'Withdrawal requested. It unlocks in 15 minutes.', stellarExpertTx(hash));
        await refresh();
        return hash;
      }),
    withdraw: () =>
      run('withdraw', async () => {
        const { hash } = await vault.withdraw(session!.signer);
        toast('ok', 'Withdrawn to your wallet', stellarExpertTx(hash));
        await refresh();
        return hash;
      }),
  };

  return {
    session,
    freighter,
    acct,
    va,
    setup,
    recipient,
    setRecipient,
    balances,
    online,
    history,
    mineOnly,
    setMineOnly,
    active,
    setActive,
    busy,
    activating,
    faucet,
    toasts,
    toast,
    refresh,
    actions,
  };
}

export type Liquidx = ReturnType<typeof useLiquidx>;

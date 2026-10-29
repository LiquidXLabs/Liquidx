import { Keypair } from '@stellar/stellar-sdk';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { parseUnits } from '@sdk/decimals';
import { stellarExpertTx } from '@sdk/explorer';
import { DEST_CHAIN_SOLANA, signIntent } from '@sdk/intent';
import { destWalletFromBase58 } from '@sdk/solana';

import { getIntent, listIntents, orchestratorUp, submitIntent, TERMINAL, type IntentView } from './api';
import { loadBalances, vault, type Balances } from './chain';
import { FlowMap, phaseOf } from './components/FlowMap';
import { ClientPanel, IntentTracker, SendPanel } from './components/Panels';
import { Activity, Footer, Guarantees, Hero, Nav } from './components/Sections';
import { solana, stellar } from './config';
import { short } from './format';

const SECRET_KEY = 'liquidx.clientSecret';

interface Toast {
  id: number;
  kind: 'ok' | 'err';
  text: string;
  href?: string;
}

function readSecret(): string {
  try {
    return sessionStorage.getItem(SECRET_KEY) ?? '';
  } catch {
    return '';
  }
}

export function App() {
  const [secret, setSecret] = useState(readSecret);
  const keypair = useMemo(() => {
    try {
      return secret ? Keypair.fromSecret(secret) : undefined;
    } catch {
      return undefined;
    }
  }, [secret]);

  const [provider, setProvider] = useState(solana.providerWallet);
  const [balances, setBalances] = useState<Balances>({});
  const [online, setOnline] = useState<boolean | undefined>();
  const [history, setHistory] = useState<IntentView[]>([]);
  const [active, setActive] = useState<IntentView>();
  const [busy, setBusy] = useState<'deposit' | 'send'>();
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toast = useCallback((kind: Toast['kind'], text: string, href?: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text, href }].slice(-4));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 7000);
  }, []);

  const refresh = useCallback(async () => {
    const [b, up] = await Promise.all([
      loadBalances(keypair?.publicKey(), provider).catch(() => ({})),
      orchestratorUp(),
    ]);
    setBalances(b);
    setOnline(up);
    if (up) setHistory(await listIntents(15).catch(() => []));
  }, [keypair, provider]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 5000);
    return () => clearInterval(t);
  }, [refresh]);

  // Follow the active intent until it reaches a terminal status.
  useEffect(() => {
    if (!active || TERMINAL.includes(active.status)) return;
    const t = setTimeout(async () => {
      try {
        const next = await getIntent(active.intent_hash);
        setActive(next);
        if (next.status !== active.status) {
          void refresh();
          if (next.status === 'SETTLED') toast('ok', `Intent ${short(next.intent_hash, 6)} settled`);
          if (next.status === 'FAILED') toast('err', next.error ?? 'Intent failed');
        }
      } catch {
        /* retry on next tick */
      }
    }, 1200);
    return () => clearTimeout(t);
  }, [active, refresh, toast]);

  function saveSecret(s: string) {
    setSecret(s);
    try {
      sessionStorage.setItem(SECRET_KEY, s);
    } catch {
      /* storage unavailable; keep in memory */
    }
  }

  async function loadDevSecret() {
    try {
      const res = await fetch('/dev/client-secret');
      if (!res.ok) throw new Error(await res.text());
      const { identity, secret: s } = (await res.json()) as { identity: string; secret: string };
      saveSecret(s);
      toast('ok', `Using testnet identity “${identity}”`);
    } catch (e) {
      toast('err', `Could not load identity: ${(e as Error).message}`);
    }
  }

  async function deposit(amount: string) {
    if (!keypair) return;
    setBusy('deposit');
    try {
      const { hash } = await vault.deposit(keypair, parseUnits(amount, 7));
      toast('ok', `Deposited ${amount} USDC`, stellarExpertTx(hash));
      await refresh();
    } catch (e) {
      toast('err', `Deposit failed: ${(e as Error).message}`);
    } finally {
      setBusy(undefined);
    }
  }

  async function send(amount: string, fee: string, lifetime: number) {
    if (!keypair) return;
    setBusy('send');
    try {
      const signed = signIntent(
        {
          vault: stellar.vaultContractId,
          client: keypair.publicKey(),
          amount: parseUnits(amount, 7),
          fee: parseUnits(fee, 7),
          expiry: BigInt(Math.floor(Date.now() / 1000) + lifetime),
          destChain: DEST_CHAIN_SOLANA,
          destWallet: destWalletFromBase58(provider),
          nonce: BigInt(Date.now()),
        },
        keypair,
      );
      setActive(await submitIntent(signed));
      document.getElementById('demo')?.scrollIntoView({ behavior: 'smooth' });
    } catch (e) {
      toast('err', (e as Error).message);
    } finally {
      setBusy(undefined);
    }
  }

  const phase = phaseOf(active, busy === 'deposit');
  const sendBlocked = !online
    ? 'Start the orchestrator to send intents.'
    : !keypair
      ? 'Choose a client account first.'
      : undefined;

  return (
    <>
      <div className="bg-glow" aria-hidden="true" />
      <Nav online={online} />
      <main className="page">
        <Hero />

        {online === false && (
          <div className="banner">
            The orchestrator is offline. Run <code>./scripts/start-orchestrator.sh</code>; this page reconnects on its
            own.
          </div>
        )}

        <section className="section" id="demo">
          <div className="section-head">
            <h2>Live demo</h2>
            <p>Real transactions on Stellar Testnet and Solana Devnet. Balances refresh every few seconds.</p>
          </div>
          <FlowMap balances={balances} phase={phase} />
          <div className="demo-row">
            <ClientPanel
                keypair={keypair}
                secret={secret}
                onSecret={saveSecret}
                onLoadDev={loadDevSecret}
                onDeposit={deposit}
                busy={busy === 'deposit'}
              />
              <SendPanel
                provider={provider}
                onProvider={setProvider}
                disabled={!!sendBlocked}
                disabledReason={sendBlocked}
                busy={busy === 'send'}
                onSend={send}
              />
            {active ? (
              <IntentTracker intent={active} />
            ) : (
              <div className="panel empty">
                <div className="panel-head">
                  <span className="step-badge">3</span>
                  <div>
                    <h3>Watch it settle</h3>
                    <p>After you send, each on-chain step appears here with a link to the explorer.</p>
                  </div>
                </div>
                <ol className="ghost-steps">
                  <li>Locked on Stellar</li>
                  <li>Paid on Solana</li>
                  <li>Settled to treasury</li>
                </ol>
              </div>
            )}
          </div>
        </section>

        <Guarantees />
        <Activity items={history} onSelect={(i) => {
          setActive(i);
          document.getElementById('demo')?.scrollIntoView({ behavior: 'smooth' });
        }} />
      </main>
      <Footer />

      <div className="toasts" role="status">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            <span>{t.text}</span>
            {t.href && (
              <a href={t.href} target="_blank" rel="noreferrer">
                View ↗
              </a>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

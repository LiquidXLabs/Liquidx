import { Keypair } from '@stellar/stellar-sdk';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { formatUnits, parseUnits } from '@sdk/decimals';
import { solanaExplorerAddress, solanaExplorerTx, stellarExpertContract, stellarExpertTx } from '@sdk/explorer';
import { DEST_CHAIN_SOLANA, signIntent } from '@sdk/intent';
import { destWalletFromBase58 } from '@sdk/solana';

import { getIntent, listIntents, orchestratorUp, submitIntent, TERMINAL, type IntentView } from './api';
import { loadBalances, vault, type Balances } from './chain';
import { solana, stellar } from './config';

const SECRET_KEY = 'liquidx.clientSecret';

const usdc7 = (v?: bigint) => (v === undefined ? '—' : formatUnits(v, 7));
const usdc6 = (v?: bigint) => (v === undefined ? '—' : formatUnits(v, 6));
const short = (s: string, n = 6) => (s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);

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
  const [log, setLog] = useState<{ kind: 'ok' | 'err'; text: string; href?: string }[]>([]);
  const [busy, setBusy] = useState<string>();

  const note = (kind: 'ok' | 'err', text: string, href?: string) =>
    setLog((l) => [{ kind, text, href }, ...l].slice(0, 6));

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
        if (next.status !== active.status) void refresh();
      } catch {
        /* retry on next tick */
      }
    }, 1200);
    return () => clearTimeout(t);
  }, [active, refresh]);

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
      note('ok', `Loaded testnet identity "${identity}" from the Stellar CLI`);
    } catch (e) {
      note('err', `Could not load identity: ${(e as Error).message}`);
    }
  }

  async function deposit(amount: string) {
    if (!keypair) return;
    setBusy('deposit');
    try {
      const { hash } = await vault.deposit(keypair, parseUnits(amount, 7));
      note('ok', `Deposited ${amount} USDC into the vault`, stellarExpertTx(hash));
      await refresh();
    } catch (e) {
      note('err', `Deposit failed: ${(e as Error).message}`);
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
      note('ok', `Signed intent ${short(signed.intent_hash, 8)} in the browser`);
      setActive(await submitIntent(signed));
    } catch (e) {
      note('err', (e as Error).message);
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className="page">
      <header className="header">
        <div>
          <h1>Liquidx demo console</h1>
          <p className="lead">
            One USDC balance on Stellar funds a provider wallet on Solana in seconds. The client's money stays on
            Stellar; Liquidx advances its own inventory on Solana and is repaid on Stellar.
          </p>
        </div>
        <div className="pills">
          <span className="pill">Stellar Testnet</span>
          <span className="pill">Solana Devnet</span>
          <span className={`pill ${online ? 'pill-ok' : online === false ? 'pill-bad' : ''}`}>
            orchestrator {online === undefined ? '…' : online ? 'online' : 'offline'}
          </span>
        </div>
      </header>

      {online === false && (
        <div className="banner">
          The orchestrator is not running. Start it with <code>./scripts/start-orchestrator.sh</code>, then this page
          picks it up automatically.
        </div>
      )}

      <Flow active={active} />

      <section className="grid two">
        <div className="card">
          <h2>Stellar side</h2>
          <Balance label="Client wallet" hint="USDC the client still holds" value={usdc7(balances.clientWallet)} />
          <Balance
            label="Vault: available"
            hint="Deposited, free to back new payments"
            value={usdc7(balances.vaultAvailable)}
          />
          <Balance
            label="Vault: reserved"
            hint="Locked against an in-flight intent"
            value={usdc7(balances.vaultReserved)}
            highlight={(balances.vaultReserved ?? 0n) > 0n}
          />
          <Balance label="Liquidx treasury" hint="Repaid amount + fee after settle" value={usdc7(balances.treasury)} />
          <p className="links">
            <a href={stellarExpertContract(stellar.vaultContractId)} target="_blank" rel="noreferrer">
              Vault contract ↗
            </a>
          </p>
        </div>
        <div className="card">
          <h2>Solana side</h2>
          <Balance label="Liquidx inventory" hint="Pre-funded USDC that pays providers" value={usdc6(balances.inventory)} />
          <Balance label="Provider wallet" hint="The payment provider being funded" value={usdc6(balances.provider)} />
          <label className="field">
            <span>Provider wallet (Solana address)</span>
            <input value={provider} onChange={(e) => setProvider(e.target.value.trim())} spellCheck={false} />
          </label>
          <p className="links">
            <a href={solanaExplorerAddress(solana.programId)} target="_blank" rel="noreferrer">
              Allocation program ↗
            </a>
            <a href={solanaExplorerAddress(solana.inventory)} target="_blank" rel="noreferrer">
              Inventory ↗
            </a>
          </p>
        </div>
      </section>

      <section className="grid two">
        <ClientCard
          keypair={keypair}
          secret={secret}
          onSecret={saveSecret}
          onLoadDev={loadDevSecret}
          onDeposit={deposit}
          busy={busy === 'deposit'}
        />
        <SendCard disabled={!keypair || !online} busy={busy === 'send'} onSend={send} />
      </section>

      {active && <ActiveIntent intent={active} />}

      {log.length > 0 && (
        <section className="card">
          <h2>Activity</h2>
          <ul className="log">
            {log.map((l, i) => (
              <li key={i} className={l.kind}>
                {l.text}{' '}
                {l.href && (
                  <a href={l.href} target="_blank" rel="noreferrer">
                    view ↗
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <History items={history} onSelect={setActive} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

const STAGES = [
  { key: 'RECEIVED', title: 'Intent signed', body: 'Client signs amount, fee, expiry and the Solana wallet with its Stellar key.' },
  { key: 'RESERVED', title: 'Locked on Stellar', body: 'Vault moves amount + fee from available to reserved. Nothing is paid before this.' },
  { key: 'ALLOCATED', title: 'Paid on Solana', body: "Liquidx inventory pays the provider. A PDA per intent makes a second payout impossible." },
  { key: 'SETTLED', title: 'Settled on Stellar', body: 'Reserved funds move to the Liquidx treasury, repaying the advance plus fee.' },
] as const;

const ORDER = ['RECEIVED', 'RESERVED', 'ALLOCATED', 'SETTLED'];

function Flow({ active }: { active?: IntentView }) {
  const reached = active ? ORDER.indexOf(active.status) : -1;
  return (
    <section className="flow">
      {STAGES.map((s, i) => {
        const state = !active ? '' : i < reached || active.status === 'SETTLED' ? 'done' : i === reached ? 'now' : '';
        return (
          <div key={s.key} className={`stage ${state}`}>
            <div className="stage-n">{i + 1}</div>
            <div>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
            </div>
          </div>
        );
      })}
    </section>
  );
}

function Balance({ label, hint, value, highlight }: { label: string; hint: string; value: string; highlight?: boolean }) {
  const prev = useRef(value);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (prev.current !== value && prev.current !== '—') {
      setFlash(true);
      const t = setTimeout(() => setFlash(false), 1500);
      prev.current = value;
      return () => clearTimeout(t);
    }
    prev.current = value;
  }, [value]);
  return (
    <div className={`balance ${flash ? 'flash' : ''} ${highlight ? 'hl' : ''}`}>
      <div>
        <div className="balance-label">{label}</div>
        <div className="balance-hint">{hint}</div>
      </div>
      <div className="balance-value">
        {value} <span>USDC</span>
      </div>
    </div>
  );
}

function ClientCard(props: {
  keypair?: Keypair;
  secret: string;
  onSecret: (s: string) => void;
  onLoadDev: () => void;
  onDeposit: (amount: string) => void;
  busy: boolean;
}) {
  const [amount, setAmount] = useState('2');
  return (
    <div className="card">
      <h2>1 · Client</h2>
      {props.keypair ? (
        <p className="mono">
          {short(props.keypair.publicKey(), 10)}{' '}
          <button className="link" onClick={() => props.onSecret('')}>
            change
          </button>
        </p>
      ) : (
        <>
          <p className="muted">
            The client signs with a Stellar key. Testnet only: the secret stays in this browser tab.
          </p>
          <button onClick={props.onLoadDev}>Load demo client from Stellar CLI</button>
          <label className="field">
            <span>…or paste a testnet secret (S…)</span>
            <input
              type="password"
              value={props.secret}
              onChange={(e) => props.onSecret(e.target.value.trim())}
              placeholder="S…"
            />
          </label>
        </>
      )}
      <div className="row">
        <label className="field grow">
          <span>Deposit into the vault (one-time top-up)</span>
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
        </label>
        <button disabled={!props.keypair || props.busy} onClick={() => props.onDeposit(amount)}>
          {props.busy ? 'Depositing…' : 'Deposit'}
        </button>
      </div>
    </div>
  );
}

function SendCard(props: { disabled: boolean; busy: boolean; onSend: (a: string, f: string, life: number) => void }) {
  const [amount, setAmount] = useState('1');
  const [fee, setFee] = useState('0.01');
  const [life, setLife] = useState(300);
  return (
    <div className="card">
      <h2>2 · Fund the provider on Solana</h2>
      <p className="muted">
        Signs an intent in the browser and sends it to the orchestrator, which runs lock → pay → settle.
      </p>
      <div className="row">
        <label className="field grow">
          <span>Amount (USDC)</span>
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
        </label>
        <label className="field grow">
          <span>Fee (USDC)</span>
          <input value={fee} onChange={(e) => setFee(e.target.value)} inputMode="decimal" />
        </label>
        <label className="field grow">
          <span>Expires in (s)</span>
          <input
            type="number"
            min={140}
            max={600}
            value={life}
            onChange={(e) => setLife(Number(e.target.value))}
          />
        </label>
      </div>
      <button className="primary" disabled={props.disabled || props.busy} onClick={() => props.onSend(amount, fee, life)}>
        {props.busy ? 'Submitting…' : 'Sign & send intent'}
      </button>
    </div>
  );
}

function ActiveIntent({ intent }: { intent: IntentView }) {
  const steps = [
    { label: 'Recorded by orchestrator', done: true, href: undefined as string | undefined, tx: '' },
    { label: 'Reserve on Stellar', done: !!intent.reserve_tx || ORDER.indexOf(intent.status) >= 1, tx: intent.reserve_tx, href: intent.reserve_tx ? stellarExpertTx(intent.reserve_tx) : undefined },
    { label: 'Allocate on Solana', done: !!intent.solana_sig, tx: intent.solana_sig, href: intent.solana_sig ? solanaExplorerTx(intent.solana_sig) : undefined },
    { label: 'Settle on Stellar', done: intent.status === 'SETTLED', tx: intent.settle_tx, href: intent.settle_tx ? stellarExpertTx(intent.settle_tx) : undefined },
  ];
  if (intent.release_tx) {
    steps.push({ label: 'Released back to client', done: true, tx: intent.release_tx, href: stellarExpertTx(intent.release_tx) });
  }
  const running = !TERMINAL.includes(intent.status);
  return (
    <section className="card">
      <h2>
        Intent <span className="mono">{short(intent.intent_hash, 8)}</span>{' '}
        <span className={`status s-${intent.status}`}>{intent.status}</span>
      </h2>
      <p className="muted">
        {formatUnits(BigInt(intent.amount), 7)} USDC + {formatUnits(BigInt(intent.fee), 7)} fee → {short(intent.dest_wallet)} ·
        expires {new Date(intent.expiry * 1000).toLocaleTimeString()}
      </p>
      <ol className="timeline">
        {steps.map((s, i) => {
          const current = running && !s.done && steps.slice(0, i).every((p) => p.done);
          return (
            <li key={s.label} className={s.done ? 'done' : current ? 'now' : ''}>
              <span className="dot" />
              <span>{s.label}</span>
              {s.href && s.tx && (
                <a href={s.href} target="_blank" rel="noreferrer" className="mono">
                  {short(s.tx, 8)} ↗
                </a>
              )}
              {current && <span className="spinner" />}
            </li>
          );
        })}
      </ol>
      {intent.error && <p className={intent.status === 'FAILED' ? 'error' : 'muted'}>{intent.error}</p>}
    </section>
  );
}

function History({ items, onSelect }: { items: IntentView[]; onSelect: (i: IntentView) => void }) {
  if (items.length === 0) return null;
  return (
    <section className="card">
      <h2>Recent intents</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Intent</th>
              <th>Status</th>
              <th>Amount</th>
              <th>Created</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.intent_hash} onClick={() => onSelect(i)}>
                <td className="mono">{short(i.intent_hash, 8)}</td>
                <td>
                  <span className={`status s-${i.status}`}>{i.status}</span>
                </td>
                <td>{formatUnits(BigInt(i.amount), 7)} USDC</td>
                <td>{new Date(i.created_at).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

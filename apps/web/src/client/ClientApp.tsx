import { useEffect, useMemo, useRef, useState } from 'react';

import { formatUnits } from '@sdk/decimals';
import { solanaExplorerTx, stellarExpertTx } from '@sdk/explorer';
import { destWalletFromBase58 } from '@sdk/solana';

import { TERMINAL, type IntentView } from '../api';
import { AccountCard, ConnectCard } from '../components/Account';
import { DepositTab, parseUsdc, WithdrawTab, type ConsoleProps } from '../components/Console';
import { Logo } from '../components/Sections';
import { Toasts } from '../components/Toasts';
import { short, usdc6, usdc7 } from '../format';
import { useLiquidx, type Liquidx } from '../useLiquidx';
import { initials, usePartnerBalances, usePartners, type Partner } from './partners';
import { RouteMap, TransferBeam } from './RouteMap';
import './client.css';

const FEE = 100_000n; // 0.01 USDC, 7 decimals
const LIFETIME_SEC = 300;

type Modal = { kind: 'topup'; partner: Partner } | { kind: 'deposit' } | { kind: 'withdraw' } | { kind: 'partner' };

/** The client-facing dashboard: one balance on Stellar, payout partners on other chains. */
export function ClientApp() {
  const lx = useLiquidx({ historyLimit: 25 });
  const { session, actions, busy } = lx;
  const { partners, add, remove } = usePartners();
  const partnerBalances = usePartnerBalances(partners, lx.active?.status);
  const [modal, setModal] = useState<Modal>();
  const byAddress = useMemo(() => new Map(partners.map((p) => [p.address, p])), [partners]);
  const setupDone = lx.setup.funded && lx.setup.trustline && lx.setup.deposited && !lx.setup.keyMismatch;
  const loading = !!session && (!lx.acct || !lx.va);

  const consoleProps: ConsoleProps = {
    tab: 'deposit',
    onTab: () => undefined,
    session,
    acct: lx.acct,
    va: lx.va,
    setup: lx.setup,
    busy,
    online: lx.online,
    recipient: lx.recipient,
    onRecipient: lx.setRecipient,
    onUseSolanaWallet: actions.useSolanaWallet,
    onDeposit: (a) => void actions.deposit(a).then((ok) => ok && setModal(undefined)),
    onSend: () => undefined,
    onRequestWithdraw: (a) => void actions.requestWithdraw(a),
    onWithdraw: () => void actions.withdraw().then((ok) => ok && setModal(undefined)),
  };

  return (
    <div className="capp">
      <header className="ctop">
        <a className="brand" href="/app">
          <Logo /> Liquidx <span className="ctag">Treasury</span>
        </a>
        <div className="ctop-right">
          <span className={`netbadge ${lx.online === false ? 'bad' : ''}`}>
            <span className="dot" />
            {lx.online === false ? 'Service offline' : 'Testnet'}
          </span>
          <a className="ctop-link" href="/">
            Under the hood ↗
          </a>
          {session && (
            <div className="wallet-chip">
              <span className="avatar sm">{session.address.slice(1, 3)}</span>
              <span className="mono">{short(session.address, 4)}</span>
              <button className="linkish" onClick={actions.disconnect}>
                Disconnect
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="cmain">
        {!session ? (
          <Welcome lx={lx} />
        ) : (
          <>
            <div className={`ctop-grid ${setupDone ? '' : 'onboarding'}`}>
              <BalanceCard lx={lx} partners={partners} onDeposit={() => setModal({ kind: 'deposit' })} onWithdraw={() => setModal({ kind: 'withdraw' })} />
              {setupDone || loading ? (
                <StatsCard history={lx.history} />
              ) : (
                <AccountCard
                  session={session}
                  acct={lx.acct}
                  va={lx.va}
                  setup={lx.setup}
                  busy={busy}
                  activating={lx.activating}
                  faucet={lx.faucet}
                  onDisconnect={actions.disconnect}
                  onActivate={() => void actions.activate().then((ok) => ok && setModal({ kind: 'deposit' }))}
                  onGoDeposit={() => setModal({ kind: 'deposit' })}
                />
              )}
            </div>

            <section className="csection">
              <div className="csection-head">
                <div>
                  <h2>Payout partners</h2>
                  <p>Top up any partner from your one balance. They receive USDC on their own chain in seconds.</p>
                </div>
              </div>
              <div className="partners">
                {partners.map((p) => (
                  <div key={p.id} className="partner">
                    <div className="partner-top">
                      <span className="p-avatar" style={{ background: p.color }}>
                        {initials(p.name)}
                      </span>
                      <div className="grow">
                        <div className="p-name">{p.name}</div>
                        <div className="p-kind">{p.kind}</div>
                      </div>
                      {p.custom && (
                        <button className="icon-btn" title="Remove partner" onClick={() => remove(p.id)}>
                          ✕
                        </button>
                      )}
                    </div>
                    <div className="p-chain">
                      <span className="chain-logo cl-solana" /> Solana · USDC
                      <span className="mono p-addr">{short(p.address, 4)}</span>
                    </div>
                    <div className="p-bal">
                      <span>Partner balance</span>
                      <b>
                        {usdc6(partnerBalances[p.address])} <small>USDC</small>
                      </b>
                    </div>
                    <button
                      className="topup-btn"
                      disabled={!setupDone || lx.online === false}
                      onClick={() => setModal({ kind: 'topup', partner: p })}
                    >
                      Top up
                    </button>
                  </div>
                ))}
                <button className="partner add" onClick={() => setModal({ kind: 'partner' })}>
                  <span className="plus">+</span>
                  Add partner
                  <small>Any Solana wallet</small>
                </button>
              </div>
            </section>

            <section className="csection">
              <div className="csection-head">
                <div>
                  <h2>Activity</h2>
                  <p>Every top-up from this account.</p>
                </div>
              </div>
              <ActivityTable history={lx.history} byAddress={byAddress} />
            </section>
          </>
        )}
      </main>

      {modal?.kind === 'topup' && (
        <TopUpModal lx={lx} partner={modal.partner} onClose={() => setModal(undefined)} />
      )}
      {modal?.kind === 'deposit' && (
        <ModalShell title="Add funds" onClose={() => setModal(undefined)}>
          <DepositTab {...consoleProps} />
        </ModalShell>
      )}
      {modal?.kind === 'withdraw' && (
        <ModalShell title="Withdraw" onClose={() => setModal(undefined)}>
          <WithdrawTab {...consoleProps} />
        </ModalShell>
      )}
      {modal?.kind === 'partner' && (
        <AddPartnerModal
          lx={lx}
          onAdd={(name, address) => {
            add(name, address);
            setModal(undefined);
          }}
          onClose={() => setModal(undefined)}
        />
      )}
      <Toasts toasts={lx.toasts} />
    </div>
  );
}

// ------------------------------------------------------------------ welcome

function Welcome({ lx }: { lx: Liquidx }) {
  return (
    <div className="welcome">
      <div>
        <div className="eyebrow">Liquidx Treasury</div>
        <h1>
          Fund payout partners on any chain.
          <br />
          <span className="g-stellar">From one balance.</span>
        </h1>
        <p className="hero-sub left">
          Keep a single USDC balance on Stellar. When a partner on another chain needs funds, Liquidx delivers them in
          seconds. No pre-funding, no bridging, no reconciliation.
        </p>
        <ul className="perks">
          <li>
            <b>Seconds, not days</b>
            <span>Partners receive USDC on Solana about 30 seconds after you approve.</span>
          </li>
          <li>
            <b>One balance</b>
            <span>Your funds stay in a Stellar vault and are debited only once a top-up is delivered.</span>
          </li>
          <li>
            <b>Exactly once</b>
            <span>Every top-up is signed by you and can be paid out only once, enforced on-chain.</span>
          </li>
        </ul>
      </div>
      <ConnectCard
        freighter={lx.freighter}
        busy={lx.busy}
        onFreighter={lx.actions.connectFreighter}
        onDevIdentity={lx.actions.connectDev}
        onSecret={lx.actions.connectSecret}
      />
    </div>
  );
}

// ------------------------------------------------------------------ balance + stats

function BalanceCard({
  lx,
  partners,
  onDeposit,
  onWithdraw,
}: {
  lx: Liquidx;
  partners: Partner[];
  onDeposit: () => void;
  onWithdraw: () => void;
}) {
  const available = lx.va?.available;
  const inFlight = lx.active && !TERMINAL.includes(lx.active.status) ? lx.active.dest_wallet : undefined;
  const [whole, frac] = usdc7(available).split('.');
  return (
    <div className="balance-card">
      <RouteMap partners={partners} activeAddress={inFlight} />
      <div className="bc-label">
        Available balance <span className="bc-chain">Stellar · USDC</span>
      </div>
      <div className="bc-amount">
        <span className="bc-cur">$</span>
        {available === undefined ? (
          <span className="bc-skel" />
        ) : (
          <>
            {whole}
            {frac !== undefined && <span className="bc-frac">.{frac}</span>}
          </>
        )}
      </div>
      <div className="bc-meta">
        {(lx.va?.reserved ?? 0n) > 0n && <span className="pill-warn">{usdc7(lx.va?.reserved)} USDC in transit</span>}
        {lx.va?.pending && <span className="pill-muted">{usdc7(lx.va.pending.amount)} USDC withdrawing</span>}
        <span>In your wallet: {lx.acct?.hasTrustline ? usdc7(lx.acct.usdc) : '0'} USDC</span>
      </div>
      <div className="bc-actions">
        <button className="bc-btn primary-solid" onClick={onDeposit}>
          ＋ Add funds
        </button>
        <button className="bc-btn" onClick={onWithdraw}>
          Withdraw
        </button>
      </div>
    </div>
  );
}

function seconds(i: IntentView): number {
  return (new Date(i.updated_at).getTime() - new Date(i.created_at).getTime()) / 1000;
}

function StatsCard({ history }: { history: IntentView[] }) {
  const settled = history.filter((i) => i.status === 'SETTLED');
  const volume = settled.reduce((s, i) => s + BigInt(i.amount), 0n);
  const avg = settled.length ? settled.reduce((s, i) => s + seconds(i), 0) / settled.length : undefined;
  const partners = new Set(settled.map((i) => i.dest_wallet)).size;
  return (
    <div className="stats-card">
      <Stat label="Delivered" value={`${usdc7(volume)}`} unit="USDC" />
      <Stat label="Top-ups" value={String(settled.length)} />
      <Stat label="Avg. completion" value={avg ? avg.toFixed(1) : '—'} unit="s" />
      <Stat label="Partners funded" value={String(partners)} />
    </div>
  );
}

function Stat({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="cstat">
      <span>{label}</span>
      <b>
        {value} {unit && <small>{unit}</small>}
      </b>
    </div>
  );
}

// ------------------------------------------------------------------ activity

const LABEL: Record<IntentView['status'], string> = {
  RECEIVED: 'Processing',
  RESERVED: 'Processing',
  ALLOCATED: 'Delivered',
  SETTLED: 'Completed',
  RELEASED: 'Refunded',
  FAILED: 'Failed',
};

function ActivityTable({ history, byAddress }: { history: IntentView[]; byAddress: Map<string, Partner> }) {
  if (history.length === 0) {
    return <div className="cempty">No top-ups yet. Pick a partner above to send the first one.</div>;
  }
  return (
    <div className="ctable-wrap">
      <table className="ctable">
        <thead>
          <tr>
            <th>Partner</th>
            <th>Amount</th>
            <th>Status</th>
            <th>Time</th>
            <th>Receipts</th>
          </tr>
        </thead>
        <tbody>
          {history.map((i) => {
            const p = byAddress.get(i.dest_wallet);
            return (
              <tr key={i.intent_hash}>
                <td>
                  <div className="row-partner">
                    <span className="p-avatar xs" style={{ background: p?.color ?? '#5c6377' }}>
                      {p ? initials(p.name) : '?'}
                    </span>
                    <div>
                      <div>{p?.name ?? short(i.dest_wallet, 4)}</div>
                      <div className="hint">Top up · Solana</div>
                    </div>
                  </div>
                </td>
                <td className="mono">
                  {formatUnits(BigInt(i.amount), 7)} <span className="hint">+{formatUnits(BigInt(i.fee), 7)} fee</span>
                </td>
                <td>
                  <span className={`cstatus st-${LABEL[i.status].toLowerCase()}`}>{LABEL[i.status]}</span>
                  {i.status === 'SETTLED' && <span className="hint"> in {seconds(i).toFixed(0)}s</span>}
                </td>
                <td className="hint">{new Date(i.created_at).toLocaleString()}</td>
                <td className="receipts">
                  {i.solana_sig && (
                    <a href={solanaExplorerTx(i.solana_sig)} target="_blank" rel="noreferrer">
                      Solana ↗
                    </a>
                  )}
                  {i.settle_tx && (
                    <a href={stellarExpertTx(i.settle_tx)} target="_blank" rel="noreferrer">
                      Stellar ↗
                    </a>
                  )}
                  {i.release_tx && (
                    <a href={stellarExpertTx(i.release_tx)} target="_blank" rel="noreferrer">
                      Refund ↗
                    </a>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------------ modals

function ModalShell(props: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);
  return (
    <div className="overlay" onClick={props.onClose}>
      <div className="modal" role="dialog" aria-label={props.title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>{props.title}</h3>
          <button className="icon-btn" onClick={props.onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {props.children}
      </div>
    </div>
  );
}

/** Only failures before funds were locked can promise that nothing was charged. */
function failureText(error: string | null | undefined): string {
  if (error?.includes('InsufficientAvailable')) return 'Your available balance was too low. Your balance was not charged.';
  if (error === 'expired before reserve') return 'This top-up expired before it started. Your balance was not charged.';
  if (error?.startsWith('reserve rejected')) return 'The vault rejected this top-up. Your balance was not charged.';
  return 'This top-up could not be completed. Check Activity for its status.';
}

function TopUpModal({ lx, partner, onClose }: { lx: Liquidx; partner: Partner; onClose: () => void }) {
  const [amount, setAmount] = useState('1');
  const [hash, setHash] = useState<string>();
  const startedAt = useRef<number>(0);
  const [deliveredIn, setDeliveredIn] = useState<number>();
  const [completedIn, setCompletedIn] = useState<number>();
  const [now, setNow] = useState(Date.now());

  const intent = hash && lx.active?.intent_hash === hash ? lx.active : undefined;
  const available = lx.va?.available ?? 0n;
  const inventory = lx.balances.inventory; // 6 decimals, on Solana
  const a = parseUsdc(amount);
  const total = a !== undefined ? a + FEE : undefined;
  const problem =
    a === undefined || a === 0n
      ? 'Enter an amount with at most 6 decimals.'
      : total! > available
        ? `Not enough balance. Available ${usdc7(available)} USDC.`
        : inventory !== undefined && a / 10n > inventory
          ? `Liquidx can deliver at most ${usdc6(inventory)} USDC on Solana right now.`
          : undefined;

  useEffect(() => {
    if (!hash || completedIn !== undefined) return;
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, [hash, completedIn]);

  useEffect(() => {
    if (!intent) return;
    const elapsed = (Date.now() - startedAt.current) / 1000;
    if (intent.solana_sig && deliveredIn === undefined) setDeliveredIn(elapsed);
    if (['SETTLED', 'RELEASED', 'FAILED'].includes(intent.status) && completedIn === undefined) setCompletedIn(elapsed);
  }, [intent, deliveredIn, completedIn]);

  async function confirm() {
    startedAt.current = Date.now();
    const view = await lx.actions.send({ amount: a!, fee: FEE, lifetimeSec: LIFETIME_SEC, recipient: partner.address });
    if (view) setHash(view.intent_hash);
  }

  const elapsed = hash ? (now - startedAt.current) / 1000 : 0;
  const status = intent?.status;
  const failed = status === 'FAILED' || status === 'RELEASED';
  const done = status === 'SETTLED';

  // ---- step 1: amount
  if (!hash) {
    return (
      <ModalShell title="Top up partner" onClose={onClose}>
        <div className="to-partner">
          <span className="p-avatar" style={{ background: partner.color }}>
            {initials(partner.name)}
          </span>
          <div>
            <div className="p-name">{partner.name}</div>
            <div className="p-kind">
              Solana · <span className="mono">{short(partner.address, 4)}</span>
            </div>
          </div>
        </div>

        <div className="big-amount">
          <span>$</span>
          <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoFocus />
          <small>USDC</small>
        </div>
        <div className="chips center">
          {['0.5', '1', '2', '5'].map((v) => (
            <button key={v} className={`chip ${amount === v ? 'on' : ''}`} onClick={() => setAmount(v)}>
              ${v}
            </button>
          ))}
        </div>

        <div className="summary">
          <div>
            <span>{partner.name} receives</span>
            <b>{a !== undefined ? formatUnits(a, 7) : '—'} USDC</b>
          </div>
          <div>
            <span>Fee</span>
            <b>{formatUnits(FEE, 7)} USDC</b>
          </div>
          <div>
            <span>Total from your balance</span>
            <b>{total !== undefined ? formatUnits(total, 7) : '—'} USDC</b>
          </div>
          <div>
            <span>Estimated arrival</span>
            <b className="ok-text">~30 seconds</b>
          </div>
        </div>

        <button className="primary" disabled={!!problem || lx.busy === 'send'} onClick={confirm}>
          {lx.busy === 'send' ? 'Submitting…' : `Send ${a !== undefined ? formatUnits(a, 7) : ''} USDC`}
        </button>
        {problem && <p className="hint center">{problem}</p>}
        <p className="hint center">You approve this top-up with your wallet. Nothing moves until you do.</p>
      </ModalShell>
    );
  }

  // ---- step 2: live progress / receipt
  const steps = [
    { label: 'Approved by you', done: true },
    { label: 'Funds locked from your balance', done: !!intent?.reserve_tx, href: intent?.reserve_tx && stellarExpertTx(intent.reserve_tx), chain: 'Stellar' },
    {
      label: `Delivered to ${partner.name}`,
      done: !!intent?.solana_sig,
      href: intent?.solana_sig && solanaExplorerTx(intent.solana_sig),
      chain: 'Solana',
    },
    { label: 'Settled', done: !!intent?.settle_tx, href: intent?.settle_tx && stellarExpertTx(intent.settle_tx), chain: 'Stellar' },
  ];
  const current = steps.findIndex((s) => !s.done);
  let beamProgress = 8;
  if (intent?.reserve_tx) beamProgress = 40;
  if (intent?.solana_sig) beamProgress = 100;

  return (
    <ModalShell title={done ? 'Top-up complete' : failed ? 'Top-up not delivered' : 'Sending…'} onClose={onClose}>
      <TransferBeam partner={partner} progress={beamProgress} running={!done && !failed} failed={failed} />
      <div className={`result ${done ? 'ok' : failed ? 'bad' : ''}`}>
        <div className="result-amount">
          {a !== undefined ? formatUnits(a, 7) : ''} <small>USDC</small>
        </div>
        <div className="result-sub">
          {done
            ? `Delivered to ${partner.name} in ${(deliveredIn ?? completedIn ?? 0).toFixed(1)}s`
            : failed
              ? status === 'RELEASED'
                ? 'The top-up expired and your funds were returned to your balance.'
                : failureText(intent?.error)
              : `${elapsed.toFixed(1)}s`}
        </div>
      </div>

      <ol className="progress">
        {steps.map((s, i) => (
          <li key={s.label} className={s.done ? 'done' : i === current && !failed ? 'now' : ''}>
            <span className="tick">{s.done ? '✓' : ''}</span>
            <span className="grow">
              {s.label}
              {s.chain && <small>{s.chain}</small>}
            </span>
            {s.done && s.href && (
              <a href={s.href} target="_blank" rel="noreferrer">
                View ↗
              </a>
            )}
          </li>
        ))}
      </ol>

      {done || failed ? (
        <button className="primary" onClick={onClose}>
          Done
        </button>
      ) : (
        <p className="hint center">You can close this window. The top-up continues and shows up in Activity.</p>
      )}
    </ModalShell>
  );
}

function AddPartnerModal({ lx, onAdd, onClose }: { lx: Liquidx; onAdd: (name: string, address: string) => void; onClose: () => void }) {
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const valid = (() => {
    try {
      destWalletFromBase58(address);
      return true;
    } catch {
      return false;
    }
  })();
  return (
    <ModalShell title="Add payout partner" onClose={onClose}>
      <label className="label">Partner name</label>
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Acme Payouts" autoFocus />
      <label className="label">Solana wallet</label>
      <input
        className={`mono ${address && !valid ? 'invalid' : ''}`}
        value={address}
        onChange={(e) => setAddress(e.target.value.trim())}
        placeholder="Solana address (base58)"
        spellCheck={false}
      />
      <div className="chips">
        <button
          className="chip"
          onClick={() => void lx.actions.useSolanaWallet().then((addr) => addr && setAddress(addr))}
        >
          Use my Solana wallet
        </button>
      </div>
      <button className="primary" disabled={!name.trim() || !valid} onClick={() => onAdd(name.trim(), address)}>
        Add partner
      </button>
    </ModalShell>
  );
}

import type { Keypair } from '@stellar/stellar-sdk';
import { useState } from 'react';

import { solanaExplorerTx, stellarExpertTx } from '@sdk/explorer';
import { formatUnits } from '@sdk/decimals';

import { TERMINAL, type IntentView } from '../api';
import { short } from '../format';

export function ClientPanel(props: {
  keypair?: Keypair;
  secret: string;
  onSecret: (s: string) => void;
  onLoadDev: () => void;
  onDeposit: (amount: string) => void;
  busy: boolean;
}) {
  const [amount, setAmount] = useState('2');
  const [paste, setPaste] = useState(false);
  return (
    <div className="panel">
      <div className="panel-head">
        <span className="step-badge">1</span>
        <div>
          <h3>Client account</h3>
          <p>Signs with a Stellar key and keeps one USDC balance in the vault.</p>
        </div>
      </div>

      {props.keypair ? (
        <div className="account">
          <div className="avatar">{props.keypair.publicKey().slice(1, 3)}</div>
          <div className="grow">
            <div className="mono">{short(props.keypair.publicKey(), 8)}</div>
            <div className="hint">Testnet key held in this tab only</div>
          </div>
          <button className="ghost sm" onClick={() => props.onSecret('')}>
            Switch
          </button>
        </div>
      ) : (
        <div className="connect">
          <button className="secondary wide" onClick={props.onLoadDev}>
            Use demo client (Stellar CLI)
          </button>
          {paste ? (
            <input
              type="password"
              autoFocus
              value={props.secret}
              onChange={(e) => props.onSecret(e.target.value.trim())}
              placeholder="Testnet secret key, S…"
            />
          ) : (
            <button className="linkish" onClick={() => setPaste(true)}>
              or paste a testnet secret
            </button>
          )}
        </div>
      )}

      <label className="label">Top up the vault</label>
      <div className="amount-input">
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
        <span>USDC</span>
        <button className="secondary" disabled={!props.keypair || props.busy} onClick={() => props.onDeposit(amount)}>
          {props.busy ? 'Depositing…' : 'Deposit'}
        </button>
      </div>
    </div>
  );
}

export function SendPanel(props: {
  provider: string;
  onProvider: (p: string) => void;
  disabled: boolean;
  disabledReason?: string;
  busy: boolean;
  onSend: (amount: string, fee: string, lifetime: number) => void;
}) {
  const [amount, setAmount] = useState('1');
  const [fee, setFee] = useState('0.01');
  const [life, setLife] = useState(300);
  const [advanced, setAdvanced] = useState(false);
  return (
    <div className="panel">
      <div className="panel-head">
        <span className="step-badge">2</span>
        <div>
          <h3>Fund a provider on Solana</h3>
          <p>Signs an intent in your browser. The orchestrator locks, pays and settles it.</p>
        </div>
      </div>

      <label className="label">Amount</label>
      <div className="amount-input big">
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
        <span>USDC</span>
      </div>
      <div className="chips">
        {['0.5', '1', '2'].map((v) => (
          <button key={v} className={`chip ${amount === v ? 'on' : ''}`} onClick={() => setAmount(v)}>
            {v} USDC
          </button>
        ))}
      </div>

      <div className="summary">
        <div>
          <span>Provider receives on Solana</span>
          <b>{amount || '0'} USDC</b>
        </div>
        <div>
          <span>Liquidx fee</span>
          <b>{fee || '0'} USDC</b>
        </div>
        <div>
          <span>Locked on Stellar</span>
          <b>{sum(amount, fee)} USDC</b>
        </div>
      </div>

      <button className="linkish" onClick={() => setAdvanced((a) => !a)}>
        {advanced ? 'Hide' : 'Show'} details
      </button>
      {advanced && (
        <div className="advanced">
          <label className="label">Provider wallet (Solana)</label>
          <input className="mono" value={props.provider} onChange={(e) => props.onProvider(e.target.value.trim())} spellCheck={false} />
          <div className="two">
            <div>
              <label className="label">Fee (USDC)</label>
              <input value={fee} onChange={(e) => setFee(e.target.value)} inputMode="decimal" />
            </div>
            <div>
              <label className="label">Expires in (seconds)</label>
              <input type="number" min={140} max={600} value={life} onChange={(e) => setLife(Number(e.target.value))} />
            </div>
          </div>
        </div>
      )}

      <button className="primary" disabled={props.disabled || props.busy} onClick={() => props.onSend(amount, fee, life)}>
        {props.busy ? 'Signing…' : 'Sign & send intent'}
      </button>
      {props.disabled && props.disabledReason && <p className="hint center">{props.disabledReason}</p>}
    </div>
  );
}

function sum(a: string, b: string): string {
  const n = Number(a || 0) + Number(b || 0);
  return Number.isFinite(n) ? String(Math.round(n * 1e7) / 1e7) : '—';
}

export function IntentTracker({ intent }: { intent: IntentView }) {
  const running = !TERMINAL.includes(intent.status);
  const steps = [
    { label: 'Locked on Stellar', chain: 'Stellar', tx: intent.reserve_tx, href: intent.reserve_tx && stellarExpertTx(intent.reserve_tx) },
    { label: 'Paid on Solana', chain: 'Solana', tx: intent.solana_sig, href: intent.solana_sig && solanaExplorerTx(intent.solana_sig) },
    { label: 'Settled to treasury', chain: 'Stellar', tx: intent.settle_tx, href: intent.settle_tx && stellarExpertTx(intent.settle_tx) },
  ];
  if (intent.release_tx) {
    steps.push({ label: 'Released to client', chain: 'Stellar', tx: intent.release_tx, href: stellarExpertTx(intent.release_tx) });
  }
  const firstPending = steps.findIndex((s) => !s.tx);

  return (
    <div className="tracker">
      <div className="tracker-head">
        <div>
          <div className="hint">Intent</div>
          <div className="mono">{short(intent.intent_hash, 10)}</div>
        </div>
        <div className="tracker-amt">
          {formatUnits(BigInt(intent.amount), 7)} <span>USDC</span>
        </div>
        <StatusPill status={intent.status} />
      </div>
      <ol className="tracker-steps">
        {steps.map((s, i) => {
          const state = s.tx ? 'done' : running && i === firstPending ? 'now' : '';
          return (
            <li key={s.label} className={state}>
              <span className="tick">{s.tx ? '✓' : i + 1}</span>
              <div className="grow">
                <div>{s.label}</div>
                <div className="hint">{s.chain}</div>
              </div>
              {s.href && s.tx ? (
                <a href={s.href} target="_blank" rel="noreferrer" className="mono txlink">
                  {short(s.tx, 6)} ↗
                </a>
              ) : state === 'now' ? (
                <span className="spinner" />
              ) : null}
            </li>
          );
        })}
      </ol>
      {intent.error && <p className={intent.status === 'FAILED' ? 'error' : 'hint'}>{intent.error}</p>}
    </div>
  );
}

export function StatusPill({ status }: { status: IntentView['status'] }) {
  return <span className={`status s-${status}`}>{status.toLowerCase()}</span>;
}

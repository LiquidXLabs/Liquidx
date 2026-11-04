import { solanaExplorerTx, stellarExpertTx } from '@sdk/explorer';
import { formatUnits } from '@sdk/decimals';

import { TERMINAL, type IntentView } from '../api';
import { short } from '../format';

export function IntentTracker({ intent, onClose }: { intent: IntentView; onClose?: () => void }) {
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
        {onClose && !running && (
          <button className="ghost sm close" onClick={onClose} aria-label="Close tracker">
            ✕
          </button>
        )}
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

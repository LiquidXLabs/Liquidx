import { useEffect, useRef, useState } from 'react';

import type { IntentView } from '../api';
import type { Balances } from '../chain';
import { usdc6, usdc7 } from '../format';

/** Which edge of the map is "live" right now. */
export type Phase = 'idle' | 'deposit' | 'lock' | 'pay' | 'settle' | 'done' | 'released' | 'failed';

export function phaseOf(intent: IntentView | undefined, depositing: boolean): Phase {
  if (depositing) return 'deposit';
  if (!intent) return 'idle';
  switch (intent.status) {
    case 'RECEIVED':
      return 'lock';
    case 'RESERVED':
      return 'pay';
    case 'ALLOCATED':
      return 'settle';
    case 'SETTLED':
      return 'done';
    case 'RELEASED':
      return 'released';
    default:
      return 'failed';
  }
}

const CAPTION: Record<Phase, string> = {
  idle: 'Waiting for a payout. Deposit once, then pay out on Solana as often as you like.',
  deposit: 'Client moves USDC from its wallet into the vault on Stellar.',
  lock: 'Orchestrator asks the vault to lock amount + fee. Nothing is paid before this lands.',
  pay: 'Lock confirmed. Liquidx inventory pays the recipient on Solana.',
  settle: 'Recipient paid. The locked funds move to the Liquidx treasury on Stellar.',
  done: 'Settled. The recipient was funded on Solana while the client’s money never left Stellar.',
  released: 'The intent expired before payout, so the lock was released back to the client.',
  failed: 'The intent was rejected. No funds moved.',
};

/**
 * Two-chain flow diagram. Node positions are percentages of a fixed-aspect stage; the SVG uses the
 * same 1000×520 coordinate space so edges line up with nodes at any width.
 */
export function FlowMap({ balances, phase }: { balances: Balances; phase: Phase }) {
  const live = (edge: Phase) => phase === edge;
  const done = phase === 'done';
  const reservedPct = pct(balances.vaultReserved, (balances.vaultAvailable ?? 0n) + (balances.vaultReserved ?? 0n));

  return (
    <div className={`map phase-${phase}`}>
      <div className="map-stage">
        <div className="zone zone-stellar">
          <span>Stellar Testnet</span>
        </div>
        <div className="zone zone-solana">
          <span>Solana Devnet</span>
        </div>

        <svg className="edges" viewBox="0 0 1000 520" aria-hidden="true">
          <defs>
            <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M0,0 L10,5 L0,10 z" className="arrowhead" />
            </marker>
          </defs>
          <Edge id="e-ctrl-st" d="M455,122 C420,128 385,135 380,154" kind="ctrl" active={live('lock') || live('settle')} />
          <Edge id="e-ctrl-so" d="M545,122 C610,130 660,165 662,206" kind="ctrl" active={live('pay')} />
          <Edge id="e-deposit" d="M195,262 L265,262" active={live('deposit')} lit={done} />
          <Edge id="e-settle" d="M380,350 L380,405" active={live('settle')} lit={done} />
          <Edge id="e-pay" d="M755,262 L825,262" active={live('pay')} lit={done} kind="sol" />
        </svg>

        <Node className="n-orch" chain="off" title="Orchestrator" sub="Lock → pay → settle" active={['lock', 'pay', 'settle'].includes(phase)}>
          <div className="orch-steps">
            {(['lock', 'pay', 'settle'] as const).map((s) => (
              <span key={s} className={phase === s ? 'on' : order(phase) > order(s) ? 'ok' : ''}>
                {s}
              </span>
            ))}
          </div>
        </Node>

        <Node className="n-client" chain="stellar" title="Client wallet" active={live('deposit')}>
          <Amount value={usdc7(balances.clientWallet)} />
        </Node>

        <Node className="n-vault" chain="stellar" title="Liquidx vault" active={live('lock') || live('settle') || live('deposit')}>
          <div className="vault-rows">
            <div>
              <span className="k">available</span>
              <Amount value={usdc7(balances.vaultAvailable)} small />
            </div>
            <div className={(balances.vaultReserved ?? 0n) > 0n ? 'reserved-on' : ''}>
              <span className="k">reserved</span>
              <Amount value={usdc7(balances.vaultReserved)} small />
            </div>
          </div>
          <div className="bar">
            <div style={{ width: `${reservedPct}%` }} />
          </div>
        </Node>

        <Node className="n-treasury" chain="stellar" title="Treasury" active={live('settle')} lit={done}>
          <Amount value={usdc7(balances.treasury)} />
        </Node>

        <Node className="n-inventory" chain="solana" title="Liquidx inventory" active={live('pay')}>
          <Amount value={usdc6(balances.inventory)} />
        </Node>

        <Node className="n-provider" chain="solana" title="Recipient wallet" active={live('pay')} lit={done}>
          <Amount value={usdc6(balances.provider)} />
        </Node>
      </div>
      <p className="map-caption">
        <span className="caption-dot" />
        {CAPTION[phase]}
      </p>
    </div>
  );
}

function order(p: Phase): number {
  return { idle: 0, deposit: 0, lock: 1, pay: 2, settle: 3, done: 4, released: 0, failed: 0 }[p];
}

function pct(part?: bigint, whole?: bigint): number {
  if (!part || !whole || whole === 0n) return 0;
  return Number((part * 1000n) / whole) / 10;
}

function Edge({
  id,
  d,
  active,
  lit,
  kind = 'st',
}: {
  id: string;
  d: string;
  active: boolean;
  lit?: boolean;
  kind?: 'st' | 'sol' | 'ctrl';
}) {
  return (
    <g className={`edge edge-${kind} ${active ? 'active' : ''} ${lit ? 'lit' : ''}`}>
      <path id={id} d={d} markerEnd={kind === 'ctrl' ? undefined : 'url(#arrow)'} />
      {active &&
        [0, 0.33, 0.66].map((delay) => (
          <circle key={delay} r={kind === 'ctrl' ? 4 : 6} className="particle">
            <animateMotion dur="1.4s" begin={`${delay * 1.4}s`} repeatCount="indefinite" rotate="auto">
              <mpath href={`#${id}`} />
            </animateMotion>
          </circle>
        ))}
    </g>
  );
}

function Node({
  className,
  chain,
  title,
  sub,
  active,
  lit,
  children,
}: {
  className: string;
  chain: 'stellar' | 'solana' | 'off';
  title: string;
  sub?: string;
  active?: boolean;
  lit?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className={`node ${className} chain-${chain} ${active ? 'active' : ''} ${lit ? 'lit' : ''}`}>
      <div className="node-title">
        <span className="chain-dot" />
        {title}
      </div>
      {sub && <div className="node-sub">{sub}</div>}
      {children}
    </div>
  );
}

/** Balance figure that briefly pulses when its value changes. */
function Amount({ value, small }: { value: string; small?: boolean }) {
  const prev = useRef(value);
  const [bump, setBump] = useState(false);
  useEffect(() => {
    if (prev.current !== value && prev.current !== '—') {
      setBump(true);
      const t = setTimeout(() => setBump(false), 1200);
      prev.current = value;
      return () => clearTimeout(t);
    }
    prev.current = value;
  }, [value]);
  return (
    <div className={`amount ${small ? 'small' : ''} ${bump ? 'bump' : ''}`}>
      {value}
      <span>USDC</span>
    </div>
  );
}

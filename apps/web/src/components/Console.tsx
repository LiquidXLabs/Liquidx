import { useEffect, useState } from 'react';

import { formatUnits, parseUnits } from '@sdk/decimals';
import { destWalletFromBase58 } from '@sdk/solana';

import type { VaultAccount } from '../chain';
import { solana, stellar } from '../config';
import { short, usdc6, usdc7 } from '../format';
import type { AccountInfo, Session } from '../wallet';
import { CIRCLE_FAUCET, type Busy, type Setup } from './Account';

export type Tab = 'send' | 'deposit' | 'withdraw';

export interface SendParams {
  amount: bigint;
  fee: bigint;
  lifetimeSec: number;
  recipient: string;
}

/** Parses a USDC amount in 7-decimal units that Solana can represent (multiple of 10). */
export function parseUsdc(v: string): bigint | undefined {
  try {
    const n = parseUnits(v || '0', 7);
    return n % 10n === 0n ? n : undefined;
  } catch {
    return undefined;
  }
}

const fmt = (v: bigint) => formatUnits(v, 7);

export function Console(props: {
  tab: Tab;
  onTab: (t: Tab) => void;
  session?: Session;
  acct?: AccountInfo;
  va?: VaultAccount;
  setup: Setup;
  busy?: Busy;
  online?: boolean;
  recipient: string;
  onRecipient: (r: string) => void;
  recipientBalance?: bigint;
  onUseSolanaWallet: () => void;
  onDeposit: (amount: bigint) => void;
  onSend: (p: SendParams) => void;
  onRequestWithdraw: (amount: bigint) => void;
  onWithdraw: () => void;
}) {
  const tabs: { id: Tab; label: string }[] = [
    { id: 'send', label: 'Pay cross-chain' },
    { id: 'deposit', label: 'Deposit' },
    { id: 'withdraw', label: 'Withdraw' },
  ];
  return (
    <div className="panel console">
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={props.tab === t.id}
            className={`tab ${props.tab === t.id ? 'on' : ''}`}
            onClick={() => props.onTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className={`console-body ${props.session ? '' : 'disabled'}`}>
        {props.tab === 'send' && <SendTab {...props} />}
        {props.tab === 'deposit' && <DepositTab {...props} />}
        {props.tab === 'withdraw' && <WithdrawTab {...props} />}
        {!props.session && <div className="console-lock">Connect a wallet to start</div>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ send

const CHAINS = [
  { id: 'solana', name: 'Solana', net: 'Devnet', enabled: true },
  { id: 'base', name: 'Base', net: 'Sepolia', enabled: false },
  { id: 'arbitrum', name: 'Arbitrum', net: 'Sepolia', enabled: false },
];

function SendTab(props: ConsoleProps) {
  const [amount, setAmount] = useState('1');
  const [fee, setFee] = useState('0.01');
  const [life, setLife] = useState(300);
  const [advanced, setAdvanced] = useState(false);

  const available = props.va?.available ?? 0n;
  const a = parseUsdc(amount);
  const f = (() => {
    try {
      return parseUnits(fee || '0', 7);
    } catch {
      return undefined;
    }
  })();
  const total = a !== undefined && f !== undefined ? a + f : undefined;
  const recipientOk = (() => {
    try {
      destWalletFromBase58(props.recipient);
      return true;
    } catch {
      return false;
    }
  })();

  const problem = !props.session
    ? 'Connect a wallet first.'
    : props.online === false
      ? 'The orchestrator is offline.'
      : props.setup.keyMismatch
        ? 'This account is registered with a different intent key.'
        : !props.setup.registered
          ? 'Make your first deposit to register your intent key.'
          : !recipientOk
            ? 'Enter a valid Solana address.'
            : a === undefined || a === 0n
              ? 'Enter an amount with at most 6 decimals.'
              : f === undefined
                ? 'Invalid fee.'
                : total! > available
                  ? `Not enough in the vault (available ${fmt(available)} USDC).`
                  : undefined;

  const locked = props.session?.kind === 'freighter' && !props.session.intentKey;
  const max = available > (f ?? 0n) ? ((available - (f ?? 0n)) / 10n) * 10n : 0n;

  return (
    <div>
      <label className="label">Destination chain</label>
      <div className="chain-picker">
        {CHAINS.map((c) => (
          <button key={c.id} className={`chain-opt ${c.enabled ? 'on' : ''}`} disabled={!c.enabled}>
            <span className={`chain-logo cl-${c.id}`} />
            <span className="grow">
              {c.name}
              <small>{c.enabled ? c.net : 'SOW 2'}</small>
            </span>
          </button>
        ))}
      </div>

      <label className="label">Recipient wallet on Solana</label>
      <input
        className={`mono ${props.recipient && !recipientOk ? 'invalid' : ''}`}
        value={props.recipient}
        onChange={(e) => props.onRecipient(e.target.value.trim())}
        placeholder="Solana address (base58)"
        spellCheck={false}
      />
      <div className="chips">
        <button className="chip" onClick={props.onUseSolanaWallet}>
          Use my Solana wallet
        </button>
        <button
          className={`chip ${props.recipient === solana.providerWallet ? 'on' : ''}`}
          onClick={() => props.onRecipient(solana.providerWallet)}
        >
          Demo provider
        </button>
        {recipientOk && (
          <span className="hint chip-note">
            holds {usdc6(props.recipientBalance)} USDC on Solana
          </span>
        )}
      </div>

      <label className="label">Amount</label>
      <div className="amount-input big">
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
        <span>USDC</span>
        <button className="ghost sm" disabled={max === 0n} onClick={() => setAmount(fmt(max))}>
          Max
        </button>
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
          <span>Recipient receives on Solana</span>
          <b>{a !== undefined ? fmt(a) : '—'} USDC</b>
        </div>
        <div>
          <span>Liquidx fee</span>
          <b>{f !== undefined ? fmt(f) : '—'} USDC</b>
        </div>
        <div>
          <span>Debited from your Stellar vault</span>
          <b>{total !== undefined ? fmt(total) : '—'} USDC</b>
        </div>
        <div>
          <span>Arrives in</span>
          <b>~30 seconds</b>
        </div>
      </div>

      <button className="linkish" onClick={() => setAdvanced((v) => !v)}>
        {advanced ? 'Hide' : 'Show'} details
      </button>
      {advanced && (
        <div className="advanced">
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
          <p className="hint">
            Your signature covers amount, fee, expiry, destination and this vault ({short(stellar.vaultContractId, 4)}).
            Unpaid intents can be released back to you after expiry.
          </p>
        </div>
      )}

      <button
        className="primary"
        disabled={!!problem || props.busy === 'send'}
        onClick={() => props.onSend({ amount: a!, fee: f!, lifetimeSec: life, recipient: props.recipient })}
      >
        {props.busy === 'send' ? 'Signing…' : locked ? 'Unlock key, sign & send' : 'Sign & send payout'}
      </button>
      {problem && props.session && <p className="hint center">{problem}</p>}
    </div>
  );
}

// ------------------------------------------------------------------ deposit

export function DepositTab(props: ConsoleProps) {
  const [amount, setAmount] = useState('2');
  const wallet = props.acct?.usdc ?? 0n;
  let a: bigint | undefined;
  try {
    a = parseUnits(amount || '0', 7);
  } catch {
    a = undefined;
  }
  const firstDeposit = !props.setup.registered;
  const problem = !props.session
    ? 'Connect a wallet first.'
    : !props.setup.funded
      ? 'Fund the account with test XLM first.'
      : !props.setup.trustline
        ? 'Add the USDC trustline first.'
        : wallet === 0n
          ? 'Your wallet has no USDC yet. Use the Circle faucet.'
          : a === undefined || a === 0n
            ? 'Enter an amount.'
            : a > wallet
              ? `Your wallet holds only ${fmt(wallet)} USDC.`
              : props.setup.keyMismatch
                ? 'This account is registered with a different intent key.'
                : undefined;

  return (
    <div>
      <p className="tab-intro">
        Move USDC from your wallet into the Liquidx vault once. From there you can pay out on other chains without
        bridging.
      </p>
      <div className="summary">
        <div>
          <span>Wallet balance</span>
          <b>{props.acct?.hasTrustline ? usdc7(wallet) : '—'} USDC</b>
        </div>
        <div>
          <span>Vault available</span>
          <b>{usdc7(props.va?.available)} USDC</b>
        </div>
      </div>

      <label className="label">Amount to deposit</label>
      <div className="amount-input big">
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
        <span>USDC</span>
        <button className="ghost sm" disabled={wallet === 0n} onClick={() => setAmount(fmt(wallet))}>
          Max
        </button>
      </div>

      {firstDeposit && props.session && (
        <p className="note">
          Your first deposit also registers your intent key with the vault
          {props.session.kind === 'freighter' && !props.session.intentKey
            ? ', so Freighter will ask you to sign a message first.'
            : '.'}
        </p>
      )}

      <button className="primary" disabled={!!problem || props.busy === 'deposit'} onClick={() => props.onDeposit(a!)}>
        {props.busy === 'deposit' ? 'Depositing…' : 'Deposit to vault'}
      </button>
      {problem && props.session && <p className="hint center">{problem}</p>}
      <p className="hint center">
        Need test USDC?{' '}
        <a href={CIRCLE_FAUCET} target="_blank" rel="noreferrer">
          Circle faucet ↗
        </a>{' '}
        (choose Stellar Testnet)
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ withdraw

function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function WithdrawTab(props: ConsoleProps) {
  const [amount, setAmount] = useState('');
  const now = useNow();
  const available = props.va?.available ?? 0n;
  const pending = props.va?.pending;
  const delay = stellar.withdrawDelay;

  if (pending) {
    const unlockAt = Number(pending.unlockAt);
    const left = Math.max(0, unlockAt - now);
    const progress = Math.min(100, ((delay - left) / delay) * 100);
    return (
      <div>
        <p className="tab-intro">
          Withdrawals wait {delay / 60} minutes. That is longer than any intent can live, so funds can't be pulled out
          from under a payout that is already in flight.
        </p>
        <div className="pending">
          <div className="pending-head">
            <span>Pending withdrawal</span>
            <b>{fmt(pending.amount)} USDC</b>
          </div>
          <div className="bar wide-bar">
            <div style={{ width: `${progress}%` }} />
          </div>
          <div className="pending-foot">
            {left > 0 ? (
              <>
                Unlocks in <b className="mono">{mmss(left)}</b> · {new Date(unlockAt * 1000).toLocaleTimeString()}
              </>
            ) : (
              <span className="ok-text">Unlocked, ready to withdraw</span>
            )}
          </div>
        </div>
        <button className="primary" disabled={left > 0 || props.busy === 'withdraw'} onClick={props.onWithdraw}>
          {props.busy === 'withdraw' ? 'Withdrawing…' : left > 0 ? 'Locked' : 'Withdraw to wallet'}
        </button>
      </div>
    );
  }

  let a: bigint | undefined;
  try {
    a = parseUnits(amount || '0', 7);
  } catch {
    a = undefined;
  }
  const problem = !props.session
    ? 'Connect a wallet first.'
    : available === 0n
      ? 'Nothing available in the vault.'
      : a === undefined || a === 0n
        ? 'Enter an amount.'
        : a > available
          ? `Only ${fmt(available)} USDC is available.`
          : undefined;

  return (
    <div>
      <p className="tab-intro">
        Withdrawing takes two steps. First request it, which moves the amount out of your available balance. After a{' '}
        {delay / 60}-minute delay you can send it to your wallet.
      </p>
      <div className="summary">
        <div>
          <span>Vault available</span>
          <b>{fmt(available)} USDC</b>
        </div>
        <div>
          <span>Reserved by in-flight intents</span>
          <b>{usdc7(props.va?.reserved)} USDC</b>
        </div>
      </div>
      <label className="label">Amount to withdraw</label>
      <div className="amount-input big">
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0" />
        <span>USDC</span>
        <button className="ghost sm" disabled={available === 0n} onClick={() => setAmount(fmt(available))}>
          Max
        </button>
      </div>
      <button
        className="primary"
        disabled={!!problem || props.busy === 'request'}
        onClick={() => props.onRequestWithdraw(a!)}
      >
        {props.busy === 'request' ? 'Requesting…' : 'Request withdrawal'}
      </button>
      {problem && props.session && <p className="hint center">{problem}</p>}
    </div>
  );
}

function mmss(sec: number): string {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

export type ConsoleProps = Parameters<typeof Console>[0];

import { useState } from 'react';

import type { FaucetStatus } from '../api';
import type { VaultAccount } from '../chain';
import { short, usdc7 } from '../format';
import type { AccountInfo, Session } from '../wallet';

export type Busy = 'connect' | 'activate' | 'deposit' | 'send' | 'request' | 'withdraw';

export const CIRCLE_FAUCET = 'https://faucet.circle.com/';

/** Where the connected account stands in onboarding. */
export interface Setup {
  funded: boolean;
  trustline: boolean;
  hasUsdc: boolean;
  /** An intent key is registered on-chain. */
  registered: boolean;
  /** The registered key matches the one this session signs with (when known). */
  keyMismatch: boolean;
  deposited: boolean;
}

export function setupOf(acct?: AccountInfo, va?: VaultAccount, session?: Session): Setup {
  const registered = !!va?.signer;
  const keyMismatch =
    registered && !!session?.intentKey && !Buffer.from(session.intentKey.rawPublicKey()).equals(va!.signer!);
  return {
    funded: !!acct?.exists,
    trustline: !!acct?.hasTrustline,
    hasUsdc: (acct?.usdc ?? 0n) > 0n,
    registered,
    keyMismatch,
    deposited: (va?.available ?? 0n) + (va?.reserved ?? 0n) > 0n,
  };
}

// ------------------------------------------------------------------ connect

export function ConnectCard(props: {
  freighter: boolean | undefined;
  busy?: Busy;
  onFreighter: () => void;
  onDevIdentity: () => void;
  onSecret: (s: string) => void;
}) {
  const [dev, setDev] = useState(false);
  const [secret, setSecret] = useState('');
  return (
    <div className="panel">
      <div className="panel-head">
        <span className="step-badge">1</span>
        <div>
          <h3>Connect a Stellar wallet</h3>
          <p>Your one USDC balance lives in the Liquidx vault on Stellar Testnet.</p>
        </div>
      </div>

      {props.freighter === false ? (
        <a className="btn primary wallet-btn" href="https://www.freighter.app/" target="_blank" rel="noreferrer">
          Install Freighter ↗
        </a>
      ) : (
        <button className="primary" disabled={props.busy === 'connect'} onClick={props.onFreighter}>
          <FreighterMark />
          {props.busy === 'connect' ? 'Connecting…' : 'Connect Freighter'}
        </button>
      )}
      <p className="hint center">Set Freighter to Testnet. No real funds are involved.</p>

      <div className="divider">
        <button className="linkish" onClick={() => setDev((d) => !d)}>
          {dev ? 'Hide' : 'Developer options'}
        </button>
      </div>
      {dev && (
        <div className="dev-box">
          {import.meta.env.DEV && (
            <button className="secondary wide" onClick={props.onDevIdentity}>
              Use demo client (Stellar CLI identity)
            </button>
          )}
          <div className="row">
            <input
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder="or paste a testnet secret, S…"
            />
            <button className="secondary" disabled={!secret.trim()} onClick={() => props.onSecret(secret)}>
              Use
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function FreighterMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="11" fill="rgba(255,255,255,0.18)" />
      <path d="M7 15.5 12 6l5 9.5h-3.2L12 12l-1.8 3.5z" fill="#fff" />
    </svg>
  );
}

// ------------------------------------------------------------------ account

export function AccountCard(props: {
  session: Session;
  acct?: AccountInfo;
  va?: VaultAccount;
  setup: Setup;
  busy?: Busy;
  /** Current activation step, shown on the button while it runs. */
  activating?: string;
  faucet?: FaucetStatus;
  onDisconnect: () => void;
  onActivate: () => void;
  onGoDeposit: () => void;
}) {
  const { session, acct, va, setup, faucet } = props;
  const [copied, setCopied] = useState(false);
  const complete = setup.funded && setup.trustline && setup.deposited && !setup.keyMismatch;
  const keyReady = session.kind !== 'freighter' || !!session.intentKey;
  const hasFunds = setup.hasUsdc || setup.deposited;
  const activated = setup.funded && setup.trustline && keyReady && (hasFunds || !faucet?.enabled);

  function copy() {
    void navigator.clipboard?.writeText(session.address).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }

  return (
    <div className="panel">
      <div className="account top">
        <div className="avatar">{session.address.slice(1, 3)}</div>
        <div className="grow">
          <button className="addr" onClick={copy} title="Copy address">
            {short(session.address, 6)} <span className="hint">{copied ? 'copied' : 'copy'}</span>
          </button>
          <div className="hint">
            {session.kind === 'freighter' ? 'Freighter · Testnet' : 'Developer key · Testnet'}
            {session.kind === 'freighter' && (
              <>
                {' · '}
                <span className={session.intentKey ? 'ok-text' : ''}>
                  intent key {session.intentKey ? 'unlocked' : 'locked'}
                </span>
              </>
            )}
          </div>
        </div>
        <button className="ghost sm" onClick={props.onDisconnect}>
          Disconnect
        </button>
      </div>

      <div className="balances">
        <Bal label="Wallet USDC" value={acct?.hasTrustline ? usdc7(acct.usdc) : '—'} unit="USDC" />
        <Bal label="Wallet XLM" value={acct?.xlm ? trimXlm(acct.xlm) : '—'} unit="XLM" />
        <Bal label="Vault available" value={usdc7(va?.available)} unit="USDC" strong />
        <Bal label="Vault reserved" value={usdc7(va?.reserved)} unit="USDC" />
        {va?.pending && <Bal label="Pending withdrawal" value={usdc7(va.pending.amount)} unit="USDC" />}
      </div>

      {!complete && (
        <>
          <div className="label">Get started</div>
          <ol className="checklist">
            <Check done={setup.funded} title="Test XLM for network fees" />
            <Check done={setup.trustline} title="USDC enabled on your account" />
            {session.kind === 'freighter' && (
              <Check
                done={keyReady && !setup.keyMismatch}
                title={setup.keyMismatch ? 'Your key does not match this account' : 'Your key for signing top-ups'}
                bad={setup.keyMismatch}
              />
            )}
            {faucet?.enabled ? (
              <Check done={hasFunds} title={`${faucet.amount} test USDC from Liquidx`} />
            ) : (
              <Check done={hasFunds} title="Test USDC: pick Stellar Testnet, paste your address" locked={!setup.trustline}>
                <a className="btn secondary sm" href={CIRCLE_FAUCET} target="_blank" rel="noreferrer" onClick={copy}>
                  Faucet ↗
                </a>
              </Check>
            )}
            <Check done={setup.deposited} title="Deposit USDC into the vault" locked={!activated || !hasFunds}>
              <button className="secondary sm" onClick={props.onGoDeposit}>
                Deposit
              </button>
            </Check>
          </ol>
          {!activated && (
            <>
              <button className="primary" disabled={props.busy === 'activate'} onClick={props.onActivate}>
                {props.busy === 'activate' ? (props.activating ?? 'Working…') : 'Activate account'}
              </button>
              <p className="hint center">
                {session.kind === 'freighter'
                  ? 'One click. Freighter asks you to approve twice: once to enable USDC, once to create your key.'
                  : 'One click sets up everything above.'}
              </p>
            </>
          )}
          {setup.keyMismatch && (
            <p className="error">
              This account was registered with another intent key (for example by a CLI script). Connect it with its
              secret key under Developer options instead.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function trimXlm(v: string): string {
  return String(Math.floor(Number(v) * 100) / 100);
}

function Bal({ label, value, unit, strong }: { label: string; value: string; unit: string; strong?: boolean }) {
  return (
    <div className={`bal ${strong ? 'strong' : ''}`}>
      <span>{label}</span>
      <b>
        {value} <small>{unit}</small>
      </b>
    </div>
  );
}

function Check(props: { done: boolean; title: string; locked?: boolean; bad?: boolean; children?: React.ReactNode }) {
  return (
    <li className={props.done ? 'done' : props.bad ? 'bad' : props.locked ? 'locked' : ''}>
      <span className="tick">{props.done ? '✓' : props.bad ? '!' : ''}</span>
      <span className="grow">{props.title}</span>
      {!props.done && !props.locked && props.children}
    </li>
  );
}

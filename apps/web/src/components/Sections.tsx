import { solanaExplorerAddress, stellarExpertContract } from '@sdk/explorer';
import { formatUnits } from '@sdk/decimals';

import type { IntentView } from '../api';
import { solana, stellar } from '../config';
import { short } from '../format';
import { StatusPill } from './Panels';

export function Nav({ online, wallet }: { online?: boolean; wallet?: React.ReactNode }) {
  return (
    <nav className="nav">
      <a className="brand" href="#top">
        <Logo />
        Liquidx
      </a>
      <div className="nav-links">
        <a href="#app">App</a>
        <a href="#how">How it’s safe</a>
        <a href="#activity">Activity</a>
      </div>
      <div className={`net ${online ? 'ok' : online === false ? 'bad' : ''}`}>
        <span className="pulse" />
        {online === undefined ? 'connecting' : online ? 'orchestrator online' : 'orchestrator offline'}
      </div>
      {wallet}
    </nav>
  );
}

export function Logo() {
  return (
    <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="url(#lg)" />
      <defs>
        <linearGradient id="lg" x1="0" y1="0" x2="32" y2="32">
          <stop stopColor="#8b7bff" />
          <stop offset="1" stopColor="#14f1c0" />
        </linearGradient>
      </defs>
      <path d="M10 9v13h13" stroke="#0b0d12" strokeWidth="3.5" fill="none" strokeLinecap="round" />
      <circle cx="22" cy="10.5" r="3" fill="#0b0d12" />
    </svg>
  );
}

export function Hero() {
  return (
    <header className="hero" id="top">
      <div className="eyebrow">Cross-chain liquidity for payment platforms</div>
      <h1>
        One balance on <span className="g-stellar">Stellar</span>.
        <br />
        Instant liquidity on <span className="g-solana">Solana</span>.
      </h1>
      <p className="hero-sub">
        Payment platforms no longer pre-fund every provider on every chain. Liquidx advances USDC from its own
        inventory within seconds, then settles against the client’s single Stellar balance. No bridge sits on the
        critical path.
      </p>
      <div className="hero-cta">
        <a className="btn primary" href="#app">
          Launch app
        </a>
        <a className="btn ghost" href="#how">
          How it stays safe
        </a>
      </div>
      <div className="stats">
        <Stat value="< 1 min" label="lock → pay → settle" />
        <Stat value="1×" label="payout per intent, enforced on-chain" />
        <Stat value="0" label="client funds leaving Stellar" />
      </div>
    </header>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="stat">
      <div className="stat-v">{value}</div>
      <div className="stat-l">{label}</div>
    </div>
  );
}

const GUARANTEES = [
  {
    title: 'Lock before pay',
    body: 'Nothing is paid on Solana until the client’s funds are confirmed locked in the Stellar vault.',
    icon: 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z',
  },
  {
    title: 'Exactly-once payout',
    body: 'Each intent creates one account on Solana. A second payout for the same intent fails at the runtime.',
    icon: 'M5 12l4 4L19 6',
  },
  {
    title: 'Signed end to end',
    body: 'The client’s signature covers amount, fee, expiry, vault and destination. Change one byte and it is void.',
    icon: 'M4 17l6-6 4 4 6-8M4 21h16',
  },
  {
    title: 'Expiry protects the client',
    body: 'Unpaid intents can be released after expiry, by anyone after a grace period. Funds never get stuck.',
    icon: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
  },
];

export function Guarantees() {
  return (
    <section className="section" id="how">
      <div className="section-head">
        <h2>How it stays safe</h2>
        <p>Each guarantee is enforced by a contract or the database, not by trust in the operator’s code.</p>
      </div>
      <div className="cards4">
        {GUARANTEES.map((g) => (
          <div key={g.title} className="gcard">
            <svg viewBox="0 0 24 24" className="gicon" aria-hidden="true">
              <path d={g.icon} />
            </svg>
            <h3>{g.title}</h3>
            <p>{g.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

export function Activity(props: {
  items: IntentView[];
  mineOnly: boolean;
  canFilter: boolean;
  onMineOnly: (v: boolean) => void;
  onSelect: (i: IntentView) => void;
}) {
  const { items, onSelect } = props;
  const mine = props.canFilter && props.mineOnly;
  return (
    <section className="section" id="activity">
      <div className="section-head row-head">
        <div>
          <h2>{mine ? 'Your payouts' : 'Recent intents'}</h2>
          <p>
            {mine ? 'Intents signed by the connected account.' : 'Every intent the orchestrator has seen.'} Select one
            to follow it in the flow map.
          </p>
        </div>
        {props.canFilter && (
          <div className="seg">
            <button className={mine ? 'on' : ''} onClick={() => props.onMineOnly(true)}>
              Mine
            </button>
            <button className={!mine ? 'on' : ''} onClick={() => props.onMineOnly(false)}>
              All
            </button>
          </div>
        )}
      </div>
      <div className="panel flush">
        {items.length === 0 ? (
          <p className="hint pad">{mine ? 'No payouts from this account yet.' : 'No intents yet.'}</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Intent</th>
                  <th>Amount</th>
                  <th>Recipient</th>
                  <th>Status</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.intent_hash} onClick={() => onSelect(i)}>
                    <td className="mono">{short(i.intent_hash, 8)}</td>
                    <td>{formatUnits(BigInt(i.amount), 7)} USDC</td>
                    <td className="mono">{short(i.dest_wallet, 4)}</td>
                    <td>
                      <StatusPill status={i.status} />
                    </td>
                    <td className="hint">{new Date(i.created_at).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

export function Footer() {
  return (
    <footer className="footer">
      <div className="brand">
        <Logo /> Liquidx · SOW 1 demo
      </div>
      <div className="footer-links">
        <a href={stellarExpertContract(stellar.vaultContractId)} target="_blank" rel="noreferrer">
          Vault contract ↗
        </a>
        <a href={solanaExplorerAddress(solana.programId)} target="_blank" rel="noreferrer">
          Allocation program ↗
        </a>
        <a href={solanaExplorerAddress(solana.inventory)} target="_blank" rel="noreferrer">
          Inventory ↗
        </a>
      </div>
      <div className="hint">Stellar Testnet · Solana Devnet · test USDC only</div>
    </footer>
  );
}

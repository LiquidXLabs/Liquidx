import { useState } from 'react';

import { AccountCard, ConnectCard } from './components/Account';
import { Console, type Tab } from './components/Console';
import { FlowMap, phaseOf } from './components/FlowMap';
import { IntentTracker } from './components/Panels';
import { Activity, Footer, Guarantees, Hero, Nav } from './components/Sections';
import { Toasts } from './components/Toasts';
import { short } from './format';
import { useLiquidx } from './useLiquidx';

const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });

/** The under-the-hood view: both chains, the flow map and the raw intent lifecycle. */
export function App() {
  const lx = useLiquidx();
  const { session, actions, busy } = lx;
  const [tab, setTab] = useState<Tab>('send');
  const phase = phaseOf(lx.active, busy === 'deposit');

  return (
    <>
      <div className="bg-glow" aria-hidden="true" />
      <Nav
        online={lx.online}
        wallet={
          <>
            <a className="wallet-pill" href="/app">
              Client app →
            </a>
            {session ? (
              <button className="wallet-pill" onClick={() => scrollTo('app')}>
                <span className="pulse ok" />
                {short(session.address, 4)}
              </button>
            ) : (
              <button className="wallet-pill cta" onClick={actions.connectFreighter} disabled={busy === 'connect'}>
                Connect wallet
              </button>
            )}
          </>
        }
      />
      <main className="page">
        <Hero />

        {lx.online === false && (
          <div className="banner">
            The orchestrator is offline. Run <code>./scripts/start-orchestrator.sh</code>; this page reconnects on its
            own.
          </div>
        )}

        <section className="section" id="app">
          <div className="section-head">
            <h2>Under the hood</h2>
            <p>Real transactions on Stellar Testnet and Solana Devnet. Balances refresh every few seconds.</p>
          </div>
          <FlowMap balances={lx.balances} phase={phase} />

          <div className="app-grid">
            <Console
              tab={tab}
              onTab={setTab}
              session={session}
              acct={lx.acct}
              va={lx.va}
              setup={lx.setup}
              busy={busy}
              online={lx.online}
              recipient={lx.recipient}
              onRecipient={lx.setRecipient}
              recipientBalance={lx.balances.provider}
              onUseSolanaWallet={actions.useSolanaWallet}
              onDeposit={(a) => void actions.deposit(a).then((ok) => ok && setTab('send'))}
              onSend={(p) => void actions.send(p).then((ok) => ok && scrollTo('app'))}
              onRequestWithdraw={actions.requestWithdraw}
              onWithdraw={actions.withdraw}
            />
            <div className="side">
              {session ? (
                <AccountCard
                  session={session}
                  acct={lx.acct}
                  va={lx.va}
                  setup={lx.setup}
                  busy={busy}
                  onDisconnect={actions.disconnect}
                  onFriendbot={actions.friendbot}
                  onTrustline={actions.trustline}
                  onUnlock={actions.unlock}
                  onGoDeposit={() => setTab('deposit')}
                />
              ) : (
                <ConnectCard
                  freighter={lx.freighter}
                  busy={busy}
                  onFreighter={actions.connectFreighter}
                  onDevIdentity={actions.connectDev}
                  onSecret={actions.connectSecret}
                />
              )}
              {lx.active ? (
                <IntentTracker intent={lx.active} onClose={() => lx.setActive(undefined)} />
              ) : (
                <div className="panel empty">
                  <div className="panel-head">
                    <span className="step-badge">↯</span>
                    <div>
                      <h3>Payout tracker</h3>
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
          </div>
        </section>

        <Guarantees />
        <Activity
          items={lx.history}
          mineOnly={lx.mineOnly}
          canFilter={!!session}
          onMineOnly={lx.setMineOnly}
          onSelect={(i) => {
            lx.setActive(i);
            scrollTo('app');
          }}
        />
      </main>
      <Footer />
      <Toasts toasts={lx.toasts} />
    </>
  );
}

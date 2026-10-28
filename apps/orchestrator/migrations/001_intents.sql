CREATE TABLE intents (
  intent_hash     text PRIMARY KEY,       -- hex
  client          text NOT NULL,          -- G... address
  amount          numeric NOT NULL,       -- 7 decimals
  fee             numeric NOT NULL,
  expiry          bigint NOT NULL,        -- unix seconds
  dest_wallet     text NOT NULL,          -- base58
  nonce           bigint NOT NULL,
  signature       text NOT NULL,          -- hex
  intent_json     jsonb NOT NULL,         -- the exact signed intent, for re-submission
  status          text NOT NULL CHECK (status IN
                    ('RECEIVED','RESERVED','ALLOCATED','SETTLED','RELEASED','FAILED')),
  reserve_tx      text,
  solana_sig      text,
  settle_tx       text,
  release_tx      text,
  error           text,
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- One in-flight request per client, enforced by the database rather than application code.
CREATE UNIQUE INDEX one_inflight_per_client ON intents(client)
  WHERE status NOT IN ('SETTLED','RELEASED','FAILED');

CREATE INDEX intents_runnable ON intents(status, next_attempt_at)
  WHERE status NOT IN ('SETTLED','RELEASED','FAILED');

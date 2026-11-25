-- Test USDC handed out by the testnet faucet: one drip per address, ever.
CREATE TABLE IF NOT EXISTS faucet_drips (
  address     text PRIMARY KEY,           -- G... address
  tx_hash     text,
  created_at  timestamptz DEFAULT now()
);

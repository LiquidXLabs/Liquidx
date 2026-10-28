use soroban_sdk::{contracttype, xdr::ToXdr, Address, BytesN, Env, Symbol};

/// A client-signed instruction to fund a provider wallet on another chain.
///
/// The signature covers `sha256(intent.to_xdr())`, so every field is bound by it.
/// The contract always recomputes the hash itself and never accepts one from the caller.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Intent {
    /// Prevents a signature from being replayed against a different vault.
    pub vault: Address,
    pub client: Address,
    /// Stellar USDC units (7 decimals). Must be a positive multiple of 10.
    pub amount: i128,
    pub fee: i128,
    /// Unix seconds.
    pub expiry: u64,
    pub dest_chain: Symbol,
    /// Owner pubkey of the provider wallet on the destination chain.
    pub dest_wallet: BytesN<32>,
    pub nonce: u64,
}

impl Intent {
    pub fn hash(&self, env: &Env) -> BytesN<32> {
        env.crypto().sha256(&self.clone().to_xdr(env)).to_bytes()
    }
}

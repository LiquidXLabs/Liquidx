use soroban_sdk::{contractevent, Address, BytesN};

#[contractevent]
pub struct Deposit {
    #[topic]
    pub client: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Reserved {
    #[topic]
    pub intent_hash: BytesN<32>,
    #[topic]
    pub client: Address,
    pub amount: i128,
    pub fee: i128,
    pub expiry: u64,
}

#[contractevent]
pub struct Settled {
    #[topic]
    pub intent_hash: BytesN<32>,
    #[topic]
    pub client: Address,
    pub total: i128,
    pub fee: i128,
}

#[contractevent]
pub struct Released {
    #[topic]
    pub intent_hash: BytesN<32>,
    #[topic]
    pub client: Address,
    pub total: i128,
}

#[contractevent]
pub struct WithdrawRequested {
    #[topic]
    pub client: Address,
    pub amount: i128,
    pub unlock_at: u64,
}

#[contractevent]
pub struct Withdrawn {
    #[topic]
    pub client: Address,
    pub amount: i128,
}

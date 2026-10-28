use soroban_sdk::{contracttype, Address, BytesN, Env};

use crate::errors::Error;

/// Persistent entries are bumped to ~30 days (at 5s ledgers) whenever they are written,
/// and only when their remaining TTL falls below ~7 days.
pub const PERSISTENT_BUMP_THRESHOLD: u32 = 120_960;
pub const PERSISTENT_BUMP_TO: u32 = 518_400;

/// Reservations must outlive `expiry + release_grace` so that `release` can always find them.
/// We convert seconds to ledgers assuming the fastest plausible close time (1 ledger per second),
/// which over-provisions TTL on a real network instead of under-provisioning it.
pub const MIN_LEDGER_CLOSE_SECS: u64 = 1;
pub const RESERVATION_TTL_SAFETY_SECS: u64 = 3_600;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub operator: Address,
    /// USDC Stellar Asset Contract.
    pub token: Address,
    pub treasury: Address,
    /// Seconds between `request_withdraw` and `withdraw`.
    pub withdraw_delay: u64,
    /// Seconds after `expiry` during which only the operator may `release`.
    pub release_grace: u64,
    /// Upper bound on `intent.expiry - now` accepted by `reserve`.
    pub max_intent_lifetime: u64,
    pub paused: bool,
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Balance {
    pub available: i128,
    pub reserved: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingWithdraw {
    pub amount: i128,
    pub unlock_at: u64,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum ReservationStatus {
    Reserved,
    Settled,
    Released,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Reservation {
    pub client: Address,
    /// `amount + fee`, in 7-decimal units.
    pub total: i128,
    pub fee: i128,
    pub expiry: u64,
    pub status: ReservationStatus,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Config,
    Balance(Address),
    SignerKey(Address),
    PendingWithdraw(Address),
    Reservation(BytesN<32>),
}

pub fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(PERSISTENT_BUMP_THRESHOLD, PERSISTENT_BUMP_TO);
}

pub fn get_config(env: &Env) -> Result<Config, Error> {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .ok_or(Error::NotInitialized)
}

pub fn set_config(env: &Env, config: &Config) {
    env.storage().instance().set(&DataKey::Config, config);
    extend_instance(env);
}

fn set_persistent<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey, value: &V) {
    let storage = env.storage().persistent();
    storage.set(key, value);
    storage.extend_ttl(key, PERSISTENT_BUMP_THRESHOLD, PERSISTENT_BUMP_TO);
}

pub fn get_balance(env: &Env, client: &Address) -> Balance {
    env.storage()
        .persistent()
        .get(&DataKey::Balance(client.clone()))
        .unwrap_or_default()
}

pub fn set_balance(env: &Env, client: &Address, balance: &Balance) {
    set_persistent(env, &DataKey::Balance(client.clone()), balance);
}

pub fn get_signer(env: &Env, client: &Address) -> Option<BytesN<32>> {
    env.storage()
        .persistent()
        .get(&DataKey::SignerKey(client.clone()))
}

pub fn set_signer(env: &Env, client: &Address, key: &BytesN<32>) {
    set_persistent(env, &DataKey::SignerKey(client.clone()), key);
}

pub fn get_pending_withdraw(env: &Env, client: &Address) -> Option<PendingWithdraw> {
    env.storage()
        .persistent()
        .get(&DataKey::PendingWithdraw(client.clone()))
}

pub fn set_pending_withdraw(env: &Env, client: &Address, pending: &PendingWithdraw) {
    set_persistent(env, &DataKey::PendingWithdraw(client.clone()), pending);
}

pub fn remove_pending_withdraw(env: &Env, client: &Address) {
    env.storage()
        .persistent()
        .remove(&DataKey::PendingWithdraw(client.clone()));
}

pub fn get_reservation(env: &Env, intent_hash: &BytesN<32>) -> Option<Reservation> {
    env.storage()
        .temporary()
        .get(&DataKey::Reservation(intent_hash.clone()))
}

/// Number of ledgers a new reservation must stay live for.
pub fn reservation_ttl_ledgers(env: &Env, expiry: u64, release_grace: u64) -> u32 {
    let now = env.ledger().timestamp();
    let live_until = expiry
        .saturating_add(release_grace)
        .saturating_add(RESERVATION_TTL_SAFETY_SECS);
    let ledgers = live_until.saturating_sub(now) / MIN_LEDGER_CLOSE_SECS;
    let max = env.storage().max_ttl() as u64;
    ledgers.min(max) as u32
}

/// Creates a reservation and pins its TTL past `expiry + release_grace`.
pub fn create_reservation(
    env: &Env,
    intent_hash: &BytesN<32>,
    reservation: &Reservation,
    ttl_ledgers: u32,
) {
    let key = DataKey::Reservation(intent_hash.clone());
    let storage = env.storage().temporary();
    storage.set(&key, reservation);
    storage.extend_ttl(&key, ttl_ledgers, ttl_ledgers);
}

/// Overwrites an existing reservation. Overwriting keeps the entry's current live-until ledger.
pub fn update_reservation(env: &Env, intent_hash: &BytesN<32>, reservation: &Reservation) {
    env.storage()
        .temporary()
        .set(&DataKey::Reservation(intent_hash.clone()), reservation);
}

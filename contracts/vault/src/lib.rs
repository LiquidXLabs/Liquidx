#![no_std]

//! LiquidityVault: holds client USDC on Stellar and locks it against signed cross-chain intents.
//!
//! Lifecycle of an intent: `reserve` (available -> reserved) followed by either
//! `settle` (reserved -> treasury) or `release` (reserved -> available).

mod errors;
mod events;
mod intent;
mod storage;

#[cfg(test)]
mod test;

use soroban_sdk::{contract, contractimpl, token, Address, BytesN, Env};

pub use errors::Error;
pub use intent::Intent;
pub use storage::{Balance, Config, PendingWithdraw, Reservation, ReservationStatus};

use storage::*;

#[contract]
pub struct LiquidityVault;

#[contractimpl]
impl LiquidityVault {
    /// Runs once at deploy time, so initialization cannot be front-run.
    pub fn __constructor(env: Env, config: Config) -> Result<(), Error> {
        if config.max_intent_lifetime == 0 || config.withdraw_delay <= config.max_intent_lifetime {
            return Err(Error::InvalidConfig);
        }
        set_config(&env, &config);
        Ok(())
    }

    pub fn deposit(
        env: Env,
        client: Address,
        signer_pubkey: BytesN<32>,
        amount: i128,
    ) -> Result<(), Error> {
        client.require_auth();
        let config = get_config(&env)?;
        if config.paused {
            return Err(Error::Paused);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        // The first deposit registers the signing key; later deposits must present the same key.
        match get_signer(&env, &client) {
            Some(existing) if existing != signer_pubkey => return Err(Error::SignerMismatch),
            Some(_) => {}
            None => set_signer(&env, &client, &signer_pubkey),
        }

        token::Client::new(&env, &config.token).transfer(
            &client,
            &env.current_contract_address(),
            &amount,
        );

        let mut balance = get_balance(&env, &client);
        balance.available = balance
            .available
            .checked_add(amount)
            .ok_or(Error::InvalidAmount)?;
        set_balance(&env, &client, &balance);
        extend_instance(&env);

        events::Deposit { client, amount }.publish(&env);
        Ok(())
    }

    /// Locks `amount + fee` of the client's available balance against a signed intent.
    /// Returns the intent hash, which keys the reservation here and the allocation PDA on Solana.
    pub fn reserve(env: Env, intent: Intent, signature: BytesN<64>) -> Result<BytesN<32>, Error> {
        let config = get_config(&env)?;
        config.operator.require_auth();
        if config.paused {
            return Err(Error::Paused);
        }
        if intent.vault != env.current_contract_address() {
            return Err(Error::WrongVault);
        }

        let now = env.ledger().timestamp();
        if now >= intent.expiry {
            return Err(Error::Expired);
        }
        if intent.expiry - now > config.max_intent_lifetime {
            return Err(Error::ExpiryTooFar);
        }
        if intent.amount <= 0 || intent.amount % 10 != 0 || intent.fee < 0 {
            return Err(Error::InvalidAmount);
        }
        let total = intent
            .amount
            .checked_add(intent.fee)
            .ok_or(Error::InvalidAmount)?;

        let intent_hash = intent.hash(&env);
        if get_reservation(&env, &intent_hash).is_some() {
            return Err(Error::ReservationExists);
        }

        // A bad signature traps in the host (Error(Crypto, InvalidInput)) and aborts the call.
        let signer = get_signer(&env, &intent.client).ok_or(Error::InvalidSignature)?;
        env.crypto()
            .ed25519_verify(&signer, &intent_hash.clone().into(), &signature);

        let mut balance = get_balance(&env, &intent.client);
        if balance.available < total {
            return Err(Error::InsufficientAvailable);
        }
        balance.available -= total;
        balance.reserved += total;
        set_balance(&env, &intent.client, &balance);

        let ttl = reservation_ttl_ledgers(&env, intent.expiry, config.release_grace);
        create_reservation(
            &env,
            &intent_hash,
            &Reservation {
                client: intent.client.clone(),
                total,
                fee: intent.fee,
                expiry: intent.expiry,
                status: ReservationStatus::Reserved,
            },
            ttl,
        );
        extend_instance(&env);

        events::Reserved {
            intent_hash: intent_hash.clone(),
            client: intent.client,
            amount: intent.amount,
            fee: intent.fee,
            expiry: intent.expiry,
        }
        .publish(&env);
        Ok(intent_hash)
    }

    /// Moves a reservation to the treasury. Allowed after expiry, because the advance on the
    /// destination chain may already have gone out.
    pub fn settle(env: Env, intent_hash: BytesN<32>) -> Result<(), Error> {
        let config = get_config(&env)?;
        config.operator.require_auth();

        let mut reservation =
            get_reservation(&env, &intent_hash).ok_or(Error::ReservationNotFound)?;
        if reservation.status != ReservationStatus::Reserved {
            return Err(Error::InvalidStatus);
        }

        let mut balance = get_balance(&env, &reservation.client);
        balance.reserved -= reservation.total;
        set_balance(&env, &reservation.client, &balance);

        reservation.status = ReservationStatus::Settled;
        update_reservation(&env, &intent_hash, &reservation);

        token::Client::new(&env, &config.token).transfer(
            &env.current_contract_address(),
            &config.treasury,
            &reservation.total,
        );
        extend_instance(&env);

        events::Settled {
            intent_hash,
            client: reservation.client,
            total: reservation.total,
            fee: reservation.fee,
        }
        .publish(&env);
        Ok(())
    }

    /// Returns a reservation to the client's available balance.
    /// The operator may call this from `expiry`; anyone may call it from `expiry + release_grace`.
    pub fn release(env: Env, caller: Address, intent_hash: BytesN<32>) -> Result<(), Error> {
        caller.require_auth();
        let config = get_config(&env)?;

        let mut reservation =
            get_reservation(&env, &intent_hash).ok_or(Error::ReservationNotFound)?;
        if reservation.status != ReservationStatus::Reserved {
            return Err(Error::InvalidStatus);
        }

        let now = env.ledger().timestamp();
        let unlock_at = if caller == config.operator {
            reservation.expiry
        } else {
            reservation.expiry.saturating_add(config.release_grace)
        };
        if now < unlock_at {
            return Err(Error::TooEarly);
        }

        let mut balance = get_balance(&env, &reservation.client);
        balance.reserved -= reservation.total;
        balance.available += reservation.total;
        set_balance(&env, &reservation.client, &balance);

        reservation.status = ReservationStatus::Released;
        update_reservation(&env, &intent_hash, &reservation);
        extend_instance(&env);

        events::Released {
            intent_hash,
            client: reservation.client,
            total: reservation.total,
        }
        .publish(&env);
        Ok(())
    }

    /// Starts a delayed withdrawal. The amount leaves `available` immediately, so it can no longer
    /// back a reservation.
    pub fn request_withdraw(env: Env, client: Address, amount: i128) -> Result<u64, Error> {
        client.require_auth();
        let config = get_config(&env)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if get_pending_withdraw(&env, &client).is_some() {
            return Err(Error::WithdrawPending);
        }

        let mut balance = get_balance(&env, &client);
        if balance.available < amount {
            return Err(Error::InsufficientAvailable);
        }
        balance.available -= amount;
        set_balance(&env, &client, &balance);

        let unlock_at = env.ledger().timestamp().saturating_add(config.withdraw_delay);
        set_pending_withdraw(&env, &client, &PendingWithdraw { amount, unlock_at });
        extend_instance(&env);

        events::WithdrawRequested {
            client,
            amount,
            unlock_at,
        }
        .publish(&env);
        Ok(unlock_at)
    }

    pub fn withdraw(env: Env, client: Address) -> Result<i128, Error> {
        client.require_auth();
        let config = get_config(&env)?;

        let pending = get_pending_withdraw(&env, &client).ok_or(Error::NoPendingWithdraw)?;
        if env.ledger().timestamp() < pending.unlock_at {
            return Err(Error::WithdrawLocked);
        }
        remove_pending_withdraw(&env, &client);

        token::Client::new(&env, &config.token).transfer(
            &env.current_contract_address(),
            &client,
            &pending.amount,
        );
        extend_instance(&env);

        events::Withdrawn {
            client,
            amount: pending.amount,
        }
        .publish(&env);
        Ok(pending.amount)
    }

    pub fn get_balance(env: Env, client: Address) -> Balance {
        get_balance(&env, &client)
    }

    pub fn get_reservation(env: Env, intent_hash: BytesN<32>) -> Option<Reservation> {
        get_reservation(&env, &intent_hash)
    }

    pub fn get_signer(env: Env, client: Address) -> Option<BytesN<32>> {
        get_signer(&env, &client)
    }

    pub fn get_pending_withdraw(env: Env, client: Address) -> Option<PendingWithdraw> {
        get_pending_withdraw(&env, &client)
    }

    pub fn get_config(env: Env) -> Result<Config, Error> {
        get_config(&env)
    }

    /// Recomputes the hash of an intent exactly as `reserve` does. Read-only helper for clients.
    pub fn intent_hash(env: Env, intent: Intent) -> BytesN<32> {
        intent.hash(&env)
    }

    pub fn set_paused(env: Env, paused: bool) -> Result<(), Error> {
        let mut config = get_config(&env)?;
        config.admin.require_auth();
        config.paused = paused;
        set_config(&env, &config);
        Ok(())
    }

    pub fn set_operator(env: Env, operator: Address) -> Result<(), Error> {
        let mut config = get_config(&env)?;
        config.admin.require_auth();
        config.operator = operator;
        set_config(&env, &config);
        Ok(())
    }
}

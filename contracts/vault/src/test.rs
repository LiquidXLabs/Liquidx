#![cfg(test)]
extern crate std;

use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    symbol_short,
    testutils::{storage::Temporary as _, Address as _, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env, IntoVal, Symbol,
};

use crate::{
    storage::{DataKey, MIN_LEDGER_CLOSE_SECS},
    Balance, Config, Error, Intent, LiquidityVault, LiquidityVaultClient, ReservationStatus,
};

const START_TS: u64 = 1_700_000_000;
const START_SEQ: u32 = 1_000;
const WITHDRAW_DELAY: u64 = 900;
const RELEASE_GRACE: u64 = 300;
const MAX_LIFETIME: u64 = 600;
const DEPOSIT: i128 = 1_000_0000000; // 1,000 USDC

struct Ctx<'a> {
    env: Env,
    vault: LiquidityVaultClient<'a>,
    token: TokenClient<'a>,
    sac: StellarAssetClient<'a>,
    operator: Address,
    treasury: Address,
    client: Address,
    key: SigningKey,
}

fn pubkey(env: &Env, key: &SigningKey) -> BytesN<32> {
    BytesN::from_array(env, &key.verifying_key().to_bytes())
}

fn sign(env: &Env, key: &SigningKey, hash: &BytesN<32>) -> BytesN<64> {
    BytesN::from_array(env, &key.sign(&hash.to_array()).to_bytes())
}

fn advance_to(env: &Env, ts: u64) {
    env.ledger().with_mut(|l| {
        let elapsed = ts.saturating_sub(l.timestamp);
        l.timestamp = ts;
        // Worst case for TTL: ledgers close as fast as the contract assumes.
        l.sequence_number += (elapsed / MIN_LEDGER_CLOSE_SECS) as u32;
    });
}

fn setup<'a>() -> Ctx<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| {
        l.timestamp = START_TS;
        l.sequence_number = START_SEQ;
        l.min_temp_entry_ttl = 16;
        l.min_persistent_entry_ttl = 4_096;
        l.max_entry_ttl = 3_110_400;
    });

    let admin = Address::generate(&env);
    let operator = Address::generate(&env);
    let treasury = Address::generate(&env);
    let client = Address::generate(&env);

    let issuer = Address::generate(&env);
    let sac_contract = env.register_stellar_asset_contract_v2(issuer);
    let token = TokenClient::new(&env, &sac_contract.address());
    let sac = StellarAssetClient::new(&env, &sac_contract.address());

    let config = Config {
        admin,
        operator: operator.clone(),
        token: token.address.clone(),
        treasury: treasury.clone(),
        withdraw_delay: WITHDRAW_DELAY,
        release_grace: RELEASE_GRACE,
        max_intent_lifetime: MAX_LIFETIME,
        paused: false,
    };
    let vault_id = env.register(LiquidityVault, (config,));
    let vault = LiquidityVaultClient::new(&env, &vault_id);

    let key = SigningKey::from_bytes(&[7u8; 32]);
    sac.mint(&client, &DEPOSIT);
    vault.deposit(&client, &pubkey(&env, &key), &DEPOSIT);

    Ctx {
        env,
        vault,
        token,
        sac,
        operator,
        treasury,
        client,
        key,
    }
}

fn intent(ctx: &Ctx, amount: i128, fee: i128, nonce: u64) -> Intent {
    Intent {
        vault: ctx.vault.address.clone(),
        client: ctx.client.clone(),
        amount,
        fee,
        expiry: ctx.env.ledger().timestamp() + 300,
        dest_chain: symbol_short!("solana"),
        dest_wallet: BytesN::from_array(&ctx.env, &[9u8; 32]),
        nonce,
    }
}

fn signed(ctx: &Ctx, intent: &Intent) -> BytesN<64> {
    sign(&ctx.env, &ctx.key, &intent.hash(&ctx.env))
}

fn reserve(ctx: &Ctx, intent: &Intent) -> BytesN<32> {
    ctx.vault.reserve(intent, &signed(ctx, intent))
}

fn bal(available: i128, reserved: i128) -> Balance {
    Balance {
        available,
        reserved,
    }
}

/// Asserts that a `try_*` call failed with the given contract error.
macro_rules! assert_err {
    ($call:expr, $err:expr) => {
        assert_eq!($call.err().unwrap().unwrap(), $err)
    };
}

/// Asserts that a `try_*` call aborted in the host (auth or crypto failure),
/// not with a contract error.
macro_rules! assert_host_err {
    ($call:expr) => {
        assert!($call.err().unwrap().is_err())
    };
}

// ---------------------------------------------------------------- happy path

#[test]
fn deposit_registers_signer_and_credits_available() {
    let ctx = setup();
    assert_eq!(ctx.vault.get_balance(&ctx.client), bal(DEPOSIT, 0));
    assert_eq!(
        ctx.vault.get_signer(&ctx.client),
        Some(pubkey(&ctx.env, &ctx.key))
    );
    assert_eq!(ctx.token.balance(&ctx.vault.address), DEPOSIT);
}

#[test]
fn deposit_with_different_signer_fails() {
    let ctx = setup();
    ctx.sac.mint(&ctx.client, &100);
    let other = SigningKey::from_bytes(&[8u8; 32]);
    assert_err!(
        ctx.vault
            .try_deposit(&ctx.client, &pubkey(&ctx.env, &other), &100),
        Error::SignerMismatch
    );
    // Same key is accepted.
    ctx.vault
        .deposit(&ctx.client, &pubkey(&ctx.env, &ctx.key), &100);
    assert_eq!(ctx.vault.get_balance(&ctx.client), bal(DEPOSIT + 100, 0));
}

#[test]
fn full_cycle_deposit_reserve_settle() {
    let ctx = setup();
    let amount = 100_0000000;
    let fee = 1000000;
    let i = intent(&ctx, amount, fee, 1);

    let hash = reserve(&ctx, &i);
    assert_eq!(hash, i.hash(&ctx.env));
    assert_eq!(
        ctx.vault.get_balance(&ctx.client),
        bal(DEPOSIT - amount - fee, amount + fee)
    );
    let r = ctx.vault.get_reservation(&hash).unwrap();
    assert_eq!(r.status, ReservationStatus::Reserved);
    assert_eq!(r.total, amount + fee);
    assert_eq!(r.fee, fee);

    ctx.vault.settle(&hash);
    assert_eq!(
        ctx.vault.get_balance(&ctx.client),
        bal(DEPOSIT - amount - fee, 0)
    );
    assert_eq!(ctx.token.balance(&ctx.treasury), amount + fee);
    assert_eq!(ctx.token.balance(&ctx.vault.address), DEPOSIT - amount - fee);
    assert_eq!(
        ctx.vault.get_reservation(&hash).unwrap().status,
        ReservationStatus::Settled
    );
}

#[test]
fn settle_is_allowed_after_expiry() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 0, 1);
    let hash = reserve(&ctx, &i);
    advance_to(&ctx.env, i.expiry + 10);
    ctx.vault.settle(&hash);
    assert_eq!(ctx.token.balance(&ctx.treasury), 1000);
}

// ---------------------------------------------------------------- release

#[test]
fn operator_releases_after_expiry() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 10, 1);
    let hash = reserve(&ctx, &i);

    advance_to(&ctx.env, i.expiry);
    ctx.vault.release(&ctx.operator, &hash);
    assert_eq!(ctx.vault.get_balance(&ctx.client), bal(DEPOSIT, 0));
    assert_eq!(
        ctx.vault.get_reservation(&hash).unwrap().status,
        ReservationStatus::Released
    );
}

#[test]
fn anyone_releases_after_grace() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 10, 1);
    let hash = reserve(&ctx, &i);
    let stranger = Address::generate(&ctx.env);

    advance_to(&ctx.env, i.expiry + RELEASE_GRACE);
    ctx.vault.release(&stranger, &hash);
    assert_eq!(ctx.vault.get_balance(&ctx.client), bal(DEPOSIT, 0));
}

#[test]
fn operator_release_before_expiry_fails() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 0, 1);
    let hash = reserve(&ctx, &i);
    advance_to(&ctx.env, i.expiry - 1);
    assert_err!(
        ctx.vault.try_release(&ctx.operator, &hash),
        Error::TooEarly
    );
}

#[test]
fn stranger_release_before_grace_fails() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 0, 1);
    let hash = reserve(&ctx, &i);
    let stranger = Address::generate(&ctx.env);

    advance_to(&ctx.env, i.expiry);
    assert_err!(ctx.vault.try_release(&stranger, &hash), Error::TooEarly);
    advance_to(&ctx.env, i.expiry + RELEASE_GRACE - 1);
    assert_err!(ctx.vault.try_release(&stranger, &hash), Error::TooEarly);
}

#[test]
fn reservation_outlives_expiry_plus_grace() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 0, 1);
    let hash = reserve(&ctx, &i);

    let ttl = ctx.env.as_contract(&ctx.vault.address, || {
        ctx.env
            .storage()
            .temporary()
            .get_ttl(&DataKey::Reservation(hash.clone()))
    });
    let needed = ((i.expiry + RELEASE_GRACE - START_TS) / MIN_LEDGER_CLOSE_SECS) as u32;
    assert!(ttl > needed, "ttl {ttl} must exceed {needed}");

    // Jump to the last moment anyone may need the entry, with ledgers closing at the fastest
    // assumed rate, and make sure it is still readable and releasable.
    advance_to(&ctx.env, i.expiry + RELEASE_GRACE);
    assert!(ctx.vault.get_reservation(&hash).is_some());
    ctx.vault
        .release(&Address::generate(&ctx.env), &hash);
}

// ---------------------------------------------------------------- reserve validation

#[test]
fn replay_same_intent_fails() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 0, 1);
    let sig = signed(&ctx, &i);
    ctx.vault.reserve(&i, &sig);
    assert_err!(ctx.vault.try_reserve(&i, &sig), Error::ReservationExists);
}

#[test]
fn replay_after_settle_fails() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 0, 1);
    let sig = signed(&ctx, &i);
    let hash = ctx.vault.reserve(&i, &sig);
    ctx.vault.settle(&hash);
    assert_err!(ctx.vault.try_reserve(&i, &sig), Error::ReservationExists);
}

#[test]
fn replay_after_release_fails() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 0, 1);
    let sig = signed(&ctx, &i);
    let hash = ctx.vault.reserve(&i, &sig);
    advance_to(&ctx.env, i.expiry);
    ctx.vault.release(&ctx.operator, &hash);
    // Released only after expiry, so the expiry check already blocks a replay.
    assert_err!(ctx.vault.try_reserve(&i, &sig), Error::Expired);
}

#[test]
fn wrong_signing_key_fails() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 0, 1);
    let attacker = SigningKey::from_bytes(&[42u8; 32]);
    let sig = sign(&ctx.env, &attacker, &i.hash(&ctx.env));
    assert_host_err!(ctx.vault.try_reserve(&i, &sig));
    assert_eq!(ctx.vault.get_balance(&ctx.client), bal(DEPOSIT, 0));
}

#[test]
fn signature_from_other_client_fails() {
    let ctx = setup();
    // A second client with their own key signs an intent that names the first client.
    let other = Address::generate(&ctx.env);
    let other_key = SigningKey::from_bytes(&[11u8; 32]);
    ctx.sac.mint(&other, &1000);
    ctx.vault
        .deposit(&other, &pubkey(&ctx.env, &other_key), &1000);

    let i = intent(&ctx, 1000, 0, 1);
    let sig = sign(&ctx.env, &other_key, &i.hash(&ctx.env));
    assert_host_err!(ctx.vault.try_reserve(&i, &sig));
}

#[test]
fn client_without_signer_fails() {
    let ctx = setup();
    let mut i = intent(&ctx, 1000, 0, 1);
    i.client = Address::generate(&ctx.env);
    assert_err!(
        ctx.vault.try_reserve(&i, &signed(&ctx, &i)),
        Error::InvalidSignature
    );
}

#[test]
fn tampered_intent_fails() {
    let ctx = setup();
    let base = intent(&ctx, 1000, 10, 1);
    let sig = signed(&ctx, &base);

    let mut tampered: std::vec::Vec<Intent> = std::vec::Vec::new();
    let mut t = base.clone();
    t.amount = 2000;
    tampered.push(t);
    let mut t = base.clone();
    t.fee = 0;
    tampered.push(t);
    let mut t = base.clone();
    t.expiry -= 1;
    tampered.push(t);
    let mut t = base.clone();
    t.dest_wallet = BytesN::from_array(&ctx.env, &[1u8; 32]);
    tampered.push(t);
    let mut t = base.clone();
    t.dest_chain = Symbol::new(&ctx.env, "base");
    tampered.push(t);
    let mut t = base.clone();
    t.nonce = 2;
    tampered.push(t);

    for t in tampered.iter() {
        assert_host_err!(ctx.vault.try_reserve(t, &sig));
    }
    assert_eq!(ctx.vault.get_balance(&ctx.client), bal(DEPOSIT, 0));
    // The untampered intent still goes through.
    ctx.vault.reserve(&base, &sig);
}

#[test]
fn expired_intent_fails() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 0, 1);
    let sig = signed(&ctx, &i);
    advance_to(&ctx.env, i.expiry);
    assert_err!(ctx.vault.try_reserve(&i, &sig), Error::Expired);
}

#[test]
fn expiry_too_far_fails() {
    let ctx = setup();
    let mut i = intent(&ctx, 1000, 0, 1);
    i.expiry = START_TS + MAX_LIFETIME + 1;
    assert_err!(
        ctx.vault.try_reserve(&i, &signed(&ctx, &i)),
        Error::ExpiryTooFar
    );
}

#[test]
fn wrong_vault_fails() {
    let ctx = setup();
    let mut i = intent(&ctx, 1000, 0, 1);
    i.vault = Address::generate(&ctx.env);
    assert_err!(
        ctx.vault.try_reserve(&i, &signed(&ctx, &i)),
        Error::WrongVault
    );
}

#[test]
fn invalid_amounts_fail() {
    let ctx = setup();
    for (amount, fee) in [(1005, 0), (0, 0), (-10, 0), (1000, -1)] {
        let i = intent(&ctx, amount, fee, 1);
        assert_err!(
            ctx.vault.try_reserve(&i, &signed(&ctx, &i)),
            Error::InvalidAmount
        );
    }
}

#[test]
fn insufficient_available_fails() {
    let ctx = setup();
    let i = intent(&ctx, DEPOSIT, 1, 1);
    assert_err!(
        ctx.vault.try_reserve(&i, &signed(&ctx, &i)),
        Error::InsufficientAvailable
    );
    // Exactly the available balance is fine.
    let i = intent(&ctx, DEPOSIT - 10, 10, 2);
    reserve(&ctx, &i);
    assert_eq!(ctx.vault.get_balance(&ctx.client), bal(0, DEPOSIT));
}

#[test]
fn paused_blocks_reserve_and_deposit() {
    let ctx = setup();
    ctx.vault.set_paused(&true);
    let i = intent(&ctx, 1000, 0, 1);
    assert_err!(
        ctx.vault.try_reserve(&i, &signed(&ctx, &i)),
        Error::Paused
    );
    assert_err!(
        ctx.vault
            .try_deposit(&ctx.client, &pubkey(&ctx.env, &ctx.key), &10),
        Error::Paused
    );
    ctx.vault.set_paused(&false);
    reserve(&ctx, &i);
}

// ---------------------------------------------------------------- status transitions

#[test]
fn settle_twice_fails() {
    let ctx = setup();
    let hash = reserve(&ctx, &intent(&ctx, 1000, 0, 1));
    ctx.vault.settle(&hash);
    assert_err!(ctx.vault.try_settle(&hash), Error::InvalidStatus);
    assert_eq!(ctx.token.balance(&ctx.treasury), 1000);
}

#[test]
fn settle_after_release_fails() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 0, 1);
    let hash = reserve(&ctx, &i);
    advance_to(&ctx.env, i.expiry);
    ctx.vault.release(&ctx.operator, &hash);
    assert_err!(ctx.vault.try_settle(&hash), Error::InvalidStatus);
    assert_eq!(ctx.token.balance(&ctx.treasury), 0);
}

#[test]
fn release_after_settle_fails() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 0, 1);
    let hash = reserve(&ctx, &i);
    ctx.vault.settle(&hash);
    advance_to(&ctx.env, i.expiry + RELEASE_GRACE);
    assert_err!(
        ctx.vault.try_release(&ctx.operator, &hash),
        Error::InvalidStatus
    );
}

#[test]
fn unknown_reservation_fails() {
    let ctx = setup();
    let hash = BytesN::from_array(&ctx.env, &[0u8; 32]);
    assert_err!(ctx.vault.try_settle(&hash), Error::ReservationNotFound);
    assert_err!(
        ctx.vault.try_release(&ctx.operator, &hash),
        Error::ReservationNotFound
    );
}

// ---------------------------------------------------------------- authorization

#[test]
fn non_operator_cannot_reserve_or_settle() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 0, 1);
    let sig = signed(&ctx, &i);
    let stranger = Address::generate(&ctx.env);

    ctx.env.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &MockAuthInvoke {
            contract: &ctx.vault.address,
            fn_name: "reserve",
            args: (i.clone(), sig.clone()).into_val(&ctx.env),
            sub_invokes: &[],
        },
    }]);
    assert_host_err!(ctx.vault.try_reserve(&i, &sig));

    ctx.env.mock_all_auths();
    let hash = ctx.vault.reserve(&i, &sig);

    ctx.env.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &MockAuthInvoke {
            contract: &ctx.vault.address,
            fn_name: "settle",
            args: (hash.clone(),).into_val(&ctx.env),
            sub_invokes: &[],
        },
    }]);
    assert_host_err!(ctx.vault.try_settle(&hash));
}

#[test]
fn reserve_requires_operator_auth() {
    let ctx = setup();
    let i = intent(&ctx, 1000, 0, 1);
    let sig = signed(&ctx, &i);
    ctx.vault.reserve(&i, &sig);
    assert_eq!(
        ctx.env.auths()[0].0,
        ctx.operator,
        "reserve must be authorized by the operator"
    );
}

#[test]
fn non_admin_cannot_pause_or_change_operator() {
    let ctx = setup();
    ctx.env.set_auths(&[]);
    assert_host_err!(ctx.vault.try_set_paused(&true));
    assert_host_err!(ctx.vault.try_set_operator(&Address::generate(&ctx.env)));
}

#[test]
fn admin_rotates_operator() {
    let ctx = setup();
    let new_operator = Address::generate(&ctx.env);
    ctx.vault.set_operator(&new_operator);
    assert_eq!(ctx.vault.get_config().operator, new_operator);
}

#[test]
fn constructor_rejects_delay_shorter_than_intent_lifetime() {
    let env = Env::default();
    let config = Config {
        admin: Address::generate(&env),
        operator: Address::generate(&env),
        token: Address::generate(&env),
        treasury: Address::generate(&env),
        withdraw_delay: 600,
        release_grace: 60,
        max_intent_lifetime: 600,
        paused: false,
    };
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(LiquidityVault, (config,));
    }));
    assert!(result.is_err());
}

// ---------------------------------------------------------------- withdrawals

#[test]
fn withdraw_before_unlock_is_locked_then_succeeds() {
    let ctx = setup();
    let unlock_at = ctx.vault.request_withdraw(&ctx.client, &500);
    assert_eq!(unlock_at, START_TS + WITHDRAW_DELAY);
    assert_eq!(ctx.vault.get_balance(&ctx.client), bal(DEPOSIT - 500, 0));

    assert_err!(ctx.vault.try_withdraw(&ctx.client), Error::WithdrawLocked);
    advance_to(&ctx.env, unlock_at - 1);
    assert_err!(ctx.vault.try_withdraw(&ctx.client), Error::WithdrawLocked);

    advance_to(&ctx.env, unlock_at);
    assert_eq!(ctx.vault.withdraw(&ctx.client), 500);
    assert_eq!(ctx.token.balance(&ctx.client), 500);
    assert!(ctx.vault.get_pending_withdraw(&ctx.client).is_none());
    assert_err!(
        ctx.vault.try_withdraw(&ctx.client),
        Error::NoPendingWithdraw
    );
}

#[test]
fn only_one_pending_withdraw() {
    let ctx = setup();
    ctx.vault.request_withdraw(&ctx.client, &500);
    assert_err!(
        ctx.vault.try_request_withdraw(&ctx.client, &500),
        Error::WithdrawPending
    );
}

#[test]
fn withdraw_request_starves_reserve() {
    let ctx = setup();
    ctx.vault.request_withdraw(&ctx.client, &(DEPOSIT - 100));
    let i = intent(&ctx, 1000, 0, 1);
    assert_err!(
        ctx.vault.try_reserve(&i, &signed(&ctx, &i)),
        Error::InsufficientAvailable
    );
}

#[test]
fn reserve_starves_withdraw_request() {
    let ctx = setup();
    reserve(&ctx, &intent(&ctx, DEPOSIT - 100, 0, 1));
    assert_err!(
        ctx.vault.try_request_withdraw(&ctx.client, &1000),
        Error::InsufficientAvailable
    );
    ctx.vault.request_withdraw(&ctx.client, &100);
    assert_eq!(ctx.vault.get_balance(&ctx.client), bal(0, DEPOSIT - 100));
}

// ---------------------------------------------------------------- cross-language hash vector

/// The same vector is checked by `packages/sdk`, so the TS client and the contract agree on
/// `intent_hash` byte for byte.
#[test]
fn intent_hash_matches_shared_vector() {
    let raw = include_str!("../../../packages/sdk/test-vectors/intent-hash.json");
    let vectors: serde_json::Value = serde_json::from_str(raw).unwrap();
    let env = Env::default();

    for v in vectors.as_array().unwrap() {
        let i = &v["intent"];
        let mut wallet = [0u8; 32];
        hex::decode_to_slice(i["dest_wallet"].as_str().unwrap(), &mut wallet).unwrap();
        let intent = Intent {
            vault: Address::from_str(&env, i["vault"].as_str().unwrap()),
            client: Address::from_str(&env, i["client"].as_str().unwrap()),
            amount: i["amount"].as_str().unwrap().parse().unwrap(),
            fee: i["fee"].as_str().unwrap().parse().unwrap(),
            expiry: i["expiry"].as_str().unwrap().parse().unwrap(),
            dest_chain: Symbol::new(&env, i["dest_chain"].as_str().unwrap()),
            dest_wallet: BytesN::from_array(&env, &wallet),
            nonce: i["nonce"].as_str().unwrap().parse().unwrap(),
        };
        let hash = hex::encode(intent.hash(&env).to_array());
        assert_eq!(hash, v["hash"].as_str().unwrap(), "vector {}", v["name"]);
    }
}

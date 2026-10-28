//! LiteSVM tests for the allocation program. Run `anchor build` first so the `.so` exists.

use allocation::{AllocationError, CONFIG_SEED, AUTHORITY_SEED, INTENT_SEED};
use anchor_lang::{
    prelude::Clock, solana_program::program_pack::Pack, AccountDeserialize, InstructionData,
    ToAccountMetas,
};
use anchor_spl::{
    associated_token::{
        get_associated_token_address,
        spl_associated_token_account::{self, instruction::create_associated_token_account_idempotent},
    },
    token::spl_token::{self, instruction::mint_to, state::Account as TokenAccountState, state::Mint as MintState},
};
use litesvm::{types::TransactionResult, LiteSVM};
use solana_sdk::{
    account::Account,
    instruction::{Instruction, InstructionError},
    program_option::COption,
    pubkey::Pubkey,
    signature::Keypair,
    signer::Signer,
    system_program,
    transaction::{Transaction, TransactionError},
};

const PROGRAM_SO: &[u8] = include_bytes!("../../target/deploy/allocation.so");
const NOW: i64 = 1_700_000_000;
const EXPIRY_MARGIN: i64 = 60;
const INVENTORY: u64 = 1_000_000_000; // 1,000 USDC at 6 decimals
const ANCHOR_ERROR_OFFSET: u32 = 6000;

struct Ctx {
    svm: LiteSVM,
    admin: Keypair,
    operator: Keypair,
    mint: Pubkey,
    mint_authority: Keypair,
}

fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &allocation::ID).0
}

fn config_pda() -> Pubkey {
    pda(&[CONFIG_SEED])
}

fn authority_pda() -> Pubkey {
    pda(&[AUTHORITY_SEED])
}

fn allocation_pda(intent_hash: &[u8; 32]) -> Pubkey {
    pda(&[INTENT_SEED, intent_hash])
}

fn inventory_ata(mint: &Pubkey) -> Pubkey {
    get_associated_token_address(&authority_pda(), mint)
}

fn send(svm: &mut LiteSVM, ixs: &[Instruction], payer: &Keypair, signers: &[&Keypair]) -> TransactionResult {
    let mut all: Vec<&Keypair> = vec![payer];
    all.extend_from_slice(signers);
    let tx = Transaction::new_signed_with_payer(ixs, Some(&payer.pubkey()), &all, svm.latest_blockhash());
    let result = svm.send_transaction(tx);
    // Lets the same instruction be sent again in a later transaction.
    svm.expire_blockhash();
    result
}

fn create_mint(svm: &mut LiteSVM, authority: &Pubkey, decimals: u8) -> Pubkey {
    let mint = Pubkey::new_unique();
    let mut data = vec![0u8; MintState::LEN];
    MintState::pack(
        MintState {
            mint_authority: COption::Some(*authority),
            supply: 0,
            decimals,
            is_initialized: true,
            freeze_authority: COption::None,
        },
        &mut data,
    )
    .unwrap();
    svm.set_account(
        mint,
        Account {
            lamports: svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner: spl_token::ID,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
    mint
}

fn token_balance(svm: &LiteSVM, ata: &Pubkey) -> u64 {
    TokenAccountState::unpack(&svm.get_account(ata).unwrap().data).unwrap().amount
}

fn set_time(svm: &mut LiteSVM, unix_timestamp: i64) {
    let mut clock: Clock = svm.get_sysvar();
    clock.unix_timestamp = unix_timestamp;
    svm.set_sysvar(&clock);
}

fn initialize_ix(admin: &Pubkey, operator: &Pubkey, mint: &Pubkey) -> Instruction {
    Instruction {
        program_id: allocation::ID,
        accounts: allocation::accounts::Initialize {
            admin: *admin,
            config: config_pda(),
            vault_authority: authority_pda(),
            mint: *mint,
            inventory: inventory_ata(mint),
            token_program: spl_token::ID,
            associated_token_program: spl_associated_token_account::ID,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
        data: allocation::instruction::Initialize {
            operator: *operator,
            expiry_margin: EXPIRY_MARGIN,
        }
        .data(),
    }
}

struct AllocateArgs {
    operator: Pubkey,
    mint: Pubkey,
    recipient: Pubkey,
    recipient_ata: Pubkey,
    intent_hash: [u8; 32],
    amount: u64,
    expiry: i64,
}

fn allocate_ix(a: &AllocateArgs) -> Instruction {
    Instruction {
        program_id: allocation::ID,
        accounts: allocation::accounts::Allocate {
            operator: a.operator,
            config: config_pda(),
            vault_authority: authority_pda(),
            mint: a.mint,
            inventory: inventory_ata(&a.mint),
            recipient: a.recipient,
            recipient_ata: a.recipient_ata,
            allocation: allocation_pda(&a.intent_hash),
            token_program: spl_token::ID,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
        data: allocation::instruction::Allocate {
            intent_hash: a.intent_hash,
            amount: a.amount,
            expiry: a.expiry,
        }
        .data(),
    }
}

fn setup() -> Ctx {
    let mut svm = LiteSVM::new();
    svm.add_program(allocation::ID, PROGRAM_SO);
    set_time(&mut svm, NOW);

    let admin = Keypair::new();
    let operator = Keypair::new();
    let mint_authority = Keypair::new();
    for kp in [&admin, &operator, &mint_authority] {
        svm.airdrop(&kp.pubkey(), 10_000_000_000).unwrap();
    }
    let mint = create_mint(&mut svm, &mint_authority.pubkey(), 6);

    send(&mut svm, &[initialize_ix(&admin.pubkey(), &operator.pubkey(), &mint)], &admin, &[]).unwrap();

    // Inventory is funded by hand on devnet; here we mint into it directly.
    let ix = mint_to(&spl_token::ID, &mint, &inventory_ata(&mint), &mint_authority.pubkey(), &[], INVENTORY).unwrap();
    send(&mut svm, &[ix], &mint_authority, &[]).unwrap();

    Ctx { svm, admin, operator, mint, mint_authority }
}

/// Default happy-path allocation for a fresh recipient. Returns the args and the
/// idempotent ATA-create instruction the orchestrator puts in front of `allocate`.
fn args(ctx: &Ctx, intent_hash: [u8; 32], amount: u64) -> (AllocateArgs, Instruction) {
    let recipient = Pubkey::new_unique();
    let create_ata = create_associated_token_account_idempotent(
        &ctx.operator.pubkey(),
        &recipient,
        &ctx.mint,
        &spl_token::ID,
    );
    (
        AllocateArgs {
            operator: ctx.operator.pubkey(),
            mint: ctx.mint,
            recipient,
            recipient_ata: get_associated_token_address(&recipient, &ctx.mint),
            intent_hash,
            amount,
            expiry: NOW + 300,
        },
        create_ata,
    )
}

fn assert_anchor_error(result: TransactionResult, err: AllocationError) {
    let failed = result.expect_err("transaction should fail");
    let code = ANCHOR_ERROR_OFFSET + err as u32;
    assert_eq!(
        failed.err,
        TransactionError::InstructionError(1, InstructionError::Custom(code)),
        "logs: {:#?}",
        failed.meta.logs
    );
}

fn assert_fails_with_log(result: TransactionResult, needle: &str) {
    let failed = result.expect_err("transaction should fail");
    assert!(
        failed.meta.logs.iter().any(|l| l.contains(needle)),
        "expected log containing {needle:?}, got {:#?}",
        failed.meta.logs
    );
}

#[test]
fn initialize_stores_config_and_creates_inventory() {
    let ctx = setup();
    let account = ctx.svm.get_account(&config_pda()).unwrap();
    let config = allocation::Config::try_deserialize(&mut account.data.as_slice()).unwrap();
    assert_eq!(config.admin, ctx.admin.pubkey());
    assert_eq!(config.operator, ctx.operator.pubkey());
    assert_eq!(config.mint, ctx.mint);
    assert_eq!(config.expiry_margin, EXPIRY_MARGIN);
    assert_eq!(token_balance(&ctx.svm, &inventory_ata(&ctx.mint)), INVENTORY);
}

#[test]
fn allocate_pays_recipient_and_records_pda() {
    let mut ctx = setup();
    let (a, create_ata) = args(&ctx, [1u8; 32], 100_000_000);
    let operator = ctx.operator.insecure_clone();
    send(&mut ctx.svm, &[create_ata, allocate_ix(&a)], &operator, &[]).unwrap();

    assert_eq!(token_balance(&ctx.svm, &a.recipient_ata), 100_000_000);
    assert_eq!(token_balance(&ctx.svm, &inventory_ata(&ctx.mint)), INVENTORY - 100_000_000);

    let account = ctx.svm.get_account(&allocation_pda(&a.intent_hash)).unwrap();
    assert_eq!(account.owner, allocation::ID);
    let record = allocation::Allocation::try_deserialize(&mut account.data.as_slice()).unwrap();
    assert_eq!(record.intent_hash, a.intent_hash);
    assert_eq!(record.recipient, a.recipient);
    assert_eq!(record.amount, 100_000_000);
    assert_eq!(record.expiry, a.expiry);
}

#[test]
fn second_allocate_for_same_intent_fails() {
    let mut ctx = setup();
    let operator = ctx.operator.insecure_clone();
    let (a, create_ata) = args(&ctx, [2u8; 32], 1_000_000);
    send(&mut ctx.svm, &[create_ata.clone(), allocate_ix(&a)], &operator, &[]).unwrap();

    // Identical replay.
    let result = send(&mut ctx.svm, &[create_ata, allocate_ix(&a)], &operator, &[]);
    assert_fails_with_log(result, "already in use");

    // Same intent hash with a different recipient and amount is blocked just the same.
    let (mut b, create_b) = args(&ctx, [2u8; 32], 5_000_000);
    b.intent_hash = a.intent_hash;
    let result = send(&mut ctx.svm, &[create_b, allocate_ix(&b)], &operator, &[]);
    assert_fails_with_log(result, "already in use");

    assert_eq!(token_balance(&ctx.svm, &a.recipient_ata), 1_000_000);
    assert_eq!(token_balance(&ctx.svm, &inventory_ata(&ctx.mint)), INVENTORY - 1_000_000);
}

#[test]
fn allocate_past_expiry_margin_fails() {
    let mut ctx = setup();
    let operator = ctx.operator.insecure_clone();
    let (mut a, create_ata) = args(&ctx, [3u8; 32], 1_000_000);

    a.expiry = NOW + EXPIRY_MARGIN; // now == expiry - margin
    assert_anchor_error(
        send(&mut ctx.svm, &[create_ata.clone(), allocate_ix(&a)], &operator, &[]),
        AllocationError::IntentExpired,
    );

    a.expiry = NOW - 1;
    assert_anchor_error(
        send(&mut ctx.svm, &[create_ata.clone(), allocate_ix(&a)], &operator, &[]),
        AllocationError::IntentExpired,
    );

    a.expiry = NOW + EXPIRY_MARGIN + 1;
    send(&mut ctx.svm, &[create_ata, allocate_ix(&a)], &operator, &[]).unwrap();
}

#[test]
fn non_operator_cannot_allocate() {
    let mut ctx = setup();
    let stranger = Keypair::new();
    ctx.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let (mut a, _) = args(&ctx, [4u8; 32], 1_000_000);
    a.operator = stranger.pubkey();
    let create_ata =
        create_associated_token_account_idempotent(&stranger.pubkey(), &a.recipient, &ctx.mint, &spl_token::ID);
    assert_anchor_error(
        send(&mut ctx.svm, &[create_ata, allocate_ix(&a)], &stranger, &[]),
        AllocationError::Unauthorized,
    );
}

#[test]
fn wrong_mint_fails() {
    let mut ctx = setup();
    let operator = ctx.operator.insecure_clone();
    let fake_mint = create_mint(&mut ctx.svm, &ctx.mint_authority.pubkey(), 6);
    let (mut a, _) = args(&ctx, [5u8; 32], 1_000_000);
    a.mint = fake_mint;
    a.recipient_ata = get_associated_token_address(&a.recipient, &fake_mint);
    let create_ata =
        create_associated_token_account_idempotent(&operator.pubkey(), &a.recipient, &fake_mint, &spl_token::ID);
    // An attacker-controlled mint with a funded "inventory" under our authority PDA.
    let create_fake_inventory =
        create_associated_token_account_idempotent(&operator.pubkey(), &authority_pda(), &fake_mint, &spl_token::ID);
    send(&mut ctx.svm, &[create_fake_inventory], &operator, &[]).unwrap();
    assert_anchor_error(
        send(&mut ctx.svm, &[create_ata, allocate_ix(&a)], &operator, &[]),
        AllocationError::WrongMint,
    );
}

#[test]
fn recipient_ata_for_other_owner_fails() {
    let mut ctx = setup();
    let operator = ctx.operator.insecure_clone();
    let (mut a, _) = args(&ctx, [6u8; 32], 1_000_000);
    // A valid USDC account, but owned by someone other than the recorded recipient.
    let other = Pubkey::new_unique();
    let create_other =
        create_associated_token_account_idempotent(&operator.pubkey(), &other, &ctx.mint, &spl_token::ID);
    a.recipient_ata = get_associated_token_address(&other, &ctx.mint);
    let result = send(&mut ctx.svm, &[create_other, allocate_ix(&a)], &operator, &[]);
    assert_fails_with_log(result, "ConstraintTokenOwner");
    assert!(ctx.svm.get_account(&allocation_pda(&a.intent_hash)).is_none());
}

#[test]
fn recipient_ata_for_wrong_mint_fails() {
    let mut ctx = setup();
    let operator = ctx.operator.insecure_clone();
    let other_mint = create_mint(&mut ctx.svm, &ctx.mint_authority.pubkey(), 6);
    let (mut a, _) = args(&ctx, [7u8; 32], 1_000_000);
    let create_other =
        create_associated_token_account_idempotent(&operator.pubkey(), &a.recipient, &other_mint, &spl_token::ID);
    a.recipient_ata = get_associated_token_address(&a.recipient, &other_mint);
    let result = send(&mut ctx.svm, &[create_other, allocate_ix(&a)], &operator, &[]);
    assert!(result.is_err());
    assert!(ctx.svm.get_account(&allocation_pda(&a.intent_hash)).is_none());
}

#[test]
fn insufficient_inventory_fails() {
    let mut ctx = setup();
    let operator = ctx.operator.insecure_clone();
    let (a, create_ata) = args(&ctx, [8u8; 32], INVENTORY + 1);
    let result = send(&mut ctx.svm, &[create_ata, allocate_ix(&a)], &operator, &[]);
    assert_fails_with_log(result, "insufficient funds");
    // The failed transaction rolls back the PDA too, so the intent can still be paid later.
    assert!(ctx.svm.get_account(&allocation_pda(&a.intent_hash)).is_none());
}

#[test]
fn zero_amount_fails() {
    let mut ctx = setup();
    let operator = ctx.operator.insecure_clone();
    let (a, create_ata) = args(&ctx, [9u8; 32], 0);
    assert_anchor_error(
        send(&mut ctx.svm, &[create_ata, allocate_ix(&a)], &operator, &[]),
        AllocationError::InvalidAmount,
    );
}

#[test]
fn initialize_cannot_run_twice() {
    let mut ctx = setup();
    let admin = ctx.admin.insecure_clone();
    let result = send(
        &mut ctx.svm,
        &[initialize_ix(&admin.pubkey(), &Pubkey::new_unique(), &ctx.mint)],
        &admin,
        &[],
    );
    assert_fails_with_log(result, "already in use");
}

#[test]
fn only_admin_sets_operator() {
    let mut ctx = setup();
    let stranger = Keypair::new();
    ctx.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    let ix = |admin: Pubkey, operator: Pubkey| Instruction {
        program_id: allocation::ID,
        accounts: allocation::accounts::AdminOnly { admin, config: config_pda() }.to_account_metas(None),
        data: allocation::instruction::SetOperator { operator }.data(),
    };

    let failed = send(&mut ctx.svm, &[ix(stranger.pubkey(), stranger.pubkey())], &stranger, &[]).unwrap_err();
    assert_eq!(
        failed.err,
        TransactionError::InstructionError(0, InstructionError::Custom(ANCHOR_ERROR_OFFSET + AllocationError::Unauthorized as u32))
    );

    let new_operator = Pubkey::new_unique();
    let admin = ctx.admin.insecure_clone();
    send(&mut ctx.svm, &[ix(admin.pubkey(), new_operator)], &admin, &[]).unwrap();
    let account = ctx.svm.get_account(&config_pda()).unwrap();
    let config = allocation::Config::try_deserialize(&mut account.data.as_slice()).unwrap();
    assert_eq!(config.operator, new_operator);
}

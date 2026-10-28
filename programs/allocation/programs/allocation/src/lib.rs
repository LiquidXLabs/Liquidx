//! Liquidx allocation program.
//!
//! Pays a provider wallet out of Liquidx's USDC inventory, at most once per intent.
//! Exactly-once is structural: each payout `init`s a PDA seeded by the intent hash, so a second
//! `allocate` for the same intent fails in the runtime with "account already in use".
//!
//! Trust model (SOW 1): the program does not verify the Stellar reservation. The operator is
//! trusted to only call `allocate` after the matching `reserve` has been confirmed on Stellar.

use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked},
};

declare_id!("JAjkNqPZL7zdgYAz4yejiopPXZuuxehn9nEhbzHg4ai5");

pub const CONFIG_SEED: &[u8] = b"config";
pub const AUTHORITY_SEED: &[u8] = b"authority";
pub const INTENT_SEED: &[u8] = b"intent";

#[program]
pub mod allocation {
    use super::*;

    /// One-time setup. Also creates the inventory token account owned by `vault_authority`.
    pub fn initialize(ctx: Context<Initialize>, operator: Pubkey, expiry_margin: i64) -> Result<()> {
        require!(expiry_margin >= 0, AllocationError::InvalidConfig);
        let config = &mut ctx.accounts.config;
        config.admin = ctx.accounts.admin.key();
        config.operator = operator;
        config.mint = ctx.accounts.mint.key();
        config.expiry_margin = expiry_margin;
        config.bump = ctx.bumps.config;
        config.authority_bump = ctx.bumps.vault_authority;
        Ok(())
    }

    pub fn set_operator(ctx: Context<AdminOnly>, operator: Pubkey) -> Result<()> {
        ctx.accounts.config.operator = operator;
        Ok(())
    }

    /// Transfers `amount` (6-decimal units) from inventory to the recipient's ATA and records
    /// the allocation. Refused from `expiry - expiry_margin` onwards, so once the Stellar
    /// reservation can be released no payout can still be in flight.
    pub fn allocate(
        ctx: Context<Allocate>,
        intent_hash: [u8; 32],
        amount: u64,
        expiry: i64,
    ) -> Result<()> {
        require!(amount > 0, AllocationError::InvalidAmount);
        let config = &ctx.accounts.config;
        let now = Clock::get()?.unix_timestamp;
        require!(
            now < expiry.saturating_sub(config.expiry_margin),
            AllocationError::IntentExpired
        );

        let signer_seeds: &[&[&[u8]]] = &[&[AUTHORITY_SEED, &[config.authority_bump]]];
        token_interface::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                TransferChecked {
                    from: ctx.accounts.inventory.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.recipient_ata.to_account_info(),
                    authority: ctx.accounts.vault_authority.to_account_info(),
                },
                signer_seeds,
            ),
            amount,
            ctx.accounts.mint.decimals,
        )?;

        let slot = Clock::get()?.slot;
        let allocation = &mut ctx.accounts.allocation;
        allocation.intent_hash = intent_hash;
        allocation.recipient = ctx.accounts.recipient.key();
        allocation.amount = amount;
        allocation.expiry = expiry;
        allocation.slot = slot;
        allocation.bump = ctx.bumps.allocation;

        emit!(Allocated {
            intent_hash,
            recipient: allocation.recipient,
            amount,
            expiry,
            slot,
        });
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    /// CHECK: PDA used only as the inventory owner and CPI signer.
    #[account(seeds = [AUTHORITY_SEED], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        init,
        payer = admin,
        associated_token::mint = mint,
        associated_token::authority = vault_authority,
        associated_token::token_program = token_program,
    )]
    pub inventory: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ AllocationError::Unauthorized)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
#[instruction(intent_hash: [u8; 32])]
pub struct Allocate<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = operator @ AllocationError::Unauthorized,
        has_one = mint @ AllocationError::WrongMint,
    )]
    pub config: Account<'info, Config>,
    /// CHECK: PDA signer for the inventory account.
    #[account(seeds = [AUTHORITY_SEED], bump = config.authority_bump)]
    pub vault_authority: UncheckedAccount<'info>,
    pub mint: InterfaceAccount<'info, Mint>,
    #[account(
        mut,
        associated_token::mint = mint,
        associated_token::authority = vault_authority,
        associated_token::token_program = token_program,
    )]
    pub inventory: InterfaceAccount<'info, TokenAccount>,
    /// CHECK: provider wallet (the intent's `dest_wallet`); only used to derive its ATA.
    pub recipient: UncheckedAccount<'info>,
    #[account(
        mut,
        associated_token::mint = mint,
        associated_token::authority = recipient,
        associated_token::token_program = token_program,
    )]
    pub recipient_ata: InterfaceAccount<'info, TokenAccount>,
    #[account(
        init,
        payer = operator,
        space = 8 + Allocation::INIT_SPACE,
        seeds = [INTENT_SEED, intent_hash.as_ref()],
        bump,
    )]
    pub allocation: Account<'info, Allocation>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub operator: Pubkey,
    pub mint: Pubkey,
    pub expiry_margin: i64,
    pub bump: u8,
    pub authority_bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Allocation {
    pub intent_hash: [u8; 32],
    pub recipient: Pubkey,
    pub amount: u64,
    pub expiry: i64,
    pub slot: u64,
    pub bump: u8,
}

#[event]
pub struct Allocated {
    pub intent_hash: [u8; 32],
    pub recipient: Pubkey,
    pub amount: u64,
    pub expiry: i64,
    pub slot: u64,
}

#[error_code]
pub enum AllocationError {
    #[msg("Signer is not the configured operator or admin")]
    Unauthorized,
    #[msg("Mint does not match the configured mint")]
    WrongMint,
    #[msg("Intent is past expiry minus margin")]
    IntentExpired,
    #[msg("Amount must be positive")]
    InvalidAmount,
    #[msg("Invalid configuration")]
    InvalidConfig,
}

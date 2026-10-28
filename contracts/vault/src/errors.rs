use soroban_sdk::contracterror;

/// Contract error codes. Codes are part of the public interface and must never be renumbered.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotInitialized = 1,
    Paused = 2,
    Unauthorized = 3,
    InvalidSignature = 4,
    Expired = 5,
    ReservationExists = 6,
    ReservationNotFound = 7,
    InvalidStatus = 8,
    InsufficientAvailable = 9,
    WithdrawLocked = 10,
    WithdrawPending = 11,
    SignerMismatch = 12,
    InvalidAmount = 13,
    WrongVault = 14,
    TooEarly = 15,
    NoPendingWithdraw = 16,
    ExpiryTooFar = 17,
    InvalidConfig = 18,
}

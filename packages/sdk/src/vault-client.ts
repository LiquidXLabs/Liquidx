import {
  Account,
  Address,
  Contract,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';

import { Intent, intentToScVal } from './intent';
import { parseVaultError, Reservation, ReservationStatus, VaultBalance, VaultErrorName } from './vault';

/** The vault rejected a call with one of its `#[contracterror]` codes. */
export class VaultContractError extends Error {
  constructor(
    readonly code: number,
    readonly errorName: VaultErrorName,
    /** Set when the transaction reached the ledger and failed there. */
    readonly txHash?: string,
  ) {
    super(`vault error ${errorName} (#${code})${txHash ? ` in tx ${txHash}` : ''}`);
  }
}

/** A transaction failed for a reason other than a vault contract error. */
export class StellarTxError extends Error {
  constructor(
    message: string,
    readonly txHash?: string,
  ) {
    super(message);
  }
}

export interface SubmitResult {
  hash: string;
  returnValue?: xdr.ScVal;
}

/**
 * Signs whole transactions on behalf of `publicKey()`, e.g. a browser wallet. A `Keypair` can be
 * used wherever a `Signer` is accepted.
 */
export interface TxSigner {
  publicKey(): string;
  /** Returns the signed transaction envelope as base64 XDR. */
  signTransaction(txXdr: string, networkPassphrase: string): Promise<string>;
}

export type Signer = Keypair | TxSigner;

function isTxSigner(s: Signer): s is TxSigner {
  return typeof (s as TxSigner).signTransaction === 'function';
}

export interface VaultClientOptions {
  rpcUrl: string;
  networkPassphrase: string;
  contractId: string;
  /** Fee per operation in stroops before resource fees. */
  baseFee?: string;
  pollIntervalMs?: number;
  pollAttempts?: number;
}

/** Any well-formed account works as the source of a read-only simulation. */
const SIMULATION_SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

export class VaultClient {
  readonly server: rpc.Server;
  readonly contract: Contract;

  constructor(private readonly opts: VaultClientOptions) {
    this.server = new rpc.Server(opts.rpcUrl, { allowHttp: opts.rpcUrl.startsWith('http://') });
    this.contract = new Contract(opts.contractId);
  }

  get contractId(): string {
    return this.opts.contractId;
  }

  // ------------------------------------------------------------------ writes

  /**
   * `signerPubkey` is the ed25519 key that will sign this client's intents. It defaults to the
   * client's own key and must match the key registered at the first deposit.
   */
  deposit(client: Signer, amount: bigint, signerPubkey?: Uint8Array): Promise<SubmitResult> {
    const pubkey = signerPubkey ?? (isTxSigner(client) ? undefined : client.rawPublicKey());
    if (!pubkey) throw new Error('deposit needs signerPubkey when the client is an external signer');
    return this.invoke(client, 'deposit', [
      new Address(client.publicKey()).toScVal(),
      xdr.ScVal.scvBytes(Buffer.from(pubkey)),
      nativeToScVal(amount, { type: 'i128' }),
    ]);
  }

  reserve(operator: Keypair, intent: Intent, signature: Uint8Array): Promise<SubmitResult> {
    return this.invoke(operator, 'reserve', this.reserveArgs(intent, signature));
  }

  settle(operator: Keypair, intentHash: Uint8Array): Promise<SubmitResult> {
    return this.invoke(operator, 'settle', [xdr.ScVal.scvBytes(Buffer.from(intentHash))]);
  }

  release(caller: Keypair, intentHash: Uint8Array): Promise<SubmitResult> {
    return this.invoke(caller, 'release', [
      new Address(caller.publicKey()).toScVal(),
      xdr.ScVal.scvBytes(Buffer.from(intentHash)),
    ]);
  }

  requestWithdraw(client: Signer, amount: bigint): Promise<SubmitResult> {
    return this.invoke(client, 'request_withdraw', [
      new Address(client.publicKey()).toScVal(),
      nativeToScVal(amount, { type: 'i128' }),
    ]);
  }

  withdraw(client: Signer): Promise<SubmitResult> {
    return this.invoke(client, 'withdraw', [new Address(client.publicKey()).toScVal()]);
  }

  reserveArgs(intent: Intent, signature: Uint8Array): xdr.ScVal[] {
    return [intentToScVal(intent), xdr.ScVal.scvBytes(Buffer.from(signature))];
  }

  // ------------------------------------------------------------------ reads

  async getBalance(client: string): Promise<VaultBalance> {
    const v = (await this.read('get_balance', [new Address(client).toScVal()])) as {
      available: bigint;
      reserved: bigint;
    };
    return { available: BigInt(v.available), reserved: BigInt(v.reserved) };
  }

  async getReservation(intentHash: Uint8Array): Promise<Reservation | undefined> {
    const v = (await this.read('get_reservation', [xdr.ScVal.scvBytes(Buffer.from(intentHash))])) as
      | { client: string; total: bigint; fee: bigint; expiry: bigint; status: [ReservationStatus] }
      | undefined
      | null;
    if (v == null) return undefined;
    return {
      client: v.client,
      total: BigInt(v.total),
      fee: BigInt(v.fee),
      expiry: BigInt(v.expiry),
      status: v.status[0],
    };
  }

  async getSigner(client: string): Promise<Buffer | undefined> {
    const v = (await this.read('get_signer', [new Address(client).toScVal()])) as Buffer | null | undefined;
    return v == null ? undefined : Buffer.from(v);
  }

  async getPendingWithdraw(client: string): Promise<{ amount: bigint; unlockAt: bigint } | undefined> {
    const v = (await this.read('get_pending_withdraw', [new Address(client).toScVal()])) as
      | { amount: bigint; unlock_at: bigint }
      | null
      | undefined;
    return v == null ? undefined : { amount: BigInt(v.amount), unlockAt: BigInt(v.unlock_at) };
  }

  async getConfig(): Promise<{
    admin: string;
    operator: string;
    token: string;
    treasury: string;
    withdrawDelay: bigint;
    releaseGrace: bigint;
    maxIntentLifetime: bigint;
    paused: boolean;
  }> {
    const v = (await this.read('get_config', [])) as Record<string, unknown>;
    return {
      admin: v.admin as string,
      operator: v.operator as string,
      token: v.token as string,
      treasury: v.treasury as string,
      withdrawDelay: BigInt(v.withdraw_delay as bigint),
      releaseGrace: BigInt(v.release_grace as bigint),
      maxIntentLifetime: BigInt(v.max_intent_lifetime as bigint),
      paused: v.paused as boolean,
    };
  }

  /** Simulates a call and returns its decoded return value. Throws `VaultContractError` on failure. */
  async read(method: string, args: xdr.ScVal[]): Promise<unknown> {
    const tx = new TransactionBuilder(new Account(SIMULATION_SOURCE, '0'), {
      fee: this.opts.baseFee ?? '100',
      networkPassphrase: this.opts.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(30)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw this.toError(sim.error);
    const retval = sim.result?.retval;
    return retval ? scValToNative(retval) : undefined;
  }

  // ------------------------------------------------------------------ submission

  /** Simulates, signs with `signer` (also the tx source), submits and waits for the result. */
  async invoke(signer: Signer, method: string, args: xdr.ScVal[]): Promise<SubmitResult> {
    const account = await this.server.getAccount(signer.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: this.opts.baseFee ?? '1000',
      networkPassphrase: this.opts.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(60)
      .build();

    let prepared;
    try {
      prepared = await this.server.prepareTransaction(tx);
    } catch (e) {
      throw this.toError(String((e as Error)?.message ?? e));
    }
    if (!isTxSigner(signer)) {
      prepared.sign(signer);
      return this.submit(prepared);
    }
    const signedXdr = await signer.signTransaction(prepared.toXDR(), this.opts.networkPassphrase);
    return this.submit(TransactionBuilder.fromXDR(signedXdr, this.opts.networkPassphrase));
  }

  /**
   * Submits a call WITHOUT simulating it, with a hand-built footprint, so that a call the vault
   * rejects still lands on the ledger as a failed transaction. Used to produce on-chain evidence
   * of rejections (e.g. `WithdrawLocked`). The signer must be the address that `require_auth`s.
   */
  async forceSubmit(
    signer: Keypair,
    method: string,
    args: xdr.ScVal[],
    footprint: { readOnly: xdr.LedgerKey[]; readWrite?: xdr.LedgerKey[] },
  ): Promise<SubmitResult> {
    const account = await this.server.getAccount(signer.publicKey());
    const auth = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: this.contract.address().toScAddress(),
            functionName: method,
            args,
          }),
        ),
        subInvocations: [],
      }),
    });
    const resourceFee = 2_000_000;
    const sorobanData = new SorobanDataBuilder()
      .setFootprint(footprint.readOnly, footprint.readWrite ?? [])
      .setResources(10_000_000, 20_000, 2_000)
      .setResourceFee(resourceFee)
      .build();
    const tx = new TransactionBuilder(account, {
      fee: String(resourceFee + 1000),
      networkPassphrase: this.opts.networkPassphrase,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: this.opts.contractId,
          function: method,
          args,
          auth: [auth],
        }),
      )
      .setSorobanData(sorobanData)
      .setTimeout(60)
      .build();
    tx.sign(signer);
    return this.submit(tx);
  }

  // ------------------------------------------------------------------ ledger keys

  instanceKey(): xdr.LedgerKey {
    return xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: this.contract.address().toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
      }),
    );
  }

  async codeKey(): Promise<xdr.LedgerKey> {
    const { executable } = await this.server.getContractInstance(this.opts.contractId);
    if (executable.type !== 'contractExecutableWasm') throw new Error('vault is not a wasm contract');
    return xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: executable.wasmHash }));
  }

  /** Ledger key of a `DataKey` variant, e.g. `dataKey('Balance', addr)`. */
  dataKey(variant: string, arg: xdr.ScVal, durability: 'persistent' | 'temporary' = 'persistent'): xdr.LedgerKey {
    return xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: this.contract.address().toScAddress(),
        key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(variant), arg]),
        durability:
          durability === 'persistent'
            ? xdr.ContractDataDurability.persistent
            : xdr.ContractDataDurability.temporary,
      }),
    );
  }

  // ------------------------------------------------------------------ internals

  private async submit(tx: ReturnType<typeof TransactionBuilder.fromXDR>): Promise<SubmitResult> {
    const hash = Buffer.from(tx.hash()).toString('hex');
    const sent = await this.server.sendTransaction(tx);
    if (sent.status === 'ERROR') {
      throw new StellarTxError(`submission rejected: ${sent.errorResult?.toXDR('base64')}`, hash);
    }
    if (sent.status === 'TRY_AGAIN_LATER') {
      throw new StellarTxError('submission throttled (TRY_AGAIN_LATER)', hash);
    }

    const attempts = this.opts.pollAttempts ?? 60;
    for (let i = 0; i < attempts; i++) {
      const res = await this.server.getTransaction(hash);
      if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return { hash, returnValue: res.returnValue };
      }
      if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw this.failedTxError(res, hash);
      }
      await new Promise((r) => setTimeout(r, this.opts.pollIntervalMs ?? 1000));
    }
    throw new StellarTxError('timed out waiting for transaction', hash);
  }

  private failedTxError(res: rpc.Api.GetFailedTransactionResponse, hash: string): Error {
    const contractErr = findContractErrorInEvents(res);
    if (contractErr) return new VaultContractError(contractErr.code, contractErr.name, hash);
    return new StellarTxError('transaction failed on-chain', hash);
  }

  private toError(message: string): Error {
    const parsed = parseVaultError(message);
    return parsed ? new VaultContractError(parsed.code, parsed.name) : new StellarTxError(message);
  }
}

function contractErrorCode(v: xdr.ScVal): number | undefined {
  if (v.type === 'scvError' && v.value.type === 'sceContract') return v.value.contractCode;
  if (v.type === 'scvVec') {
    for (const item of v.value ?? []) {
      const code = contractErrorCode(item);
      if (code !== undefined) return code;
    }
  }
  return undefined;
}

/** Looks for an `ScError::Contract` anywhere in the diagnostic events of a failed tx. */
function findContractErrorInEvents(res: rpc.Api.GetFailedTransactionResponse) {
  for (const ev of res.diagnosticEventsXdr ?? []) {
    const { v0 } = ev.event.body;
    for (const v of [...v0.topics, v0.data]) {
      const code = contractErrorCode(v);
      if (code !== undefined) {
        const parsed = parseVaultError(`Error(Contract, #${code})`);
        if (parsed) return parsed;
      }
    }
  }
  return undefined;
}

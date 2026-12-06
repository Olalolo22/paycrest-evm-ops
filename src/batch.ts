import {
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  isAddress,
  isHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { BATCH_CALL_AND_SPONSOR_ABI, ERC20_ABI } from "./abi.js";
import { BATCH_CALL_AND_SPONSOR_NONCE_SLOT, resolveChainConfig } from "./constants.js";
import { createGatewayPublicClient, type GatewayClientOptions } from "./gateway.js";

export interface BatchCall {
  readonly to: Address;
  readonly value: bigint;
  readonly data: Hex;
}

export interface Eip7702DelegationStatus {
  readonly account: Address;
  readonly isDelegated: boolean;
  readonly delegateAddress: Address | null;
  readonly codeByteLength: number;
  readonly batchNonce: bigint;
}

export const BATCH_EIP712_TYPES = {
  Call: [
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "data", type: "bytes" },
  ],
  Execute: [
    { name: "calls", type: "Call[]" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;

/**
 * Inspects an EOA's live bytecode for an EIP-7702 delegation designator (`0xef0100<20 bytes>`)
 * and reads its ERC-7201 BatchCallAndSponsor nonce slot.
 */
export async function inspectEip7702Delegation(
  chainKey: string,
  account: string,
  opts: GatewayClientOptions = {},
): Promise<Eip7702DelegationStatus> {
  if (!isAddress(account)) {
    throw new Error(`Invalid account address: "${account}"`);
  }
  const checksumAccount = getAddress(account);
  const { client } = createGatewayPublicClient(chainKey, opts);
  const [code, rawNonce] = await Promise.all([
    client.getCode({ address: checksumAccount }),
    client.getStorageAt({
      address: checksumAccount,
      slot: BATCH_CALL_AND_SPONSOR_NONCE_SLOT,
    }),
  ]);

  const hexCode = (code ?? "0x").toLowerCase();
  const codeByteLength = Math.max(0, (hexCode.length - 2) / 2);
  let delegateAddress: Address | null = null;

  // EIP-7702 delegation designator is exactly 23 bytes: 0xef0100 || 20-byte target address.
  if (hexCode.startsWith("0xef0100") && hexCode.length === 48) {
    delegateAddress = getAddress(`0x${hexCode.slice(8, 48)}`);
  }

  return {
    account: checksumAccount,
    isDelegated: delegateAddress !== null,
    delegateAddress,
    codeByteLength,
    batchNonce: rawNonce ? BigInt(rawNonce) : 0n,
  };
}

/** Builds EIP-712 typed data for Paycrest's `BatchCallAndSponsor` delegate. */
export function buildBatchTypedData(params: {
  readonly chainId: number;
  readonly account: Address;
  readonly calls: readonly BatchCall[];
  readonly nonce: bigint;
  readonly deadline: bigint;
}) {
  if (params.chainId <= 0) throw new Error("chainId must be > 0");
  if (params.nonce < 0n) throw new Error("nonce must be >= 0");
  if (params.deadline <= 0n) throw new Error("deadline must be > 0");

  return {
    domain: {
      name: "BatchCallAndSponsor",
      version: "1",
      chainId: BigInt(params.chainId),
      verifyingContract: getAddress(params.account),
    },
    types: BATCH_EIP712_TYPES,
    primaryType: "Execute" as const,
    message: {
      calls: params.calls.map((c) => ({
        to: getAddress(c.to),
        value: c.value,
        data: c.data,
      })),
      nonce: params.nonce,
      deadline: params.deadline,
    },
  };
}

/** Builds atomic ERC-20 `transfer(to, amount)` calls for batch payroll / treasury payouts. */
export function buildErc20TransferBatch(
  tokenAddress: Address,
  transfers: readonly { readonly to: Address; readonly amount: bigint }[],
): BatchCall[] {
  const token = getAddress(tokenAddress);
  return transfers.map((item) => {
    if (item.amount <= 0n) {
      throw new Error(`Transfer amount for ${item.to} must be > 0`);
    }
    return {
      to: token,
      value: 0n,
      data: encodeFunctionData({
        abi: ERC20_ABI,
        functionName: "transfer",
        args: [getAddress(item.to), item.amount],
      }),
    };
  });
}

/** Signs a `BatchCallAndSponsor` EIP-712 batch (pass `calls: []` to cancel the current nonce). */
export async function signBatchExecution(params: {
  readonly privateKey: Hex;
  readonly chainId: number;
  readonly calls: readonly BatchCall[];
  readonly nonce: bigint;
  readonly deadline: bigint;
}): Promise<{ readonly account: Address; readonly signature: Hex }> {
  if (!isHex(params.privateKey) || params.privateKey.length !== 66) {
    throw new Error("privateKey must be a 32-byte 0x-prefixed hex key");
  }
  const signer = privateKeyToAccount(params.privateKey);
  const typedData = buildBatchTypedData({
    chainId: params.chainId,
    account: signer.address,
    calls: params.calls,
    nonce: params.nonce,
    deadline: params.deadline,
  });
  const signature = await signer.signTypedData(typedData);
  return { account: signer.address, signature };
}

/** Simulates a signed `BatchCallAndSponsor.execute` call via `eth_call`. */
export async function simulateBatchExecution(params: {
  readonly publicClient: PublicClient;
  readonly account: Address;
  readonly calls: readonly BatchCall[];
  readonly deadline: bigint;
  readonly signature: Hex;
  readonly sponsorAddress?: Address;
}): Promise<{ readonly ok: true; readonly totalValue: bigint }> {
  const totalValue = params.calls.reduce((sum, c) => sum + c.value, 0n);
  await params.publicClient.simulateContract({
    address: getAddress(params.account),
    abi: BATCH_CALL_AND_SPONSOR_ABI,
    functionName: "execute",
    args: [params.calls, params.deadline, params.signature],
    value: totalValue,
    account: params.sponsorAddress ? getAddress(params.sponsorAddress) : getAddress(params.account),
  });
  return { ok: true, totalValue };
}

/** Broadcasts a signed `BatchCallAndSponsor.execute` transaction from a sponsor (or self). */
export async function broadcastBatchExecution(params: {
  readonly chainKey: string;
  readonly rpcUrl?: string;
  readonly sponsorPrivateKey: Hex;
  readonly account: Address;
  readonly calls: readonly BatchCall[];
  readonly deadline: bigint;
  readonly signature: Hex;
}): Promise<{ readonly txHash: Hex; readonly status: "success" | "reverted" }> {
  const config = resolveChainConfig(params.chainKey);
  const { client: publicClient, rpcUrl } = createGatewayPublicClient(config, {
    rpcUrl: params.rpcUrl,
  });
  const sponsor = privateKeyToAccount(params.sponsorPrivateKey);
  const totalValue = params.calls.reduce((sum, c) => sum + c.value, 0n);

  // Refuse to sign if a custom --rpc points at a different chain than requested.
  const rpcChainId = await publicClient.getChainId();
  if (rpcChainId !== config.chainId) {
    throw new Error(
      `RPC chainId ${rpcChainId} does not match ${params.chainKey} (${config.chainId}); refusing to broadcast`,
    );
  }

  // Simulate from the sponsor's address first so a revert costs no gas.
  await simulateBatchExecution({
    publicClient,
    account: params.account,
    calls: params.calls,
    deadline: params.deadline,
    signature: params.signature,
    sponsorAddress: sponsor.address,
  });

  const walletClient = createWalletClient({
    account: sponsor,
    transport: http(rpcUrl),
  });

  const data = encodeFunctionData({
    abi: BATCH_CALL_AND_SPONSOR_ABI,
    functionName: "execute",
    args: [params.calls, params.deadline, params.signature],
  });

  const txHash = await walletClient.sendTransaction({
    account: sponsor,
    chain: null,
    to: getAddress(params.account),
    data,
    value: totalValue,
  });

  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  return {
    txHash,
    status: receipt.status === "success" ? "success" : "reverted",
  };
}

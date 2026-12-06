import {
  createPublicClient,
  decodeEventLog,
  getAddress,
  http,
  isAddress,
  isHex,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { ERC20_ABI, GATEWAY_ABI } from "./abi.js";
import {
  DEFAULT_MAX_BPS,
  EIP1967_ADMIN_SLOT,
  EIP1967_IMPLEMENTATION_SLOT,
  GATEWAY_STORAGE_SLOTS,
  resolveChainConfig,
  type PaycrestEvmChainConfig,
} from "./constants.js";
import {
  computeNonceStorageSlot,
  computeOrderId,
  computeSettleInOrderKey,
  formatBaseUnits,
} from "./math.js";

export interface GatewayClientOptions {
  readonly rpcUrl?: string;
  readonly timeoutMs?: number;
}

export interface TokenGatewayStatus {
  readonly symbol: string;
  readonly address: Address;
  readonly decimals: number;
  readonly baseCurrency: string;
  readonly supported: boolean;
  readonly providerToTreasuryBps: bigint;
  readonly senderToTreasuryBps: bigint;
  readonly gatewayBalance: bigint;
  readonly gatewayBalanceFormatted: string;
}

export interface GatewayInspection {
  readonly chainKey: string;
  readonly chainName: string;
  readonly chainId: number;
  readonly rpcUrl: string;
  readonly blockNumber: bigint;
  readonly proxy: Address;
  readonly implementation: Address;
  readonly expectedImplementation: Address;
  readonly implementationMatchesExpected: boolean;
  readonly proxyAdmin: Address;
  readonly expectedProxyAdmin: Address;
  readonly proxyAdminMatchesExpected: boolean;
  readonly owner: Address;
  readonly pendingOwner: Address;
  readonly paused: boolean;
  readonly aggregator: Address;
  readonly treasuryAddress: Address;
  readonly maxBps: bigint;
  readonly tokens: readonly TokenGatewayStatus[];
}

export interface DecodedOrderInfo {
  readonly orderId: Hex;
  readonly storageKey: Hex;
  readonly namespace: "offramp" | "onramp_settle_in" | "not_found";
  readonly status: "open" | "fulfilled" | "refunded" | "not_found";
  readonly sender: Address;
  readonly token: Address;
  readonly senderFeeRecipient: Address;
  readonly senderFee: bigint;
  readonly protocolFee: bigint;
  readonly isFulfilled: boolean;
  readonly isRefunded: boolean;
  readonly refundAddress: Address;
  readonly currentBps: bigint;
  readonly storedAmount: bigint;
  /** Effective remaining escrowed principal (0 when already fulfilled or refunded). */
  readonly effectiveRemainingAmount: bigint;
}

export interface PredictedOrderId {
  readonly chainKey: string;
  readonly chainId: number;
  readonly sender: Address;
  readonly currentNonce: bigint;
  readonly nextNonce: bigint;
  readonly nextOrderId: Hex;
}

export interface GatewayAuditFinding {
  readonly severity: "info" | "warn" | "critical";
  readonly code: string;
  readonly message: string;
}

export interface RecentOrderSummary {
  readonly orderId: Hex;
  readonly token: Address;
  readonly status: "open" | "fulfilled" | "refunded" | "not_found";
  readonly remainingPrincipal: bigint;
  readonly senderFee: bigint;
  readonly blockNumber: bigint;
}

export interface TokenEscrowReconciliation {
  readonly symbol: string;
  readonly address: Address;
  readonly decimals: number;
  readonly gatewayBalance: bigint;
  readonly gatewayBalanceFormatted: string;
  readonly recentOpenOrderCount: number;
  readonly recentOpenObligation: bigint;
  readonly recentOpenObligationFormatted: string;
  readonly coversRecentOpenObligations: boolean;
}

export interface GatewayAuditReport {
  readonly inspection: GatewayInspection;
  readonly scannedFromBlock: bigint;
  readonly scannedToBlock: bigint;
  readonly logScanStatus: "ok" | "partial";
  readonly logScanNote?: string;
  readonly eventCounts: {
    readonly orderCreated: number;
    readonly settleOut: number;
    readonly orderRefunded: number;
    readonly settleIn: number;
  };
  readonly recentOpenOrders: readonly RecentOrderSummary[];
  readonly tokenReconciliation: readonly TokenEscrowReconciliation[];
  readonly findings: readonly GatewayAuditFinding[];
}

export function extractAddressFromSlot(slotValue: Hex | undefined): Address {
  if (!slotValue || !isHex(slotValue) || slotValue.length < 42) {
    return zeroAddress;
  }
  const normalized = slotValue.slice(2).padStart(64, "0");
  return getAddress(`0x${normalized.slice(24, 64)}`);
}

/**
 * Extracts `treasuryAddress` from GatewaySettingManager slot 152 where it is packed
 * starting at byte offset 8 (bits 64..223) after an 8-byte uint64 field.
 */
export function extractTreasuryFromPackedSlot(slotValue: Hex | undefined): Address {
  if (!slotValue || !isHex(slotValue)) return zeroAddress;
  const word = BigInt(slotValue);
  const masked = (word >> 64n) & ((1n << 160n) - 1n);
  return getAddress(`0x${masked.toString(16).padStart(40, "0")}`);
}

export function createGatewayPublicClient(
  chainKeyOrConfig: string | PaycrestEvmChainConfig,
  opts: GatewayClientOptions = {},
): { readonly config: PaycrestEvmChainConfig; readonly client: PublicClient; readonly rpcUrl: string } {
  const config =
    typeof chainKeyOrConfig === "string" ? resolveChainConfig(chainKeyOrConfig) : chainKeyOrConfig;
  const rpcUrl = opts.rpcUrl?.trim() || config.defaultRpcUrl;
  const client = createPublicClient({
    transport: http(rpcUrl, {
      timeout: opts.timeoutMs ?? 15_000,
      retryCount: 1,
    }),
  });
  return { config, client, rpcUrl };
}

export async function inspectGateway(
  chainKey: string,
  opts: GatewayClientOptions = {},
): Promise<GatewayInspection> {
  const { config, client, rpcUrl } = createGatewayPublicClient(chainKey, opts);
  const proxy = config.gatewayProxy;

  const [
    blockNumber,
    implRaw,
    adminRaw,
    owner,
    pendingOwner,
    paused,
    aggregator,
    maxBpsRaw,
    treasurySlotRaw,
  ] = await Promise.all([
    client.getBlockNumber(),
    client.getStorageAt({ address: proxy, slot: EIP1967_IMPLEMENTATION_SLOT }),
    client.getStorageAt({ address: proxy, slot: EIP1967_ADMIN_SLOT }),
    client.readContract({ address: proxy, abi: GATEWAY_ABI, functionName: "owner" }),
    client.readContract({ address: proxy, abi: GATEWAY_ABI, functionName: "pendingOwner" }),
    client.readContract({ address: proxy, abi: GATEWAY_ABI, functionName: "paused" }),
    client.readContract({ address: proxy, abi: GATEWAY_ABI, functionName: "getAggregator" }),
    client.getStorageAt({ address: proxy, slot: toHex(GATEWAY_STORAGE_SLOTS.maxBps, { size: 32 }) }),
    client.getStorageAt({
      address: proxy,
      slot: toHex(GATEWAY_STORAGE_SLOTS.treasurySlot, { size: 32 }),
    }),
  ]);

  const implementation = extractAddressFromSlot(implRaw);
  const proxyAdmin = extractAddressFromSlot(adminRaw);
  const maxBps = maxBpsRaw ? BigInt(maxBpsRaw) : DEFAULT_MAX_BPS;
  const treasuryAddress = extractTreasuryFromPackedSlot(treasurySlotRaw);

  const tokens: TokenGatewayStatus[] = await Promise.all(
    config.tokens.map(async (tok) => {
      const [supported, feeSettings, balance] = await Promise.all([
        client.readContract({
          address: proxy,
          abi: GATEWAY_ABI,
          functionName: "isTokenSupported",
          args: [tok.address],
        }),
        client.readContract({
          address: proxy,
          abi: GATEWAY_ABI,
          functionName: "getTokenFeeSettings",
          args: [tok.address],
        }),
        client.readContract({
          address: tok.address,
          abi: ERC20_ABI,
          functionName: "balanceOf",
          args: [proxy],
        }),
      ]);

      return {
        symbol: tok.symbol,
        address: tok.address,
        decimals: tok.decimals,
        baseCurrency: tok.baseCurrency,
        supported,
        providerToTreasuryBps: feeSettings.providerToTreasury,
        senderToTreasuryBps: feeSettings.senderToTreasury,
        gatewayBalance: balance,
        gatewayBalanceFormatted: formatBaseUnits(balance, tok.decimals),
      };
    }),
  );

  return {
    chainKey: config.key,
    chainName: config.name,
    chainId: config.chainId,
    rpcUrl,
    blockNumber,
    proxy,
    implementation,
    expectedImplementation: config.expectedImplementation,
    implementationMatchesExpected:
      implementation.toLowerCase() === config.expectedImplementation.toLowerCase(),
    proxyAdmin,
    expectedProxyAdmin: config.expectedProxyAdmin,
    proxyAdminMatchesExpected:
      proxyAdmin.toLowerCase() === config.expectedProxyAdmin.toLowerCase(),
    owner: getAddress(owner),
    pendingOwner: getAddress(pendingOwner),
    paused,
    aggregator: getAddress(aggregator),
    treasuryAddress,
    maxBps,
    tokens,
  };
}

function classifyOrderStatus(info: {
  sender: Address;
  isFulfilled: boolean;
  isRefunded: boolean;
}): "open" | "fulfilled" | "refunded" | "not_found" {
  if (info.sender === zeroAddress) return "not_found";
  if (info.isRefunded) return "refunded";
  if (info.isFulfilled) return "fulfilled";
  return "open";
}

export async function inspectOrder(
  chainKey: string,
  orderId: Hex,
  opts: GatewayClientOptions = {},
): Promise<DecodedOrderInfo> {
  if (!isHex(orderId) || orderId.length !== 66) {
    throw new Error(`orderId must be a 32-byte 0x-prefixed hex string (got "${orderId}")`);
  }
  const { config, client } = createGatewayPublicClient(chainKey, opts);
  const settleInKey = computeSettleInOrderKey(orderId);

  const [rawInfo, settleInInfo] = await Promise.all([
    client.readContract({
      address: config.gatewayProxy,
      abi: GATEWAY_ABI,
      functionName: "getOrderInfo",
      args: [orderId],
    }),
    client.readContract({
      address: config.gatewayProxy,
      abi: GATEWAY_ABI,
      functionName: "getOrderInfo",
      args: [settleInKey],
    }),
  ]);

  const rawExists = rawInfo.sender !== zeroAddress;
  const settleInExists = settleInInfo.sender !== zeroAddress;
  const chosen = rawExists ? rawInfo : settleInExists ? settleInInfo : rawInfo;
  const namespace: DecodedOrderInfo["namespace"] = rawExists
    ? "offramp"
    : settleInExists
      ? "onramp_settle_in"
      : "not_found";
  const storageKey = rawExists ? orderId : settleInExists ? settleInKey : orderId;
  const status = classifyOrderStatus(chosen);

  return {
    orderId,
    storageKey,
    namespace,
    status,
    sender: getAddress(chosen.sender),
    token: getAddress(chosen.token),
    senderFeeRecipient: getAddress(chosen.senderFeeRecipient),
    senderFee: chosen.senderFee,
    protocolFee: chosen.protocolFee,
    isFulfilled: chosen.isFulfilled,
    isRefunded: chosen.isRefunded,
    refundAddress: getAddress(chosen.refundAddress),
    currentBps: chosen.currentBPS,
    storedAmount: chosen.amount,
    effectiveRemainingAmount: status === "open" ? chosen.amount : 0n,
  };
}

export async function predictNextOrderId(
  chainKey: string,
  sender: string,
  opts: GatewayClientOptions & { readonly nonceOverride?: bigint } = {},
): Promise<PredictedOrderId> {
  if (!isAddress(sender)) {
    throw new Error(`Invalid EVM sender address: "${sender}"`);
  }
  const checksumSender = getAddress(sender);
  const { config, client } = createGatewayPublicClient(chainKey, opts);
  const slot = computeNonceStorageSlot(checksumSender, GATEWAY_STORAGE_SLOTS.nonceMappingSlot);
  const rawNonce = await client.getStorageAt({ address: config.gatewayProxy, slot });
  const currentNonce = rawNonce ? BigInt(rawNonce) : 0n;
  const nextNonce = opts.nonceOverride ?? currentNonce + 1n;
  const nextOrderId = computeOrderId(checksumSender, nextNonce, BigInt(config.chainId));

  return {
    chainKey: config.key,
    chainId: config.chainId,
    sender: checksumSender,
    currentNonce,
    nextNonce,
    nextOrderId,
  };
}

async function fetchLogsChunked(
  client: PublicClient,
  proxy: Address,
  fromBlock: bigint,
  toBlock: bigint,
  chunkSize: bigint,
) {
  const created: Array<{ orderId: Hex; token: Address; blockNumber: bigint }> = [];
  let settleOutCount = 0;
  let refundedCount = 0;
  let settleInCount = 0;
  let partial = false;
  let note: string | undefined;

  for (let start = fromBlock; start <= toBlock; start += chunkSize) {
    const end = start + chunkSize - 1n > toBlock ? toBlock : start + chunkSize - 1n;
    try {
      const rawLogs = await client.getLogs({
        address: proxy,
        fromBlock: start,
        toBlock: end,
      });

      for (const log of rawLogs) {
        try {
          const decoded = decodeEventLog({
            abi: GATEWAY_ABI,
            data: log.data,
            topics: log.topics,
          });
          if (decoded.eventName === "OrderCreated") {
            const { orderId, token } = decoded.args;
            if (orderId && token) {
              created.push({
                orderId,
                token: getAddress(token),
                blockNumber: log.blockNumber ?? end,
              });
            }
          } else if (decoded.eventName === "SettleOut") {
            settleOutCount++;
          } else if (decoded.eventName === "OrderRefunded") {
            refundedCount++;
          } else if (decoded.eventName === "SettleIn") {
            settleInCount++;
          }
        } catch {
          // Ignore non-order admin/proxy logs emitted by the same proxy address.
        }
      }
    } catch (err) {
      partial = true;
      note =
        err instanceof Error
          ? `RPC log query limited on blocks ${start}-${end}: ${err.message}`
          : "RPC log query partially failed";
      break;
    }
  }

  return { created, settleOutCount, refundedCount, settleInCount, partial, note };
}

export async function auditGateway(
  chainKey: string,
  opts: GatewayClientOptions & { readonly blocks?: bigint; readonly chunkSize?: bigint } = {},
): Promise<GatewayAuditReport> {
  const inspection = await inspectGateway(chainKey, opts);
  const { client } = createGatewayPublicClient(chainKey, opts);
  const blocks = opts.blocks ?? 2_000n;
  const chunkSize = opts.chunkSize ?? 1_000n;
  const scannedToBlock = inspection.blockNumber;
  const scannedFromBlock = scannedToBlock > blocks ? scannedToBlock - blocks : 0n;

  const scan = await fetchLogsChunked(
    client,
    inspection.proxy,
    scannedFromBlock,
    scannedToBlock,
    chunkSize,
  );

  // Deduplicate created orderIds and inspect current on-chain status (capped to 100 recent orders).
  const seenIds = new Set<string>();
  const uniqueCreated = scan.created.filter((item) => {
    const key = item.orderId.toLowerCase();
    if (seenIds.has(key)) return false;
    seenIds.add(key);
    return true;
  });

  const recentOpenOrders: RecentOrderSummary[] = [];
  const sample = uniqueCreated.slice(-100);
  const statuses = await Promise.all(
    sample.map(async (entry) => {
      const info = await client.readContract({
        address: inspection.proxy,
        abi: GATEWAY_ABI,
        functionName: "getOrderInfo",
        args: [entry.orderId],
      });
      return { entry, info };
    }),
  );

  for (const { entry, info } of statuses) {
    const status = classifyOrderStatus(info);
    if (status === "open") {
      recentOpenOrders.push({
        orderId: entry.orderId,
        token: getAddress(info.token),
        status,
        remainingPrincipal: info.amount,
        senderFee: info.senderFee,
        blockNumber: entry.blockNumber,
      });
    }
  }

  const tokenReconciliation: TokenEscrowReconciliation[] = inspection.tokens.map((tok) => {
    const openForToken = recentOpenOrders.filter(
      (o) => o.token.toLowerCase() === tok.address.toLowerCase(),
    );
    const obligation = openForToken.reduce(
      (sum, o) => sum + o.remainingPrincipal + o.senderFee,
      0n,
    );
    return {
      symbol: tok.symbol,
      address: tok.address,
      decimals: tok.decimals,
      gatewayBalance: tok.gatewayBalance,
      gatewayBalanceFormatted: tok.gatewayBalanceFormatted,
      recentOpenOrderCount: openForToken.length,
      recentOpenObligation: obligation,
      recentOpenObligationFormatted: formatBaseUnits(obligation, tok.decimals),
      coversRecentOpenObligations: tok.gatewayBalance >= obligation,
    };
  });

  const findings: GatewayAuditFinding[] = [];
  if (inspection.paused) {
    findings.push({
      severity: "warn",
      code: "GATEWAY_PAUSED",
      message: `${inspection.chainName} Gateway is currently paused.`,
    });
  }
  if (!inspection.implementationMatchesExpected) {
    findings.push({
      severity: "info",
      code: "IMPLEMENTATION_CHANGED",
      message: `Live EIP-1967 implementation (${inspection.implementation}) differs from registry (${inspection.expectedImplementation}) — verify recent upgrade.`,
    });
  }
  if (inspection.pendingOwner !== zeroAddress) {
    findings.push({
      severity: "warn",
      code: "PENDING_OWNER_SET",
      message: `Two-step ownership transfer is pending acceptance by ${inspection.pendingOwner}.`,
    });
  }
  if (inspection.treasuryAddress === zeroAddress) {
    findings.push({
      severity: "critical",
      code: "TREASURY_UNSET",
      message: "Treasury address in storage slot 152 is zero.",
    });
  }
  if (inspection.aggregator === zeroAddress) {
    findings.push({
      severity: "critical",
      code: "AGGREGATOR_UNSET",
      message: "Aggregator address is zero.",
    });
  }
  for (const rec of tokenReconciliation) {
    if (!rec.coversRecentOpenObligations) {
      findings.push({
        severity: "critical",
        code: "ESCROW_SHORTFALL",
        message: `${rec.symbol} Gateway balance (${rec.gatewayBalanceFormatted}) is below recent open obligations (${rec.recentOpenObligationFormatted}).`,
      });
    }
  }
  if (findings.length === 0) {
    findings.push({
      severity: "info",
      code: "HEALTHY",
      message: `${inspection.chainName} Gateway proxy, implementation, roles, and sampled escrow balances look healthy.`,
    });
  }

  return {
    inspection,
    scannedFromBlock,
    scannedToBlock,
    logScanStatus: scan.partial ? "partial" : "ok",
    logScanNote: scan.note,
    eventCounts: {
      orderCreated: scan.created.length,
      settleOut: scan.settleOutCount,
      orderRefunded: scan.refundedCount,
      settleIn: scan.settleInCount,
    },
    recentOpenOrders,
    tokenReconciliation,
    findings,
  };
}

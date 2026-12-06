import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";
import { DEFAULT_MAX_BPS } from "./constants.js";

const DECIMAL_RE = /^(?:0|[1-9]\d*)(?:\.(\d+))?$/;

/**
 * Strictly parses a non-negative decimal string into integer base units.
 * Rejects scientific notation, negative values, and excess fractional precision.
 */
export function parseDecimalToBaseUnits(value: string, decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    throw new Error(`Invalid decimals: ${decimals}`);
  }
  const trimmed = value.trim();
  const match = DECIMAL_RE.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid non-negative decimal amount: "${value}"`);
  }
  const fracPart = match[1] ?? "";
  if (fracPart.length > decimals) {
    throw new Error(
      `Amount "${value}" exceeds token precision of ${decimals} decimal places`,
    );
  }
  const intPart = trimmed.includes(".") ? trimmed.slice(0, trimmed.indexOf(".")) : trimmed;
  const paddedFrac = fracPart.padEnd(decimals, "0");
  return BigInt(intPart + paddedFrac);
}

/** Formats integer base units to a normalized decimal string without floating-point error. */
export function formatBaseUnits(amount: bigint, decimals: number): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    throw new Error(`Invalid decimals: ${decimals}`);
  }
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  if (decimals === 0) return (negative ? "-" : "") + abs.toString();

  const raw = abs.toString().padStart(decimals + 1, "0");
  const intPart = raw.slice(0, raw.length - decimals);
  const fracPart = raw.slice(raw.length - decimals).replace(/0+$/, "");
  const formatted = fracPart.length > 0 ? `${intPart}.${fracPart}` : intPart;
  return negative ? `-${formatted}` : formatted;
}

/** Deterministic Gateway off-ramp orderId = keccak256(abi.encode(sender, nonce, chainId)). */
export function computeOrderId(sender: Address, nonce: bigint, chainId: bigint): Hex {
  if (nonce < 0n || chainId <= 0n) {
    throw new Error("nonce must be >= 0 and chainId must be > 0");
  }
  return keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "uint256" }, { type: "uint256" }],
      [sender, nonce, chainId],
    ),
  );
}

/** Domain-separated Gateway on-ramp storage key = keccak256(abi.encode("SETTLE_IN", orderId)). */
export function computeSettleInOrderKey(orderId: Hex): Hex {
  return keccak256(
    encodeAbiParameters([{ type: "string" }, { type: "bytes32" }], ["SETTLE_IN", orderId]),
  );
}

/** Computes the exact EVM storage slot for mapping(address => uint256) _nonce at slot 256. */
export function computeNonceStorageSlot(sender: Address, mappingSlot: bigint = 256n): Hex {
  return keccak256(
    encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [sender, mappingSlot]),
  );
}

export interface FeeSimulationInput {
  readonly amount: bigint;
  readonly senderFee: bigint;
  readonly providerToTreasuryBps: bigint;
  readonly senderToTreasuryBps: bigint;
  readonly rebateBps?: bigint;
  readonly maxBps?: bigint;
}

export interface FeeSimulationResult {
  readonly direction: "offramp" | "onramp";
  readonly totalDepositRequired: bigint;
  readonly grossProtocolFee: bigint;
  readonly rebateAmount: bigint;
  readonly netTreasuryProtocolFee: bigint;
  readonly senderFeeToTreasury: bigint;
  readonly senderFeeToRecipient: bigint;
  readonly totalToTreasury: bigint;
  readonly netRecipientPayout: bigint;
}

function validateFeeInputs(input: FeeSimulationInput): { maxBps: bigint; rebateBps: bigint } {
  const maxBps = input.maxBps ?? DEFAULT_MAX_BPS;
  const rebateBps = input.rebateBps ?? 0n;
  if (input.amount <= 0n) throw new Error("amount must be > 0");
  if (input.senderFee < 0n) throw new Error("senderFee must be >= 0");
  if (maxBps <= 0n) throw new Error("maxBps must be > 0");
  if (input.providerToTreasuryBps < 0n || input.providerToTreasuryBps > maxBps) {
    throw new Error("providerToTreasuryBps out of range");
  }
  if (input.senderToTreasuryBps < 0n || input.senderToTreasuryBps > maxBps) {
    throw new Error("senderToTreasuryBps out of range");
  }
  if (rebateBps < 0n || rebateBps > maxBps) {
    throw new Error("rebateBps out of range");
  }
  return { maxBps, rebateBps };
}

/**
 * Exact integer-floored fee breakdown for an off-ramp order (`createOrder` + full `settleOut`).
 */
export function simulateOfframpFees(input: FeeSimulationInput): FeeSimulationResult {
  const { maxBps, rebateBps } = validateFeeInputs(input);
  const totalDepositRequired = input.amount + input.senderFee;

  const grossProtocolFee =
    input.providerToTreasuryBps > 0n
      ? (input.amount * input.providerToTreasuryBps) / maxBps
      : 0n;
  const rebateAmount =
    grossProtocolFee > 0n && rebateBps > 0n ? (grossProtocolFee * rebateBps) / maxBps : 0n;
  const netTreasuryProtocolFee = grossProtocolFee - rebateAmount;

  const senderFeeToTreasury =
    input.senderFee > 0n && input.senderToTreasuryBps > 0n
      ? (input.senderFee * input.senderToTreasuryBps) / maxBps
      : 0n;
  const senderFeeToRecipient = input.senderFee - senderFeeToTreasury;

  const netRecipientPayout = input.amount - grossProtocolFee + rebateAmount;
  const totalToTreasury = netTreasuryProtocolFee + senderFeeToTreasury;

  return {
    direction: "offramp",
    totalDepositRequired,
    grossProtocolFee,
    rebateAmount,
    netTreasuryProtocolFee,
    senderFeeToTreasury,
    senderFeeToRecipient,
    totalToTreasury,
    netRecipientPayout,
  };
}

/**
 * Exact integer-floored fee breakdown for an on-ramp settlement (`settleIn`).
 */
export function simulateOnrampFees(input: FeeSimulationInput): FeeSimulationResult {
  const { maxBps, rebateBps } = validateFeeInputs(input);
  const totalDepositRequired = input.amount + input.senderFee;

  const grossProtocolFee =
    input.providerToTreasuryBps > 0n
      ? (input.amount * input.providerToTreasuryBps) / maxBps
      : 0n;
  const rebateAmount =
    grossProtocolFee > 0n && rebateBps > 0n ? (grossProtocolFee * rebateBps) / maxBps : 0n;
  const netTreasuryProtocolFee = grossProtocolFee - rebateAmount;

  const senderFeeToTreasury =
    input.senderFee > 0n && input.senderToTreasuryBps > 0n
      ? (input.senderFee * input.senderToTreasuryBps) / maxBps
      : 0n;
  const senderFeeToRecipient = input.senderFee - senderFeeToTreasury;

  // On-ramp recipient receives amount minus grossProtocolFee; rebate returns to LP.
  const netRecipientPayout = input.amount - grossProtocolFee;
  const totalToTreasury = netTreasuryProtocolFee + senderFeeToTreasury;

  return {
    direction: "onramp",
    totalDepositRequired,
    grossProtocolFee,
    rebateAmount,
    netTreasuryProtocolFee,
    senderFeeToTreasury,
    senderFeeToRecipient,
    totalToTreasury,
    netRecipientPayout,
  };
}

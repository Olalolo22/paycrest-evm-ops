import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { recoverTypedDataAddress } from "viem";
import {
  buildBatchTypedData,
  buildErc20TransferBatch,
  computeNonceStorageSlot,
  computeOrderId,
  computeSettleInOrderKey,
  estimateTokenNotionalForFiat,
  extractAddressFromSlot,
  extractTreasuryFromPackedSlot,
  fetchPublicRates,
  formatBaseUnits,
  listChainConfigs,
  parseDecimalToBaseUnits,
  resolveChainConfig,
  signBatchExecution,
  simulateOfframpFees,
  simulateOnrampFees,
  validatePublicBaseUrl,
} from "../dist/index.js";

describe("constants & chain registry", () => {
  it("lists all 6 active Paycrest EVM mainnets and resolves aliases", () => {
    const chains = listChainConfigs();
    assert.equal(chains.length, 6);
    assert.equal(resolveChainConfig("base").chainId, 8453);
    assert.equal(resolveChainConfig("arb").key, "arbitrum-one");
    assert.equal(resolveChainConfig("bsc").chainId, 56);
    assert.equal(resolveChainConfig("eth").chainId, 1);
    assert.equal(resolveChainConfig("poly").chainId, 137);
    assert.equal(resolveChainConfig("celo").chainId, 42220);
    assert.throws(() => resolveChainConfig("unknown-chain"), /Unsupported chain/);
  });
});

describe("decimal math & orderId derivation", () => {
  it("parses and formats exact decimals without silent truncation", () => {
    assert.equal(parseDecimalToBaseUnits("100.25", 6), 100_250_000n);
    assert.equal(parseDecimalToBaseUnits("0.000001", 6), 1n);
    assert.equal(parseDecimalToBaseUnits("1", 18), 1_000_000_000_000_000_000n);
    assert.equal(formatBaseUnits(100_250_000n, 6), "100.25");
    assert.equal(formatBaseUnits(100_000_000n, 6), "100");
    assert.equal(formatBaseUnits(0n, 6), "0");
    assert.throws(() => parseDecimalToBaseUnits("1.0000001", 6), /exceeds token precision/);
    assert.throws(() => parseDecimalToBaseUnits("-5", 6), /Invalid non-negative/);
    assert.throws(() => parseDecimalToBaseUnits("1e6", 6), /Invalid non-negative/);
  });

  it("simulates exact integer-floored off-ramp and on-ramp fees", () => {
    const offramp = simulateOfframpFees({
      amount: 100_000_000n, // 100 USDC
      senderFee: 1_000_000n, // 1 USDC
      providerToTreasuryBps: 500n, // 0.5%
      senderToTreasuryBps: 10_000n, // 10% of senderFee
      rebateBps: 20_000n, // 20% rebate on protocol fee
    });
    assert.equal(offramp.totalDepositRequired, 101_000_000n);
    assert.equal(offramp.grossProtocolFee, 500_000n);
    assert.equal(offramp.rebateAmount, 100_000n);
    assert.equal(offramp.netTreasuryProtocolFee, 400_000n);
    assert.equal(offramp.senderFeeToTreasury, 100_000n);
    assert.equal(offramp.senderFeeToRecipient, 900_000n);
    assert.equal(offramp.netRecipientPayout, 99_600_000n);
    assert.equal(
      offramp.netRecipientPayout + offramp.totalToTreasury + offramp.senderFeeToRecipient,
      offramp.totalDepositRequired,
    );

    const onramp = simulateOnrampFees({
      amount: 100_000_000n,
      senderFee: 1_000_000n,
      providerToTreasuryBps: 500n,
      senderToTreasuryBps: 0n,
      rebateBps: 20_000n,
    });
    assert.equal(onramp.netRecipientPayout, 99_500_000n);
    assert.equal(onramp.rebateAmount, 100_000n);
    assert.equal(onramp.netTreasuryProtocolFee, 400_000n);
    assert.equal(
      onramp.netRecipientPayout +
        onramp.rebateAmount +
        onramp.totalToTreasury +
        onramp.senderFeeToRecipient,
      onramp.totalDepositRequired,
    );
  });

  it("derives deterministic orderIds, settleIn keys, and storage slots", () => {
    const id = computeOrderId("0x1111111111111111111111111111111111111111", 1n, 8453n);
    assert.equal(id.length, 66);
    const settleInKey = computeSettleInOrderKey(id);
    assert.notEqual(settleInKey, id);
    const slot = computeNonceStorageSlot("0x1111111111111111111111111111111111111111", 256n);
    assert.equal(slot.length, 66);
  });
});

describe("storage slot decoders", () => {
  it("extracts EIP-1967 and packed treasury addresses accurately", () => {
    const impl = extractAddressFromSlot(
      "0x0000000000000000000000008c94dea51127a1dbebf74c5a833161857b2f7cbe",
    );
    assert.equal(impl, "0x8c94DEA51127A1DBeBf74C5a833161857B2F7cbE");

    // Slot 152: 8 low bytes (uint64) + 20 bytes treasuryAddress + 4 high bytes
    const treasuryAddr = "1234567890abcdef1234567890abcdef12345678";
    const packedSlot = `0x00000000${treasuryAddr}00000000000001f4` as const;
    assert.equal(
      extractTreasuryFromPackedSlot(packedSlot),
      "0x1234567890AbcdEF1234567890aBcdef12345678",
    );
  });
});

describe("corridors client & CNGN notional estimation", () => {
  it("enforces HTTPS host allowlist and rejects dot-segment traversal", async () => {
    assert.equal(validatePublicBaseUrl("https://api.paycrest.io/v2"), "https://api.paycrest.io");
    assert.throws(() => validatePublicBaseUrl("https://evil.example"), /untrusted/);
    assert.throws(() => validatePublicBaseUrl("http://api.paycrest.io"), /https/);
    assert.throws(() => validatePublicBaseUrl("https://user:pass@api.paycrest.io"), /credentials/);

    await assert.rejects(
      () =>
        fetchPublicRates({
          network: "..",
          token: "USDC",
          amount: "100",
          fiat: "NGN",
        }),
      /Invalid network/,
    );
  });

  it("estimates fiat-to-crypto notional accurately for both USD and NGN-pegged tokens (CNGN)", () => {
    const ngn = {
      code: "NGN",
      name: "Nigerian Naira",
      shortName: "Naira",
      decimals: 2,
      symbol: "₦",
      marketBuyRate: "1500",
      marketSellRate: "1500",
    };
    const kes = {
      code: "KES",
      name: "Kenyan Shilling",
      shortName: "KES",
      decimals: 2,
      symbol: "KSh",
      marketBuyRate: "130",
      marketSellRate: "130",
    };

    // USDC (USD-pegged) for 150,000 NGN -> 100 USDC
    assert.equal(
      estimateTokenNotionalForFiat({
        fiatAmount: 150_000,
        tokenBaseCurrency: "USD",
        targetFiat: ngn,
        side: "sell",
      }),
      100,
    );

    // CNGN (NGN-pegged) for 150,000 NGN -> 150,000 CNGN (1:1, NOT divided by 1500!)
    assert.equal(
      estimateTokenNotionalForFiat({
        fiatAmount: 150_000,
        tokenBaseCurrency: "NGN",
        targetFiat: ngn,
        side: "sell",
      }),
      150_000,
    );

    // CNGN for 13,000 KES -> 100 USD -> 150,000 CNGN
    assert.equal(
      estimateTokenNotionalForFiat({
        fiatAmount: 13_000,
        tokenBaseCurrency: "NGN",
        targetFiat: kes,
        side: "sell",
        allCurrencies: [ngn, kes],
      }),
      150_000,
    );
  });
});

describe("BatchCallAndSponsor EIP-712 signing", () => {
  it("produces recoverable EIP-712 signatures bound to chainId, account, nonce, and deadline", async () => {
    const testPrivateKey =
      "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
    const calls = buildErc20TransferBatch("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", [
      { to: "0x1111111111111111111111111111111111111111", amount: 50_000_000n },
    ]);
    const deadline = 1_900_000_000n;
    const signed = await signBatchExecution({
      privateKey: testPrivateKey,
      chainId: 8453,
      calls,
      nonce: 7n,
      deadline,
    });

    const typedData = buildBatchTypedData({
      chainId: 8453,
      account: signed.account,
      calls,
      nonce: 7n,
      deadline,
    });
    const recovered = await recoverTypedDataAddress({
      ...typedData,
      signature: signed.signature,
    });
    assert.equal(recovered.toLowerCase(), signed.account.toLowerCase());
  });
});

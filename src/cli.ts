#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import {
  broadcastBatchExecution,
  buildErc20TransferBatch,
  inspectEip7702Delegation,
  signBatchExecution,
  simulateBatchExecution,
  type BatchCall,
} from "./batch.js";
import { listChainConfigs, resolveChainConfig } from "./constants.js";
import {
  fetchPublicCurrencies,
  fetchPublicInstitutions,
  fetchPublicRates,
  fetchPublicTokens,
} from "./corridors.js";
import {
  auditGateway,
  createGatewayPublicClient,
  inspectGateway,
  inspectOrder,
  predictNextOrderId,
} from "./gateway.js";
import {
  formatBaseUnits,
  parseDecimalToBaseUnits,
  simulateOfframpFees,
  simulateOnrampFees,
} from "./math.js";

function stringifyJson(value: unknown): string {
  return JSON.stringify(
    value,
    (_k, v) => (typeof v === "bigint" ? v.toString() : v),
    2,
  );
}

interface ParsedArgs {
  readonly positionals: string[];
  readonly flags: Record<string, string | boolean>;
}

const VALUE_FLAGS = new Set([
  "chain",
  "rpc",
  "token",
  "amount",
  "sender-fee",
  "rebate-bps",
  "direction",
  "blocks",
  "chunk-size",
  "nonce",
  "fiat",
  "network",
  "side",
  "provider-id",
  "csv",
  "calls",
  "deadline-sec",
  "account",
  "signature",
  "deadline",
]);

function parseCliArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq !== -1) {
        const key = arg.slice(2, eq);
        flags[key] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        if (VALUE_FLAGS.has(key)) {
          const next = argv[++i];
          if (next === undefined) {
            throw new Error(`Missing value for flag --${key}`);
          }
          flags[key] = next;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg === "-h") {
      flags["help"] = true;
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

function getBoolFlag(flags: Record<string, string | boolean>, key: string): boolean {
  return flags[key] === true || flags[key] === "true";
}

function requireWriteConfirmation(flags: Record<string, string | boolean>): void {
  if (!getBoolFlag(flags, "yes")) {
    throw new Error("Write commands require --yes to confirm broadcasting an on-chain transaction.");
  }
}

function printHelp(): void {
  console.log(`paycrest-evm — Direct-to-EVM CLI for Paycrest Gateway & EIP-7702 Batch Ops

Read-only commands (no private key or API key required):
  gateways [--chain <chain>] [--rpc <url>] [--json]
      Inspect live EIP-1967 proxy/implementation/admin, owner, paused, aggregator,
      treasury, and supported token fee settings across all 6 EVM mainnets.

  order <orderId> --chain <chain> [--rpc <url>] [--json]
      Resolve on-chain Gateway order info across both off-ramp and settleIn namespaces.

  predict-id <sender> --chain <chain> [--nonce <n>] [--rpc <url>] [--json]
      Read _nonce[sender] on-chain and compute the next deterministic orderId.

  simulate-fees --chain <chain> --token <USDC|USDT|CNGN> --amount <n>
                [--sender-fee <n>] [--rebate-bps <n>] [--direction offramp|onramp] [--json]
      Read live on-chain fee settings and compute exact integer-floored payouts.

  audit --chain <chain> [--blocks <n>] [--chunk-size <n>] [--rpc <url>] [--json]
      Run operational health, role, and recent open-order escrow balance reconciliation.

  corridors [--fiat <NGN|KES|...>] [--network <base|...>] [--token <USDC|USDT|CNGN>]
            [--amount <n>] [--institutions] [--json]
      Query live public Paycrest v2 tokens, currencies, institutions, and rates.

  delegation <address> --chain <chain> [--rpc <url>] [--json]
      Check an EOA's EIP-7702 delegation target and ERC-7201 BatchCallAndSponsor nonce.

Batch / EIP-7702 commands (EVM_PRIVATE_KEY env var; writes require --yes):
  batch sign-erc20 --chain <chain> --token <symbol|address> --csv <file> [--deadline-sec 600] [--json]
  batch cancel-nonce --chain <chain> [--deadline-sec 600] [--json]
  batch simulate --chain <chain> --account <addr> --calls <jsonFile> --deadline <ts> --signature <hex>
  batch execute --chain <chain> --account <addr> --calls <jsonFile> --deadline <ts> --signature <hex> --yes

Supported chains: base, ethereum, arbitrum-one, polygon, bnb-smart-chain, celo`);
}

function parseTransferCsv(csvPath: string, decimals: number): Array<{ to: Address; amount: bigint }> {
  const raw = readFileSync(csvPath, "utf8");
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  if (lines.length === 0) throw new Error(`CSV file "${csvPath}" is empty`);

  const first = lines[0]!;
  const delim = first.includes("\t") ? "\t" : first.includes(";") ? ";" : ",";
  const rows: Array<{ to: Address; amount: bigint }> = [];

  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i]!.split(delim).map((p) => p.trim());
    if (i === 0 && !isAddress(parts[0] ?? "") && !isAddress(parts[1] ?? "")) {
      continue; // header row
    }
    const addr = isAddress(parts[0] ?? "") ? parts[0]! : parts[1];
    const amt = isAddress(parts[0] ?? "") ? parts[1] : parts[2];
    if (!addr || !isAddress(addr) || !amt) {
      throw new Error(`Invalid CSV row ${i + 1}: expected (address,amount) or (name,address,amount)`);
    }
    rows.push({ to: getAddress(addr), amount: parseDecimalToBaseUnits(amt, decimals) });
  }
  if (rows.length === 0) throw new Error(`No transfer rows parsed from "${csvPath}"`);
  return rows;
}

async function main(): Promise<void> {
  const { positionals, flags } = parseCliArgs(process.argv.slice(2));
  const cmd = positionals[0];
  const asJson = getBoolFlag(flags, "json");

  if (!cmd || cmd === "help" || getBoolFlag(flags, "help")) {
    printHelp();
    return;
  }

  if (cmd === "gateways") {
    const singleChain = getStringFlag(flags, "chain");
    const rpcUrl = getStringFlag(flags, "rpc");
    const targets = singleChain ? [resolveChainConfig(singleChain)] : listChainConfigs();
    const results = await Promise.all(
      targets.map((c) => inspectGateway(c.key, { rpcUrl: singleChain ? rpcUrl : undefined })),
    );

    if (asJson) {
      console.log(stringifyJson(results));
      return;
    }

    for (const g of results) {
      const implTag = g.implementationMatchesExpected ? "OK" : "DIFFERS";
      console.log(`\n=== ${g.chainName} (chainId ${g.chainId}, block ${g.blockNumber}) ===`);
      console.log(`  Proxy:          ${g.proxy}`);
      console.log(`  Implementation: ${g.implementation} [${implTag}]`);
      console.log(`  ProxyAdmin:     ${g.proxyAdmin}`);
      console.log(`  Owner:          ${g.owner}${g.pendingOwner !== "0x0000000000000000000000000000000000000000" ? ` (pending: ${g.pendingOwner})` : ""}`);
      console.log(`  Paused:         ${g.paused}`);
      console.log(`  Aggregator:     ${g.aggregator}`);
      console.log(`  Treasury:       ${g.treasuryAddress} (MAX_BPS=${g.maxBps})`);
      for (const tok of g.tokens) {
        console.log(
          `  Token ${tok.symbol.padEnd(5)}     supported=${String(tok.supported).padEnd(5)} provFee=${tok.providerToTreasuryBps}bps senderFee=${tok.senderToTreasuryBps}bps balance=${tok.gatewayBalanceFormatted}`,
        );
      }
    }
    return;
  }

  if (cmd === "order") {
    const orderId = positionals[1];
    const chain = getStringFlag(flags, "chain");
    if (!orderId || !chain) {
      throw new Error("Usage: paycrest-evm order <orderId> --chain <chain>");
    }
    const info = await inspectOrder(chain, orderId as Hex, { rpcUrl: getStringFlag(flags, "rpc") });
    if (asJson) {
      console.log(stringifyJson(info));
      return;
    }
    console.log(`Order:     ${info.orderId}`);
    console.log(`Namespace: ${info.namespace} (storageKey ${info.storageKey})`);
    console.log(`Status:    ${info.status}`);
    if (info.status !== "not_found") {
      console.log(`Sender:    ${info.sender}`);
      console.log(`Token:     ${info.token}`);
      console.log(`Remaining: ${info.effectiveRemainingAmount} base units (stored=${info.storedAmount}, currentBPS=${info.currentBps})`);
      console.log(`SenderFee: ${info.senderFee} -> ${info.senderFeeRecipient}`);
      console.log(`ProtoCap:  ${info.protocolFee}`);
      console.log(`RefundTo:  ${info.refundAddress}`);
    }
    return;
  }

  if (cmd === "predict-id") {
    const sender = positionals[1];
    const chain = getStringFlag(flags, "chain");
    if (!sender || !chain) {
      throw new Error("Usage: paycrest-evm predict-id <sender> --chain <chain>");
    }
    const nonceStr = getStringFlag(flags, "nonce");
    const res = await predictNextOrderId(chain, sender, {
      rpcUrl: getStringFlag(flags, "rpc"),
      nonceOverride: nonceStr !== undefined ? BigInt(nonceStr) : undefined,
    });
    if (asJson) {
      console.log(stringifyJson(res));
      return;
    }
    console.log(`Chain:         ${res.chainKey} (${res.chainId})`);
    console.log(`Sender:        ${res.sender}`);
    console.log(`Current nonce: ${res.currentNonce}`);
    console.log(`Next nonce:    ${res.nextNonce}`);
    console.log(`Next orderId:  ${res.nextOrderId}`);
    return;
  }

  if (cmd === "simulate-fees") {
    const chain = getStringFlag(flags, "chain") ?? "base";
    const tokenArg = getStringFlag(flags, "token") ?? "USDC";
    const amountArg = getStringFlag(flags, "amount");
    if (!amountArg) {
      throw new Error("Usage: paycrest-evm simulate-fees --chain base --token USDC --amount 100");
    }
    const senderFeeArg = getStringFlag(flags, "sender-fee") ?? "0";
    const rebateBps = BigInt(getStringFlag(flags, "rebate-bps") ?? "0");
    const direction = (getStringFlag(flags, "direction") ?? "offramp").toLowerCase();
    if (direction !== "offramp" && direction !== "onramp") {
      throw new Error(`Invalid --direction "${direction}" (use offramp or onramp)`);
    }

    const inspection = await inspectGateway(chain, { rpcUrl: getStringFlag(flags, "rpc") });
    const tok = inspection.tokens.find(
      (t) =>
        t.symbol.toLowerCase() === tokenArg.toLowerCase() ||
        t.address.toLowerCase() === tokenArg.toLowerCase(),
    );
    if (!tok) {
      throw new Error(`Token "${tokenArg}" not found in ${inspection.chainName} config`);
    }

    const amount = parseDecimalToBaseUnits(amountArg, tok.decimals);
    const senderFee = parseDecimalToBaseUnits(senderFeeArg, tok.decimals);
    const simInput = {
      amount,
      senderFee,
      providerToTreasuryBps: tok.providerToTreasuryBps,
      senderToTreasuryBps: tok.senderToTreasuryBps,
      rebateBps,
      maxBps: inspection.maxBps,
    };
    const sim = direction === "offramp" ? simulateOfframpFees(simInput) : simulateOnrampFees(simInput);
    const payload = {
      chain: inspection.chainKey,
      token: tok.symbol,
      decimals: tok.decimals,
      supported: tok.supported,
      liveFeeSettings: {
        providerToTreasuryBps: tok.providerToTreasuryBps,
        senderToTreasuryBps: tok.senderToTreasuryBps,
        maxBps: inspection.maxBps,
      },
      simulation: {
        ...sim,
        formatted: {
          totalDepositRequired: formatBaseUnits(sim.totalDepositRequired, tok.decimals),
          grossProtocolFee: formatBaseUnits(sim.grossProtocolFee, tok.decimals),
          rebateAmount: formatBaseUnits(sim.rebateAmount, tok.decimals),
          netTreasuryProtocolFee: formatBaseUnits(sim.netTreasuryProtocolFee, tok.decimals),
          senderFeeToTreasury: formatBaseUnits(sim.senderFeeToTreasury, tok.decimals),
          senderFeeToRecipient: formatBaseUnits(sim.senderFeeToRecipient, tok.decimals),
          totalToTreasury: formatBaseUnits(sim.totalToTreasury, tok.decimals),
          netRecipientPayout: formatBaseUnits(sim.netRecipientPayout, tok.decimals),
        },
      },
    };

    if (asJson) {
      console.log(stringifyJson(payload));
      return;
    }
    const f = payload.simulation.formatted;
    console.log(`=== ${inspection.chainName} ${tok.symbol} (${direction}) ===`);
    console.log(`  Live fees:        providerToTreasury=${tok.providerToTreasuryBps}/${inspection.maxBps}, senderToTreasury=${tok.senderToTreasuryBps}/${inspection.maxBps}`);
    console.log(`  Total deposit:    ${f.totalDepositRequired} ${tok.symbol}`);
    console.log(`  Gross proto fee:  ${f.grossProtocolFee} ${tok.symbol} (rebate: ${f.rebateAmount}, net treasury: ${f.netTreasuryProtocolFee})`);
    console.log(`  Sender fee split: recipient=${f.senderFeeToRecipient} ${tok.symbol}, treasury=${f.senderFeeToTreasury} ${tok.symbol}`);
    console.log(`  Net payout:       ${f.netRecipientPayout} ${tok.symbol}`);
    return;
  }

  if (cmd === "audit") {
    const chain = getStringFlag(flags, "chain") ?? "base";
    const blocks = BigInt(getStringFlag(flags, "blocks") ?? "2000");
    const chunkSize = BigInt(getStringFlag(flags, "chunk-size") ?? "1000");
    const report = await auditGateway(chain, {
      rpcUrl: getStringFlag(flags, "rpc"),
      blocks,
      chunkSize,
    });
    if (asJson) {
      console.log(stringifyJson(report));
      return;
    }
    console.log(`=== Paycrest Gateway Audit: ${report.inspection.chainName} ===`);
    console.log(`  Blocks scanned: ${report.scannedFromBlock}..${report.scannedToBlock} (${report.logScanStatus})`);
    if (report.logScanNote) console.log(`  Scan note:      ${report.logScanNote}`);
    console.log(
      `  Events:         OrderCreated=${report.eventCounts.orderCreated} SettleOut=${report.eventCounts.settleOut} OrderRefunded=${report.eventCounts.orderRefunded} SettleIn=${report.eventCounts.settleIn}`,
    );
    for (const rec of report.tokenReconciliation) {
      console.log(
        `  Escrow ${rec.symbol.padEnd(5)}    balance=${rec.gatewayBalanceFormatted.padEnd(14)} recentOpen=${rec.recentOpenOrderCount} (${rec.recentOpenObligationFormatted}) covered=${rec.coversRecentOpenObligations}`,
      );
    }
    console.log("  Findings:");
    for (const f of report.findings) {
      console.log(`    [${f.severity.toUpperCase()}] ${f.code}: ${f.message}`);
    }
    return;
  }

  if (cmd === "corridors") {
    const fiat = getStringFlag(flags, "fiat")?.toUpperCase();
    const network = getStringFlag(flags, "network")?.toLowerCase();
    const token = getStringFlag(flags, "token")?.toUpperCase();
    const amount = getStringFlag(flags, "amount") ?? "100";
    const showInstitutions = getBoolFlag(flags, "institutions");

    const [tokens, currencies] = await Promise.all([fetchPublicTokens(), fetchPublicCurrencies()]);
    const filteredTokens = tokens.filter(
      (t) =>
        (!network || t.network.toLowerCase() === network) &&
        (!token || t.symbol.toUpperCase() === token),
    );
    const filteredCurrencies = currencies.filter((c) => !fiat || c.code.toUpperCase() === fiat);

    let quote: unknown = undefined;
    if (network && token && fiat) {
      quote = await fetchPublicRates({
        network,
        token,
        amount,
        fiat,
        side: getStringFlag(flags, "side") as "buy" | "sell" | undefined,
        providerId: getStringFlag(flags, "provider-id"),
      });
    }

    let institutions: unknown = undefined;
    if (showInstitutions && fiat) {
      institutions = await fetchPublicInstitutions(fiat);
    }

    const out = { tokens: filteredTokens, currencies: filteredCurrencies, quote, institutions };
    if (asJson) {
      console.log(stringifyJson(out));
      return;
    }
    console.log(`Live currencies (${filteredCurrencies.length}):`);
    for (const c of filteredCurrencies) {
      console.log(
        `  ${c.code.padEnd(4)} ${c.name.padEnd(20)} buy=${c.marketBuyRate} sell=${c.marketSellRate}`,
      );
    }
    console.log(`\nLive tokens (${filteredTokens.length}):`);
    for (const t of filteredTokens) {
      console.log(
        `  ${t.network.padEnd(16)} ${t.symbol.padEnd(5)} (${t.baseCurrency}, ${t.decimals}d) fee=${t.networkFee} ${t.contractAddress}`,
      );
    }
    if (quote) {
      console.log(`\nLive quote (${amount} ${token} on ${network} <-> ${fiat}):`);
      console.log(stringifyJson(quote));
    }
    if (Array.isArray(institutions)) {
      console.log(`\nInstitutions for ${fiat} (${institutions.length}):`);
      for (const inst of institutions.slice(0, 15)) {
        console.log(`  ${inst.code.padEnd(12)} ${inst.name} (${inst.type})`);
      }
      if (institutions.length > 15) {
        console.log(`  ... and ${institutions.length - 15} more (pass --json for full list)`);
      }
    }
    return;
  }

  if (cmd === "delegation") {
    const account = positionals[1];
    const chain = getStringFlag(flags, "chain") ?? "base";
    if (!account) {
      throw new Error("Usage: paycrest-evm delegation <address> --chain <chain>");
    }
    const status = await inspectEip7702Delegation(chain, account, {
      rpcUrl: getStringFlag(flags, "rpc"),
    });
    if (asJson) {
      console.log(stringifyJson(status));
      return;
    }
    console.log(`Account:     ${status.account}`);
    console.log(`Delegated:   ${status.isDelegated}`);
    console.log(`Delegate:    ${status.delegateAddress ?? "(none)"}`);
    console.log(`Code bytes:  ${status.codeByteLength}`);
    console.log(`Batch nonce: ${status.batchNonce}`);
    return;
  }

  if (cmd === "batch") {
    const sub = positionals[1];
    const chain = getStringFlag(flags, "chain") ?? "base";
    const config = resolveChainConfig(chain);

    if (sub === "sign-erc20" || sub === "cancel-nonce") {
      const pk = process.env["EVM_PRIVATE_KEY"]?.trim();
      if (!pk) throw new Error("Set EVM_PRIVATE_KEY (0x-prefixed 32-byte hex) to sign a batch");
      const deadlineSec = BigInt(getStringFlag(flags, "deadline-sec") ?? "600");
      const deadline = BigInt(Math.floor(Date.now() / 1000)) + deadlineSec;

      let calls: BatchCall[] = [];
      if (sub === "sign-erc20") {
        const csvPath = getStringFlag(flags, "csv");
        const tokenArg = getStringFlag(flags, "token") ?? "USDC";
        if (!csvPath) throw new Error("Usage: paycrest-evm batch sign-erc20 --chain base --token USDC --csv payouts.csv");
        const tok = config.tokens.find(
          (t) =>
            t.symbol.toLowerCase() === tokenArg.toLowerCase() ||
            t.address.toLowerCase() === tokenArg.toLowerCase(),
        );
        if (!tok) throw new Error(`Unknown token "${tokenArg}" on ${config.key}`);
        const transfers = parseTransferCsv(csvPath, tok.decimals);
        calls = buildErc20TransferBatch(tok.address, transfers);
      }

      const nonceFlag = getStringFlag(flags, "nonce");
      let nonce: bigint;
      const tmpSigned = await signBatchExecution({
        privateKey: pk as Hex,
        chainId: config.chainId,
        calls: [],
        nonce: 0n,
        deadline,
      });
      if (nonceFlag !== undefined) {
        nonce = BigInt(nonceFlag);
      } else {
        const del = await inspectEip7702Delegation(chain, tmpSigned.account, {
          rpcUrl: getStringFlag(flags, "rpc"),
        });
        nonce = del.batchNonce;
      }

      const signed = await signBatchExecution({
        privateKey: pk as Hex,
        chainId: config.chainId,
        calls,
        nonce,
        deadline,
      });
      console.log(
        stringifyJson({
          chain: config.key,
          chainId: config.chainId,
          account: signed.account,
          nonce,
          deadline,
          calls,
          signature: signed.signature,
        }),
      );
      return;
    }

    if (sub === "simulate" || sub === "execute") {
      const account = getStringFlag(flags, "account");
      const callsFile = getStringFlag(flags, "calls");
      const deadlineStr = getStringFlag(flags, "deadline");
      const signature = getStringFlag(flags, "signature");
      if (!account || !callsFile || !deadlineStr || !signature) {
        throw new Error(
          `Usage: paycrest-evm batch ${sub} --chain base --account 0x... --calls batch.json --deadline <unix> --signature 0x...`,
        );
      }
      const parsed = JSON.parse(readFileSync(callsFile, "utf8")) as Array<{
        to: Address;
        value: string;
        data: Hex;
      }>;
      const calls: BatchCall[] = parsed.map((c) => ({
        to: getAddress(c.to),
        value: BigInt(c.value ?? "0"),
        data: c.data,
      }));
      const deadline = BigInt(deadlineStr);

      if (sub === "simulate") {
        const { client } = createGatewayPublicClient(chain, { rpcUrl: getStringFlag(flags, "rpc") });
        const sim = await simulateBatchExecution({
          publicClient: client,
          account: getAddress(account),
          calls,
          deadline,
          signature: signature as Hex,
        });
        console.log(stringifyJson(sim));
        return;
      }

      requireWriteConfirmation(flags);
      const sponsorPk = process.env["EVM_PRIVATE_KEY"]?.trim();
      if (!sponsorPk) throw new Error("Set EVM_PRIVATE_KEY to broadcast a sponsored batch");
      const tx = await broadcastBatchExecution({
        chainKey: chain,
        rpcUrl: getStringFlag(flags, "rpc"),
        sponsorPrivateKey: sponsorPk as Hex,
        account: getAddress(account),
        calls,
        deadline,
        signature: signature as Hex,
      });
      console.log(stringifyJson(tx));
      return;
    }

    throw new Error(`Unknown batch subcommand "${sub ?? ""}". Run --help for usage.`);
  }

  throw new Error(`Unknown command "${cmd}". Run "paycrest-evm --help" for usage.`);
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});

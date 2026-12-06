# paycrest-evm-ops

Independent direct-to-EVM CLI (`paycrest-evm`) and TypeScript SDK built against Paycrest's public EVM `Gateway` ABIs, EIP-7702 `BatchCallAndSponsor`, and public `api.paycrest.io/v2` discovery/quoting endpoints.

> **Community tool notice:** Built and maintained independently by [Olu (`Olalolo22`)](https://github.com/Olalolo22), not affiliated with or endorsed by Paycrest. Written independently under MIT using `viem` directly against public on-chain ABIs and Paycrest's public v2 REST endpoints — no KYB, no API key, and no private backend access required for read-only inspection, auditing, or fee simulation.

---

## Features

- **Live 6-Chain Gateway Inspector (`gateways`)**
  - Reads EIP-1967 `implementation` and `proxyAdmin` slots, `owner()`, `pendingOwner()`, `paused()`, `getAggregator()`, getterless storage slots (`MAX_BPS` @ 151, `treasuryAddress` @ 152), plus `isTokenSupported()`, `getTokenFeeSettings()`, and live `ERC20.balanceOf(proxy)` across **Base, Ethereum, Arbitrum One, Polygon, BNB Smart Chain, and Celo**.
- **Dual-Namespace Order Resolver & Deterministic `orderId` Predictor (`order`, `predict-id`)**
  - Resolves `getOrderInfo(orderId)` across both raw off-ramp (`order[id]`) and domain-separated on-ramp (`order[keccak256(abi.encode("SETTLE_IN", id))]`) namespaces, reporting `effectiveRemainingAmount = 0` for terminal refunded/fulfilled orders.
  - Reads `_nonce[sender]` directly from storage slot 256 to compute the exact next deterministic `orderId`.
- **Exact Integer-Floored Fee Simulator (`simulate-fees`)**
  - Reads live on-chain `TokenFeeSettings` (`providerToTreasury`, `senderToTreasury`) and simulates exact BigInt payouts for both off-ramp and on-ramp flows without floating-point rounding drift.
- **Operational Health & Escrow Reconciliation Auditor (`audit`)**
  - Single-call chunked `eth_getLogs` scanner decoding `OrderCreated`, `SettleOut`, `OrderRefunded`, and `SettleIn`, reconciling open-order obligations against live Gateway ERC-20 balances and flagging paused gateways, pending ownership transfers, or implementation upgrades.
- **Live v2 Corridors & `CNGN`-Aware Quoting (`corridors`)**
  - Queries public `api.paycrest.io/v2/tokens`, `/v2/currencies`, `/v2/institutions/{fiat}`, and `/v2/rates/...` with HTTPS host allowlisting, `redirect: "error"`, and accurate notional estimation for NGN-pegged `CNGN` as well as USD stablecoins.
- **EIP-7702 `BatchCallAndSponsor` Tooling (`delegation`, `batch`)**
  - Inspects EOA EIP-7702 delegation pointers (`0xef0100…`) and ERC-7201 nonces, builds/signs EIP-712 `Execute(Call[], nonce, deadline)` ERC-20 payroll batches or nonce cancellations, simulates via `eth_call`, and executes with explicit `--yes` confirmation.

---

## Live Mainnet Gateway Registry (Verified Against Public RPCs)

| Chain | Chain ID | Gateway Proxy | Live Implementation |
| --- | ---: | --- | --- |
| **Base** | `8453` | `0x30F6A8457F8E42371E204a9c103f2Bd42341dD0F` | `0x8c94DEA51127A1DBeBf74C5a833161857B2F7cbE` |
| **Ethereum** | `1` | `0x8d2C0D398832b814e3814802FF2dC8b8eF4381e5` | `0x8D3737e3D51f62cCD6D2E1d247A55417eA4fC798` |
| **Arbitrum One** | `42161` | `0xE8bc3B607CfE68F47000E3d200310D49041148Fc` | `0x8D3737e3D51f62cCD6D2E1d247A55417eA4fC798` |
| **Polygon** | `137` | `0xfB411Cc6385Af50A562aFCb441864E9d541CDA67` | `0x8D3737e3D51f62cCD6D2E1d247A55417eA4fC798` |
| **BNB Smart Chain** | `56` | `0x1FA0EE7F9410F6fa49B7AD5Da72Cf01647090028` | `0x8D3737e3D51f62cCD6D2E1d247A55417eA4fC798` |
| **Celo** | `42220` | `0xF418217E3f81092eF44b81C5C8336e6A6fDB0E4b` | `0x8D3737e3D51f62cCD6D2E1d247A55417eA4fC798` |

---

## Install & Build

Requires **Node.js 22+**.

```bash
git clone https://github.com/Olalolo22/paycrest-evm-ops.git
cd paycrest-evm-ops
npm install
npm run build
npm test
```

---

## Quickstart

### Read-Only (No Private Key or API Key Needed)

```bash
# 1. Inspect all 6 live mainnet Gateway proxies, fees, roles, and token balances
node dist/cli.js gateways

# 2. Simulate exact off-ramp / on-ramp fees using live on-chain settings
node dist/cli.js simulate-fees --chain base --token USDC --amount 100 --sender-fee 1

# 3. Audit live Base Gateway health and recent open-order escrow coverage
node dist/cli.js audit --chain base --blocks 2000

# 4. Inspect an order across both off-ramp and settleIn namespaces
node dist/cli.js order 0xORDER_ID --chain base --json

# 5. Predict a sender's next deterministic orderId directly from storage slot 256
node dist/cli.js predict-id 0xSENDER_ADDRESS --chain base

# 6. Query live public Paycrest v2 corridors, rates, and institutions
node dist/cli.js corridors --network base --token USDT --fiat NGN --amount 100 --institutions

# 7. Inspect an EOA's EIP-7702 delegation target and ERC-7201 batch nonce
node dist/cli.js delegation 0xYOUR_EOA --chain base
```

### EIP-7702 `BatchCallAndSponsor` Signing & Execution

> **Warning: `batch execute --yes` sends a real, irreversible mainnet transaction** and spends the sponsor key's gas. Before broadcasting, the CLI checks that the RPC is on the expected chain and simulates the call from the sponsor's address, and it refuses to send if either check fails. Always run `batch simulate` first, test with a small batch, and never put a key holding meaningful funds in `EVM_PRIVATE_KEY`.

```bash
# Sign an ERC-20 batch from CSV (outputs JSON bundle with signature; does not broadcast)
EVM_PRIVATE_KEY=0x... node dist/cli.js batch sign-erc20 \
  --chain base --token USDC --csv examples/erc20-batch.csv --deadline-sec 600

# Sign an empty-call nonce cancellation to invalidate an earlier pending signature
EVM_PRIVATE_KEY=0x... node dist/cli.js batch cancel-nonce --chain base --deadline-sec 600

# Simulate via eth_call before broadcasting
node dist/cli.js batch simulate --chain base --account 0xEOA --calls calls.json --deadline 1900000000 --signature 0x...

# Broadcast via sponsor (requires --yes)
EVM_PRIVATE_KEY=0xSPONSOR_KEY node dist/cli.js batch execute \
  --chain base --account 0xEOA --calls calls.json --deadline 1900000000 --signature 0x... --yes
```

---

## License

MIT — see [LICENSE](./LICENSE).

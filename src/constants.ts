import type { Address, Hex } from "viem";

export interface KnownToken {
  readonly symbol: string;
  readonly address: Address;
  readonly decimals: number;
  readonly baseCurrency: string;
}

export interface PaycrestEvmChainConfig {
  readonly key: string;
  readonly name: string;
  readonly chainId: number;
  readonly gatewayProxy: Address;
  readonly expectedImplementation: Address;
  readonly expectedProxyAdmin: Address;
  readonly defaultRpcUrl: string;
  readonly explorerUrl: string;
  readonly tokens: readonly KnownToken[];
}

/** Standard EIP-1967 proxy storage slots. */
export const EIP1967_IMPLEMENTATION_SLOT: Hex =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
export const EIP1967_ADMIN_SLOT: Hex =
  "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103";

/** Public storage slots on Paycrest EVM Gateway (for read-only inspection where no view getter exists). */
export const GATEWAY_STORAGE_SLOTS = {
  maxBps: 151n,
  treasurySlot: 152n, // packed at byte offset 8 (bits 64..223)
  nonceMappingSlot: 256n,
} as const;

/** ERC-7201 storage slot used by BatchCallAndSponsor for per-account nonces. */
export const BATCH_CALL_AND_SPONSOR_NONCE_SLOT: Hex =
  "0x2a03703f9fa6511871e434e639db8aefa945f9df0ac4204077804f0a35d36500";

export const DEFAULT_MAX_BPS = 100_000n;
export const PAYCREST_API_ORIGIN = "https://api.paycrest.io";

export const PAYCREST_EVM_CHAINS: Readonly<Record<string, PaycrestEvmChainConfig>> = {
  base: {
    key: "base",
    name: "Base",
    chainId: 8453,
    gatewayProxy: "0x30F6A8457F8E42371E204a9c103f2Bd42341dD0F",
    expectedImplementation: "0x8c94DEA51127A1DBeBf74C5a833161857B2F7cbE",
    expectedProxyAdmin: "0x16c9C78Dbb224889E3e2ADef991C8c4438ea797B",
    defaultRpcUrl: "https://base-rpc.publicnode.com",
    explorerUrl: "https://basescan.org",
    tokens: [
      {
        symbol: "USDC",
        address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        decimals: 6,
        baseCurrency: "USD",
      },
      {
        symbol: "USDT",
        address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2",
        decimals: 6,
        baseCurrency: "USD",
      },
      {
        symbol: "CNGN",
        address: "0x46C85152bFe9f96829aA94755D9f915F9B10EF5F",
        decimals: 6,
        baseCurrency: "NGN",
      },
    ],
  },
  ethereum: {
    key: "ethereum",
    name: "Ethereum",
    chainId: 1,
    gatewayProxy: "0x8d2C0D398832b814e3814802FF2dC8b8eF4381e5",
    expectedImplementation: "0x8D3737e3D51f62cCD6D2E1d247A55417eA4fC798",
    expectedProxyAdmin: "0xfe12e3afaa5e3702eafb5929781441fc63d30381",
    defaultRpcUrl: "https://ethereum-rpc.publicnode.com",
    explorerUrl: "https://etherscan.io",
    tokens: [
      {
        symbol: "USDC",
        address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        decimals: 6,
        baseCurrency: "USD",
      },
      {
        symbol: "USDT",
        address: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
        decimals: 6,
        baseCurrency: "USD",
      },
      {
        symbol: "CNGN",
        address: "0x17CDB2a01e7a34CbB3DD4b83260B05d0274C8dab",
        decimals: 6,
        baseCurrency: "NGN",
      },
    ],
  },
  "arbitrum-one": {
    key: "arbitrum-one",
    name: "Arbitrum One",
    chainId: 42161,
    gatewayProxy: "0xE8bc3B607CfE68F47000E3d200310D49041148Fc",
    expectedImplementation: "0x8D3737e3D51f62cCD6D2E1d247A55417eA4fC798",
    expectedProxyAdmin: "0x16c9C78Dbb224889E3e2ADef991C8c4438ea797B",
    defaultRpcUrl: "https://arb1.arbitrum.io/rpc",
    explorerUrl: "https://arbiscan.io",
    tokens: [
      {
        symbol: "USDC",
        address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
        decimals: 6,
        baseCurrency: "USD",
      },
      {
        symbol: "USDT",
        address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
        decimals: 6,
        baseCurrency: "USD",
      },
    ],
  },
  polygon: {
    key: "polygon",
    name: "Polygon",
    chainId: 137,
    gatewayProxy: "0xfB411Cc6385Af50A562aFCb441864E9d541CDA67",
    expectedImplementation: "0x8D3737e3D51f62cCD6D2E1d247A55417eA4fC798",
    expectedProxyAdmin: "0x16c9C78Dbb224889E3e2ADef991C8c4438ea797B",
    defaultRpcUrl: "https://polygon-bor-rpc.publicnode.com",
    explorerUrl: "https://polygonscan.com",
    tokens: [
      {
        symbol: "USDC",
        address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
        decimals: 6,
        baseCurrency: "USD",
      },
      {
        symbol: "USDT",
        address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F",
        decimals: 6,
        baseCurrency: "USD",
      },
      {
        symbol: "CNGN",
        address: "0x52828daa48C1a9A06F37500882b42daf0bE04C3B",
        decimals: 6,
        baseCurrency: "NGN",
      },
    ],
  },
  "bnb-smart-chain": {
    key: "bnb-smart-chain",
    name: "BNB Smart Chain",
    chainId: 56,
    gatewayProxy: "0x1FA0EE7F9410F6fa49B7AD5Da72Cf01647090028",
    expectedImplementation: "0x8D3737e3D51f62cCD6D2E1d247A55417eA4fC798",
    expectedProxyAdmin: "0x16c9C78Dbb224889E3e2ADef991C8c4438ea797B",
    defaultRpcUrl: "https://bsc-dataseed.binance.org",
    explorerUrl: "https://bscscan.com",
    tokens: [
      {
        symbol: "USDC",
        address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d",
        decimals: 18,
        baseCurrency: "USD",
      },
      {
        symbol: "USDT",
        address: "0x55d398326f99059fF775485246999027B3197955",
        decimals: 18,
        baseCurrency: "USD",
      },
      {
        symbol: "CNGN",
        address: "0xa8AEA66B361a8d53e8865c62D142167Af28Af058",
        decimals: 6,
        baseCurrency: "NGN",
      },
    ],
  },
  celo: {
    key: "celo",
    name: "Celo",
    chainId: 42220,
    gatewayProxy: "0xF418217E3f81092eF44b81C5C8336e6A6fDB0E4b",
    expectedImplementation: "0x8D3737e3D51f62cCD6D2E1d247A55417eA4fC798",
    expectedProxyAdmin: "0xc38D6817F736b1cb44785e14A8cb7152385d3210",
    defaultRpcUrl: "https://forno.celo.org",
    explorerUrl: "https://celoscan.io",
    tokens: [
      {
        symbol: "USDC",
        address: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
        decimals: 6,
        baseCurrency: "USD",
      },
      {
        symbol: "USDT",
        address: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e",
        decimals: 6,
        baseCurrency: "USD",
      },
      {
        symbol: "CNGN",
        address: "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f",
        decimals: 6,
        baseCurrency: "NGN",
      },
      {
        symbol: "cUSD",
        address: "0x765DE816845861e75A25fCA122bb6898B8B1282a",
        decimals: 18,
        baseCurrency: "USD",
      },
    ],
  },
};

const CHAIN_ALIASES: Readonly<Record<string, string>> = {
  base: "base",
  "base-mainnet": "base",
  eth: "ethereum",
  ethereum: "ethereum",
  mainnet: "ethereum",
  arb: "arbitrum-one",
  arbitrum: "arbitrum-one",
  "arbitrum-one": "arbitrum-one",
  poly: "polygon",
  matic: "polygon",
  polygon: "polygon",
  bsc: "bnb-smart-chain",
  bnb: "bnb-smart-chain",
  "bnb-smart-chain": "bnb-smart-chain",
  celo: "celo",
};

export function resolveChainConfig(input: string): PaycrestEvmChainConfig {
  const normalized = input.trim().toLowerCase();
  const canonical = CHAIN_ALIASES[normalized];
  if (!canonical || !Object.hasOwn(PAYCREST_EVM_CHAINS, canonical)) {
    const supported = Object.keys(PAYCREST_EVM_CHAINS).join(", ");
    throw new Error(`Unsupported chain "${input}". Supported chains: ${supported}`);
  }
  return PAYCREST_EVM_CHAINS[canonical]!;
}

export function listChainConfigs(): PaycrestEvmChainConfig[] {
  return Object.values(PAYCREST_EVM_CHAINS);
}

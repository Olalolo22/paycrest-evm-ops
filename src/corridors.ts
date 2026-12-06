import { PAYCREST_API_ORIGIN } from "./constants.js";

export interface PublicPaycrestToken {
  readonly symbol: string;
  readonly contractAddress: string;
  readonly decimals: number;
  readonly baseCurrency: string;
  readonly network: string;
  readonly networkFee: string;
}

export interface PublicPaycrestCurrency {
  readonly code: string;
  readonly name: string;
  readonly shortName: string;
  readonly decimals: number;
  readonly symbol: string;
  readonly marketBuyRate: string;
  readonly marketSellRate: string;
}

export interface PublicPaycrestInstitution {
  readonly name: string;
  readonly code: string;
  readonly type: string;
  readonly available?: boolean;
}

export interface RateSideQuote {
  readonly rate: string;
  readonly providerIds: readonly string[];
  readonly orderType?: string;
  readonly refundTimeoutMinutes?: number;
}

export interface PublicRateQuote {
  readonly buy?: RateSideQuote;
  readonly sell?: RateSideQuote;
}

export interface PublicApiOptions {
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly allowCustomHost?: boolean;
  readonly fetchImpl?: typeof fetch;
}

const SEGMENT_RE = /^[A-Za-z0-9._-]{1,64}$/;

function assertSafeSegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (!SEGMENT_RE.test(trimmed) || trimmed === "." || trimmed === "..") {
    throw new Error(`Invalid ${label}: "${value}"`);
  }
  return trimmed;
}

export function validatePublicBaseUrl(baseUrl: string, allowCustomHost: boolean = false): string {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`Invalid Paycrest API baseUrl: "${baseUrl}"`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("baseUrl must not include embedded credentials");
  }
  const isLoopback =
    parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  if (parsed.protocol !== "https:" && !(allowCustomHost && isLoopback && parsed.protocol === "http:")) {
    throw new Error(`baseUrl must use https:// (received ${parsed.protocol})`);
  }
  if (!allowCustomHost && parsed.hostname !== "api.paycrest.io") {
    throw new Error(
      `Refusing untrusted Paycrest API host "${parsed.hostname}". Pass allowCustomHost: true to override.`,
    );
  }
  return parsed.origin;
}

async function fetchPublicJson<T>(path: string, opts: PublicApiOptions = {}): Promise<T> {
  const origin = validatePublicBaseUrl(opts.baseUrl ?? PAYCREST_API_ORIGIN, opts.allowCustomHost);
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const url = `${origin}${path}`;

  const res = await fetchFn(url, {
    method: "GET",
    redirect: "error",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });

  const text = await res.text();
  if (text.length > 5 * 1024 * 1024) {
    throw new Error(`Paycrest response exceeded 5 MiB safety limit on ${path}`);
  }

  let body: { status?: string; message?: string; data?: T };
  try {
    body = JSON.parse(text) as { status?: string; message?: string; data?: T };
  } catch {
    throw new Error(`Paycrest returned non-JSON HTTP ${res.status} on ${path}`);
  }

  if (!res.ok || body.status === "error" || body.data === undefined) {
    throw new Error(`Paycrest API error (HTTP ${res.status}): ${body.message ?? "Unknown error"}`);
  }
  return body.data;
}

export async function fetchPublicTokens(opts?: PublicApiOptions): Promise<PublicPaycrestToken[]> {
  return fetchPublicJson<PublicPaycrestToken[]>("/v2/tokens", opts);
}

export async function fetchPublicCurrencies(
  opts?: PublicApiOptions,
): Promise<PublicPaycrestCurrency[]> {
  return fetchPublicJson<PublicPaycrestCurrency[]>("/v2/currencies", opts);
}

export async function fetchPublicInstitutions(
  currencyCode: string,
  opts?: PublicApiOptions,
): Promise<PublicPaycrestInstitution[]> {
  const code = assertSafeSegment(currencyCode.toUpperCase(), "currencyCode");
  return fetchPublicJson<PublicPaycrestInstitution[]>(`/v2/institutions/${code}`, opts);
}

export async function fetchPublicRates(
  params: {
    readonly network: string;
    readonly token: string;
    readonly amount: string;
    readonly fiat: string;
    readonly side?: "buy" | "sell";
    readonly providerId?: string;
  },
  opts?: PublicApiOptions,
): Promise<PublicRateQuote> {
  const network = assertSafeSegment(params.network.toLowerCase(), "network");
  const token = assertSafeSegment(params.token.toUpperCase(), "token");
  const amount = assertSafeSegment(params.amount, "amount");
  const fiat = assertSafeSegment(params.fiat.toUpperCase(), "fiat");

  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(amount) || Number(amount) <= 0 || !Number.isFinite(Number(amount))) {
    throw new Error(`Invalid quote amount: "${params.amount}"`);
  }

  const qs = new URLSearchParams();
  if (params.side) qs.set("side", params.side);
  if (params.providerId) {
    if (!/^[A-Za-z]{8}$/.test(params.providerId)) {
      throw new Error(`Invalid providerId "${params.providerId}" (expected 8 alphabetic characters)`);
    }
    qs.set("provider_id", params.providerId);
  }
  const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
  return fetchPublicJson<PublicRateQuote>(`/v2/rates/${network}/${token}/${amount}/${fiat}${suffix}`, opts);
}

/**
 * Estimates the crypto token notional for a fiat-denominated quote while properly
 * accounting for non-USD pegged stablecoins (such as CNGN pegged to NGN).
 */
export function estimateTokenNotionalForFiat(params: {
  readonly fiatAmount: number;
  readonly tokenBaseCurrency: string;
  readonly targetFiat: PublicPaycrestCurrency;
  readonly side: "buy" | "sell";
  readonly allCurrencies?: readonly PublicPaycrestCurrency[];
}): number {
  const { fiatAmount, tokenBaseCurrency, targetFiat, side, allCurrencies } = params;
  if (!Number.isFinite(fiatAmount) || fiatAmount <= 0) {
    throw new Error(`fiatAmount must be finite and > 0 (got ${fiatAmount})`);
  }
  const base = tokenBaseCurrency.toUpperCase();
  const target = targetFiat.code.toUpperCase();
  if (base === target) {
    return fiatAmount;
  }

  const targetPerUsd = Number(side === "buy" ? targetFiat.marketBuyRate : targetFiat.marketSellRate);
  if (!Number.isFinite(targetPerUsd) || targetPerUsd <= 0) {
    throw new Error(`Missing indicative USD rate for ${target}`);
  }

  if (base === "USD") {
    return fiatAmount / targetPerUsd;
  }

  const baseEntry = allCurrencies?.find((c) => c.code.toUpperCase() === base);
  if (baseEntry) {
    const basePerUsd = Number(side === "buy" ? baseEntry.marketBuyRate : baseEntry.marketSellRate);
    if (Number.isFinite(basePerUsd) && basePerUsd > 0) {
      // fiatAmount (in target) -> USD -> base currency
      return (fiatAmount / targetPerUsd) * basePerUsd;
    }
  }

  throw new Error(`Cannot derive cross-rate between token base ${base} and fiat ${target}`);
}

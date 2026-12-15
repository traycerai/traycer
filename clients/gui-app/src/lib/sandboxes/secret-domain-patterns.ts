/**
 * Client-side domain pattern parsing, normalization, checkbox synchronization,
 * whole-label DNS matching, and live apex preview for scoped secret access.
 */

export const MAX_SECRET_DOMAIN_PATTERNS = 16;

export const INVALID_DOMAIN_PATTERN_MESSAGE =
  "Use a domain like api.example.com or *.example.com.";
export const PUBLIC_SUFFIX_PATTERN_MESSAGE =
  "Choose a specific domain instead of a public suffix.";
export const DUPLICATE_DOMAIN_PATTERN_MESSAGE =
  "This domain is already listed.";

const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ALL_DIGITS_PATTERN = /^\d+$/;
const NUMERIC_HOST_PATTERN = /^[0-9a-fx.]+$/;

/**
 * Multi-label public TLD suffixes that require at least one registrable label
 * beneath them for both exact and wildcard rules.
 */
const MULTI_LABEL_PUBLIC_SUFFIXES: ReadonlySet<string> = new Set([
  "ac.jp",
  "ac.kr",
  "ac.nz",
  "ac.uk",
  "ac.za",
  "co.id",
  "co.il",
  "co.in",
  "co.jp",
  "co.kr",
  "co.nz",
  "co.th",
  "co.uk",
  "co.za",
  "com.ar",
  "com.au",
  "com.br",
  "com.cn",
  "com.co",
  "com.hk",
  "com.mx",
  "com.my",
  "com.ng",
  "com.pe",
  "com.ph",
  "com.pl",
  "com.sa",
  "com.sg",
  "com.tr",
  "com.tw",
  "com.ua",
  "com.vn",
  "edu.au",
  "edu.BR".toLowerCase(),
  "edu.cn",
  "edu.in",
  "edu.mx",
  "edu.sg",
  "eu.org",
  "gov.au",
  "gov.br",
  "gov.in",
  "gov.uk",
  "ltd.uk",
  "me.uk",
  "ne.jp",
  "net.au",
  "net.br",
  "net.cn",
  "net.in",
  "net.nz",
  "net.uk",
  "or.jp",
  "or.kr",
  "org.au",
  "org.br",
  "org.cn",
  "org.in",
  "org.nz",
  "org.uk",
  "org.za",
  "plc.uk",
]);

/**
 * Shared multi-tenant hosting domains where a wildcard rule (`*.suffix`) would
 * span unrelated tenants and is rejected on the client as well as the server.
 */
const SHARED_MULTI_TENANT_SUFFIXES: ReadonlySet<string> = new Set([
  "amazonaws.com",
  "azurewebsites.net",
  "cloudflarepages.com",
  "cloudfront.net",
  "firebaseapp.com",
  "fly.dev",
  "github.io",
  "githubusercontent.com",
  "herokuapp.com",
  "netlify.app",
  "ngrok-free.app",
  "ngrok.app",
  "ngrok.io",
  "onrender.com",
  "pages.dev",
  "railway.app",
  "run.app",
  "trycloudflare.com",
  "vercel.app",
  "web.app",
  "workers.dev",
]);

export interface ParsedSecretDomainPattern {
  readonly canonical: string;
  readonly baseDomain: string;
  readonly includeSubdomains: boolean;
}

export type SecretDomainPatternValidation =
  | {
      readonly kind: "empty";
      readonly includeSubdomains: boolean;
      readonly canToggleSubdomains: boolean;
      readonly previewText: "";
      readonly errorText: null;
    }
  | {
      readonly kind: "valid";
      readonly parsed: ParsedSecretDomainPattern;
      readonly includeSubdomains: boolean;
      readonly canToggleSubdomains: true;
      readonly previewText: string;
      readonly errorText: null;
    }
  | {
      readonly kind: "invalid";
      readonly includeSubdomains: boolean;
      readonly canToggleSubdomains: boolean;
      readonly previewText: string;
      readonly errorText: string;
    };

export interface EvaluatedSecretDomainPatternList {
  readonly rows: readonly SecretDomainPatternValidation[];
  readonly canonicalPatterns: readonly string[];
  readonly hasErrors: boolean;
  readonly hasEmptyRows: boolean;
}

function stripSingleTrailingDot(value: string): string {
  if (value.endsWith("..")) return value;
  return value.endsWith(".") ? value.slice(0, -1) : value;
}

function isValidDnsHostname(domain: string): boolean {
  if (domain.length === 0 || domain.length > 253) return false;
  if (NUMERIC_HOST_PATTERN.test(domain)) return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  const tld = labels.at(-1);
  if (tld === undefined || ALL_DIGITS_PATTERN.test(tld)) return false;
  return labels.every((label) => DNS_LABEL_PATTERN.test(label));
}

function isRejectedPublicOrSharedSuffix(
  baseDomain: string,
  includeSubdomains: boolean,
): boolean {
  if (MULTI_LABEL_PUBLIC_SUFFIXES.has(baseDomain)) {
    return true;
  }
  if (includeSubdomains && SHARED_MULTI_TENANT_SUFFIXES.has(baseDomain)) {
    return true;
  }
  return false;
}

export function secretDomainPatternPreview(
  parsed: ParsedSecretDomainPattern,
): string {
  return parsed.includeSubdomains
    ? `Matches ${parsed.baseDomain} and all its subdomains.`
    : `Matches only ${parsed.baseDomain}.`;
}

export function validateSingleSecretDomainPattern(
  rawInput: string,
): SecretDomainPatternValidation {
  const trimmed = rawInput.trim().toLowerCase();
  if (trimmed.length === 0) {
    return {
      kind: "empty",
      includeSubdomains: false,
      canToggleSubdomains: false,
      previewText: "",
      errorText: null,
    };
  }
  const includeSubdomains = trimmed.startsWith("*.");
  const rawBase = includeSubdomains ? trimmed.slice(2) : trimmed;
  if (
    rawBase.includes("*") ||
    rawBase.includes("/") ||
    rawBase.includes(":") ||
    rawBase.includes("?") ||
    rawBase.includes("#") ||
    rawBase.includes("@") ||
    rawBase.includes(" ")
  ) {
    return {
      kind: "invalid",
      includeSubdomains,
      canToggleSubdomains: includeSubdomains,
      previewText: INVALID_DOMAIN_PATTERN_MESSAGE,
      errorText: INVALID_DOMAIN_PATTERN_MESSAGE,
    };
  }
  const baseDomain = stripSingleTrailingDot(rawBase);
  if (!isValidDnsHostname(baseDomain)) {
    return {
      kind: "invalid",
      includeSubdomains,
      canToggleSubdomains: includeSubdomains,
      previewText: INVALID_DOMAIN_PATTERN_MESSAGE,
      errorText: INVALID_DOMAIN_PATTERN_MESSAGE,
    };
  }
  if (isRejectedPublicOrSharedSuffix(baseDomain, includeSubdomains)) {
    return {
      kind: "invalid",
      includeSubdomains,
      canToggleSubdomains: true,
      previewText: PUBLIC_SUFFIX_PATTERN_MESSAGE,
      errorText: PUBLIC_SUFFIX_PATTERN_MESSAGE,
    };
  }
  const parsed: ParsedSecretDomainPattern = {
    canonical: includeSubdomains ? `*.${baseDomain}` : baseDomain,
    baseDomain,
    includeSubdomains,
  };
  return {
    kind: "valid",
    parsed,
    includeSubdomains,
    canToggleSubdomains: true,
    previewText: secretDomainPatternPreview(parsed),
    errorText: null,
  };
}

/**
 * Evaluates all drafted domain pattern rows in order, flagging exact duplicates
 * and redundant apex + wildcard pairs on the same base domain.
 */
export function evaluateSecretDomainPatterns(
  rawInputs: readonly string[],
): EvaluatedSecretDomainPatternList {
  const seenCanonical = new Set<string>();
  const seenWildcardBases = new Set<string>();
  const seenExactDomains = new Set<string>();
  const rows: SecretDomainPatternValidation[] = [];
  const canonicalPatterns: string[] = [];
  let hasErrors = false;
  let hasEmptyRows = false;

  for (const raw of rawInputs) {
    const single = validateSingleSecretDomainPattern(raw);
    if (single.kind === "empty") {
      hasEmptyRows = true;
      rows.push(single);
      continue;
    }
    if (single.kind === "invalid") {
      hasErrors = true;
      rows.push(single);
      continue;
    }
    const { parsed } = single;
    const isDuplicate =
      seenCanonical.has(parsed.canonical) ||
      seenWildcardBases.has(parsed.baseDomain) ||
      (parsed.includeSubdomains && seenExactDomains.has(parsed.baseDomain));

    if (isDuplicate) {
      hasErrors = true;
      rows.push({
        kind: "invalid",
        includeSubdomains: parsed.includeSubdomains,
        canToggleSubdomains: true,
        previewText: DUPLICATE_DOMAIN_PATTERN_MESSAGE,
        errorText: DUPLICATE_DOMAIN_PATTERN_MESSAGE,
      });
      continue;
    }

    seenCanonical.add(parsed.canonical);
    if (parsed.includeSubdomains) {
      seenWildcardBases.add(parsed.baseDomain);
    } else {
      seenExactDomains.add(parsed.baseDomain);
    }
    canonicalPatterns.push(parsed.canonical);
    rows.push(single);
  }

  return {
    rows,
    canonicalPatterns,
    hasErrors,
    hasEmptyRows,
  };
}

/**
 * Synchronizes the input value when the user toggles "Include subdomains".
 */
export function toggleSecretDomainPatternSubdomains(
  rawInput: string,
  includeSubdomains: boolean,
): string {
  const trimmed = rawInput.trim();
  const withoutPrefix = trimmed.startsWith("*.") ? trimmed.slice(2) : trimmed;
  if (withoutPrefix.length === 0) return "";
  return includeSubdomains ? `*.${withoutPrefix}` : withoutPrefix;
}

/**
 * Whole-label DNS match matching server and forwarder semantics:
 * - `api.example.com` matches only `api.example.com`
 * - `*.example.com` matches `example.com` and any `<sub...>.example.com`
 */
export function matchesSecretDomainPattern(
  pattern: string,
  candidateHost: string,
): boolean {
  const validated = validateSingleSecretDomainPattern(pattern);
  if (validated.kind !== "valid") return false;
  const host = stripSingleTrailingDot(candidateHost.trim().toLowerCase());
  if (!isValidDnsHostname(host)) return false;
  const { baseDomain, includeSubdomains } = validated.parsed;
  if (!includeSubdomains) {
    return host === baseDomain;
  }
  return host === baseDomain || host.endsWith(`.${baseDomain}`);
}

/**
 * Order-independent equality check for two canonical pattern lists.
 */
export function sameSecretDomainPatternSet(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  const leftSet = new Set(left);
  if (leftSet.size !== right.length) return false;
  return right.every((entry) => leftSet.has(entry));
}

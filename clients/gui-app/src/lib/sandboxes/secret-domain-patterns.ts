/**
 * Domain pattern syntax for a key's domain limits: parsing, normalization,
 * the Include subdomains checkbox and each row's preview.
 */

export const MAX_SECRET_DOMAIN_PATTERNS = 16;

export const INVALID_DOMAIN_PATTERN_MESSAGE =
  "Use a domain like api.example.com or *.example.com.";
export const DUPLICATE_DOMAIN_PATTERN_MESSAGE =
  "This domain is already listed.";

const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const HAS_ASCII_LETTER = /[a-z]/;
const DOTTED_IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const NUMERIC_OR_HEX_LABEL = /^(?:0x[0-9a-f]+|\d+)$/;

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
    }
  | {
      readonly kind: "valid";
      readonly parsed: ParsedSecretDomainPattern;
      readonly includeSubdomains: boolean;
      readonly canToggleSubdomains: true;
      readonly previewText: string;
    }
  | {
      readonly kind: "invalid";
      readonly includeSubdomains: boolean;
      readonly canToggleSubdomains: boolean;
      readonly previewText: string;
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

/**
 * The server's address rule: every label a decimal or 0x number, or four
 * leading labels that spell a dotted IPv4 address.
 */
function spellsNumericAddress(labels: readonly string[]): boolean {
  if (labels.every((label) => NUMERIC_OR_HEX_LABEL.test(label))) return true;
  return labels.length >= 4 && DOTTED_IPV4.test(labels.slice(0, 4).join("."));
}

function isValidDnsHostname(domain: string): boolean {
  if (domain.length === 0 || domain.length > 253) return false;
  const labels = domain.split(".");
  if (labels.length < 2 || spellsNumericAddress(labels)) return false;
  if (!HAS_ASCII_LETTER.test(labels.at(-1) ?? "")) return false;
  return labels.every((label) => DNS_LABEL_PATTERN.test(label));
}

function secretDomainPatternPreview(parsed: ParsedSecretDomainPattern): string {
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
    };
  }
  const includeSubdomains = trimmed.startsWith("*.");
  const baseDomain = stripSingleTrailingDot(
    includeSubdomains ? trimmed.slice(2) : trimmed,
  );
  if (!isValidDnsHostname(baseDomain)) {
    return {
      kind: "invalid",
      includeSubdomains,
      canToggleSubdomains: includeSubdomains,
      previewText: INVALID_DOMAIN_PATTERN_MESSAGE,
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

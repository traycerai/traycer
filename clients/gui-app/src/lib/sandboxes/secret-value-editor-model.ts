import { SANDBOX_SECRET_NAME_PATTERN } from "@traycer/protocol/host/secret-intake-catalogue";

/**
 * Pure validation and paste helpers for the inline two-field Secret editor.
 * No secret value is ever stored, logged, or echoed in error messages.
 */

export const SECRET_NAME_GRAMMAR_MESSAGE =
  "Start with a capital letter. Use A–Z, digits and underscores, up to 128 characters.";
export const SECRET_VALUE_REQUIRED_MESSAGE = "Enter a value.";
export const SECRET_DUPLICATE_NAME_MESSAGE =
  "A secret with this name already exists.";
export const SECRET_PASTE_SINGLE_LINE_MESSAGE = "Paste one secret at a time.";
export const SECRET_PASTE_INVALID_KEY_MESSAGE =
  "Enter a secret name here. Paste the token in Value.";
export const SECRET_DATABASE_URL_MESSAGE =
  "This looks like a database URL. Review it in Database connections before saving.";

const LOOSE_ENV_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;
const DATABASE_URL_SCHEME_PATTERN =
  /^(?:postgres(?:ql)?|mysql|rediss?|mongodb(?:\+srv)?|clickhouse|mssql|snowflake):\/\//i;

export type SecretNamePasteOutcome =
  | { readonly kind: "plain" }
  | {
      readonly kind: "split";
      readonly name: string;
      readonly value: string;
    }
  | {
      readonly kind: "error";
      readonly message: string;
    };

/**
 * Parses clipboard text pasted into the Secret name input.
 * A single-line `NAME=value` assignment splits silently at the first `=` and
 * preserves `value` verbatim (including embedded `=` characters or padding).
 */
export function parseSecretNamePaste(rawText: string): SecretNamePasteOutcome {
  if (!rawText.includes("=") && !/[\r\n]/.test(rawText.trim())) {
    return { kind: "plain" };
  }
  const singleTrailingStripped = rawText.replace(/\r?\n$/, "");
  if (/[\r\n]/.test(singleTrailingStripped)) {
    return { kind: "error", message: SECRET_PASTE_SINGLE_LINE_MESSAGE };
  }
  const equalsIndex = singleTrailingStripped.indexOf("=");
  if (equalsIndex < 0) {
    return { kind: "plain" };
  }
  const candidateName = singleTrailingStripped.slice(0, equalsIndex).trim();
  if (!LOOSE_ENV_KEY_PATTERN.test(candidateName)) {
    return { kind: "error", message: SECRET_PASTE_INVALID_KEY_MESSAGE };
  }
  return {
    kind: "split",
    name: candidateName,
    value: singleTrailingStripped.slice(equalsIndex + 1),
  };
}

export function isValidSecretVariableName(name: string): boolean {
  return SANDBOX_SECRET_NAME_PATTERN.test(name);
}

export function looksLikeDatabaseConnectionUrl(rawValue: string): boolean {
  return DATABASE_URL_SCHEME_PATTERN.test(rawValue.trimStart());
}

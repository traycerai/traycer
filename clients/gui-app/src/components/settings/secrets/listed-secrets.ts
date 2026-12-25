/**
 * Kinds that belong to a sign-in and are managed where it is: a model
 * provider's key on that provider's page, a harness sign-in's credential on
 * its connection, a connector's own credential on Connectors. A list of kinds
 * to show instead would hide any newer kind it forgot.
 */
const SIGN_IN_KINDS: ReadonlySet<string> = new Set([
  "provider",
  "harness",
  "mcp_credential",
]);

/**
 * Whether the Secrets page lists a secret. The list read itself still
 * carries every kind: the team Providers rail reads its state word from it,
 * and a removal in progress keeps its line whatever its kind.
 */
export function isListedSecret(secret: { readonly kind: string }): boolean {
  return !SIGN_IN_KINDS.has(secret.kind);
}

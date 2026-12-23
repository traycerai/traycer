/**
 * Whether the Secrets page lists a secret. A model provider's key is set and
 * cleared on that provider's page, so it never appears here. The list read
 * itself still carries it: the team Providers rail reads its state word from
 * that list.
 */
export function isListedSecret(secret: { readonly kind: string }): boolean {
  // Hide only the one retired kind: a list of kinds to show would hide any
  // newer kind it forgot.
  return secret.kind !== "provider";
}

/**
 * Kinds that belong to a sign-in and are managed where it is: a harness
 * sign-in's credential on its connection, a connector's own credential on
 * Connectors.
 */
const SIGN_IN_KINDS: ReadonlySet<string> = new Set([
  "harness",
  "mcp_credential",
]);

/** Whether the environment form lists a secret: no sign-in's credential. */
export function isEnvironmentListedSecret(secret: {
  readonly kind: string;
}): boolean {
  return isListedSecret(secret) && !SIGN_IN_KINDS.has(secret.kind);
}

/** Connect owns these values and their lifetime, regardless of the displayed name. */
export function isManagedGithubSecret(secret: {
  readonly kind: string;
}): boolean {
  return secret.kind === "github";
}

import type {
  ListedSecret,
  SecretsList,
} from "@traycer-clients/shared/environment/configuration-secrets";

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

/**
 * The key a create saved although its answer was lost: one the list names now
 * that was not in `before`, the list its press was made on. A key that already
 * had the name proves nothing, and neither does an unknown `before`.
 */
export function secretSavedSince(
  before: SecretsList | null,
  now: SecretsList,
  name: string,
): ListedSecret | null {
  if (before === null) return null;
  const known = new Set(before.secrets.map((secret) => secret.secretId));
  return (
    now.secrets.find(
      (secret) => secret.name === name && !known.has(secret.secretId),
    ) ?? null
  );
}

/** Connect owns these values and their lifetime, regardless of the displayed name. */
export function isManagedGithubSecret(secret: {
  readonly kind: string;
}): boolean {
  return secret.kind === "github";
}

import type { ProviderLoginRefusal } from "@traycer/protocol/host/provider-schemas";

// awaitLogin carries no timeout code. Only the bare authentication timeout
// identifies an expired sign-in. Keep more specific errors and verification links.
export function providerLoginTimedOut(
  refusal: ProviderLoginRefusal | null,
): boolean {
  return (
    refusal?.actionUrl === null && refusal.reason === "Authentication timed out"
  );
}

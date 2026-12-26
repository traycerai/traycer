import type { HostCredentialState } from "@traycer/protocol/framework/stream-ws-protocol";

/**
 * What a host's credential state says of its own sign-in: true when it has
 * one, false when it lost it, null when it says neither. A host that takes a
 * sign-in from this app (`canProvision`) is given a new one and loses nothing.
 */
export function readHostSignIn(
  state: HostCredentialState,
  canProvision: boolean,
): boolean | null {
  if (state === "active") return true;
  return state === "needs-reauth" && !canProvision ? false : null;
}

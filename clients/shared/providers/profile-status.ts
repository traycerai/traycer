import type { CredentialStanding } from "@traycer/protocol/host/provider-credential-home-schemas";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";

type ProfileStatusSource = Pick<
  ProviderProfile,
  "personNotice" | "readability" | "presence" | "credentialHome"
>;

type RevocationCause = NonNullable<
  Extract<
    NonNullable<ProviderProfile["presence"]>,
    { readonly kind: "revoking" }
  >["cause"]
>;

type UnusableMaterial = Exclude<
  NonNullable<CredentialStanding["material"]>,
  "usable"
>;

const NOTICE_TEXT = {
  "needs-sign-in": "Needs a sign-in",
  waiting: "Not ready yet",
} as const;

const REVOCATION_TEXT: Readonly<Record<RevocationCause, string>> = {
  "host-left-environment": "Disconnecting: this host left the environment.",
  "profile-account-changed": "Disconnecting: the profile account changed.",
  "signed-out-by-person": "Disconnecting: signed out.",
};

export const CREDENTIAL_STANDING_TEXT: Readonly<
  Record<UnusableMaterial, string>
> = {
  stale: "Stale",
  "signed-out": "Signed out",
  rejected: "Credential rejected",
  "refused-by-provider": "Refused by provider",
};

export function profileRevocationText(cause: RevocationCause | null): string {
  return cause === null ? "Disconnecting." : REVOCATION_TEXT[cause];
}

/**
 * What an account says ahead of its sign-in probe, in the words every surface
 * shows for it: the computer's notice, an unreadable row, a disconnect under
 * way, or an answered credential that cannot be used. Null when only the probe
 * has something to say. A standing's cause is a host code and is never part of
 * the sentence.
 */
export function profileStatusText(profile: ProfileStatusSource): string | null {
  const notice = profile.personNotice;
  if (notice !== null && notice !== undefined) return NOTICE_TEXT[notice];
  if (profile.readability?.kind === "unreadable") return "Unreadable profile";
  if (profile.presence?.kind === "revoking") {
    return profileRevocationText(profile.presence.cause);
  }
  const standing = profile.credentialHome?.standing;
  if (
    standing === undefined ||
    standing.observation.status === "unknown" ||
    standing.material === null ||
    standing.material === "usable"
  ) {
    return null;
  }
  return CREDENTIAL_STANDING_TEXT[standing.material];
}

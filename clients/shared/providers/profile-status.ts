import type { CredentialStanding } from "@traycer/protocol/host/provider-credential-home-schemas";
import type {
  ProviderProfile,
  ProviderProfilePersonNotice,
} from "@traycer/protocol/host/provider-schemas";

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

export const PERSON_NOTICE_TEXT: Readonly<
  Record<ProviderProfilePersonNotice, string>
> = {
  "needs-sign-in": "Needs a sign-in",
  waiting: "Not ready yet",
};

export const NOT_ON_THIS_COMPUTER_YET_TEXT = "Not on this computer yet";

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
 * Where an account with no home on the answering host is missing.
 * `offersSignIns` is the list's own flag: only a computer that offers
 * sign-ins by itself is named a computer.
 */
export function profileMissingHomeText(offersSignIns: boolean): string {
  return offersSignIns
    ? NOT_ON_THIS_COMPUTER_YET_TEXT
    : "Not on this device yet";
}

/**
 * The account's own word, apart from a missing home: the computer's notice, an
 * unreadable row, a disconnect under way, or a credential standing that is
 * unanswered or cannot be used. A standing's cause is a host code and is never
 * part of the sentence.
 */
export function profileAccountStatusText(
  profile: ProfileStatusSource,
): string | null {
  const notice = profile.personNotice;
  if (notice !== null && notice !== undefined)
    return PERSON_NOTICE_TEXT[notice];
  if (profile.readability?.kind === "unreadable") return "Unreadable profile";
  if (profile.presence?.kind === "revoking") {
    return profileRevocationText(profile.presence.cause);
  }
  const standing = profile.credentialHome?.standing;
  if (standing === undefined) return null;
  if (standing.observation.status === "unknown" || standing.material === null) {
    return "Unknown";
  }
  return standing.material === "usable"
    ? null
    : CREDENTIAL_STANDING_TEXT[standing.material];
}

/**
 * What an account says ahead of its sign-in probe, in the one word every
 * surface shows for it: its own word, else where it is missing. Null when
 * only the probe has something to say.
 */
export function profileStatusText(
  profile: ProfileStatusSource,
  offersSignIns: boolean,
): string | null {
  const status = profileAccountStatusText(profile);
  if (status !== null) return status;
  return profile.presence?.kind === "no-home"
    ? profileMissingHomeText(offersSignIns)
    : null;
}

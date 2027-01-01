import { isSyncedProviderProfile as profileUsesRecord } from "@traycer-clients/shared/host-client/profile-record-actions";
import {
  CREDENTIAL_STANDING_TEXT,
  profileAccountStatusText,
  profileMissingHomeText,
  profileRevocationText,
  profileStatusText,
} from "@traycer-clients/shared/providers/profile-status";
import type {
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { providerSupportsManagedProfiles } from "@traycer/protocol/host/provider-profile-inheritance";
import { accountForTraycerProfileId } from "@traycer/protocol/host/traycer-account-profile";
import {
  localSignInLabel,
  localSignInOnComputer,
} from "@traycer/protocol/host/agent/gui/profile-label";

/**
 * Canonical provider-profile identity model (multi-profile UX overhaul):
 * commit-id semantics, ambient display, ordering, status text, and chip/dot
 * projection inputs, consumed by the picker, settings, rate-limit, and
 * composer surfaces. One source of truth so none of them re-derive this
 * independently.
 */

/**
 * A profile's commit id: `null` for the local sign-in,
 * its own `profileId` otherwise. The wire array's ambient row keys itself by
 * the literal "ambient" sentinel; every run/session-level profileId
 * (composer selection, rate-limit switching, ...) uses `null` for the same
 * concept - never the wire sentinel.
 */
export function profileCommitId(profile: ProviderProfile): string | null {
  return profile.kind === "ambient" ? null : profile.profileId;
}

/** Every one-sign-in screen of Providers and the Add and Sign in again dialogs is drawn only when true. */
export function listOffersSignIns(
  list: { readonly offersSignIns?: boolean } | undefined,
): boolean {
  return list?.offersSignIns === true;
}

export { profileUsesRecord };

export type RemovedProviderProfile = NonNullable<
  ProvidersListResponse["removedProfiles"]
>[number];

const NO_REMOVED_PROFILES: readonly RemovedProviderProfile[] = [];

/** An older computer sends none. */
export function removedProfilesForProvider(
  list:
    | { readonly removedProfiles?: readonly RemovedProviderProfile[] }
    | undefined,
  providerId: string | null,
): readonly RemovedProviderProfile[] {
  const removed = list?.removedProfiles;
  if (removed === undefined || providerId === null) return NO_REMOVED_PROFILES;
  const forProvider = removed.filter(
    (entry) => entry.providerId === providerId,
  );
  return forProvider.length === 0 ? NO_REMOVED_PROFILES : forProvider;
}

/** An id more than one row lists is `unknown`, never guessed. */
export type ProfilePinResolution =
  | { readonly kind: "row"; readonly profile: ProviderProfile }
  | { readonly kind: "removed" }
  | { readonly kind: "terminal"; readonly label?: string }
  | { readonly kind: "unknown" };

const UNKNOWN_PIN: ProfilePinResolution = { kind: "unknown" };
const REMOVED_PIN: ProfilePinResolution = { kind: "removed" };

export function resolveProfilePin(
  profiles: readonly ProviderProfile[],
  removedProfiles: readonly RemovedProviderProfile[],
  pinnedId: string | null,
): ProfilePinResolution {
  if (pinnedId === null) return resolveTerminalPin(profiles);
  const listing = profiles.filter(
    (profile) =>
      profileCommitId(profile) === pinnedId ||
      profile.aliases?.includes(pinnedId) === true,
  );
  if (listing.length === 1) return { kind: "row", profile: listing[0] };
  if (listing.length > 1) return UNKNOWN_PIN;
  const removed = removedProfiles.some(
    (entry) => entry.profileId === pinnedId || entry.aliases.includes(pinnedId),
  );
  return removed ? REMOVED_PIN : UNKNOWN_PIN;
}

/** The matching profile describes a pinned local login without changing its launch id. */
export function resolvePickerProfilePin(
  profiles: readonly ProviderProfile[],
  removedProfiles: readonly RemovedProviderProfile[],
  pinnedId: string | null,
  localPinLabel: string | null,
): ProfilePinResolution {
  const pin = resolveProfilePin(profiles, removedProfiles, pinnedId);
  if (pin.kind !== "terminal") return pin;
  if (localPinLabel !== null) return { ...pin, label: localPinLabel };
  const match = profiles.find(
    (profile) => profile.terminalOnThisComputer === true,
  );
  return match === undefined ? pin : { kind: "row", profile: match };
}

function resolveTerminalPin(
  profiles: readonly ProviderProfile[],
): ProfilePinResolution {
  const ambient = profiles.find((profile) => profile.kind === "ambient");
  return ambient === undefined
    ? { kind: "terminal" }
    : { kind: "row", profile: ambient };
}

/**
 * Always for a removed pin, so it reads "Was removed" rather than becoming the
 * Terminal pin when a model is chosen, and for a pin the provider's answered
 * list does not resolve, so it reads "Unavailable" whatever the row count.
 * A Traycer account is always shown, a lone one too: it says who pays.
 * `profiles` is `undefined` while the list has not answered for the provider:
 * no pin is unresolved yet. `providerId` is the CLI id (`claude-code`).
 */
export function profileDropdownShown(
  providerId: string | null,
  profiles: readonly ProviderProfile[] | undefined,
  removedProfiles: readonly RemovedProviderProfile[],
  pinnedId: string | null,
): boolean {
  const pin = resolveProfilePin(profiles ?? [], removedProfiles, pinnedId);
  if (pin.kind === "removed") return true;
  if (profiles === undefined) return false;
  if (pin.kind === "unknown") return true;
  return (
    profiles.length >= profileDropdownMinimumRows(providerId) ||
    profiles.some(isTraycerAccountRow)
  );
}

/** A row that says who pays for a Traycer chat. It is no login. */
export function isTraycerAccountRow(
  profile: Pick<ProviderProfile, "profileId">,
): boolean {
  return accountForTraycerProfileId(profile.profileId) !== null;
}

export function profileDropdownMinimumRows(providerId: string | null): number {
  return providerId !== null && providerSupportsManagedProfiles(providerId)
    ? 1
    : 2;
}

export function resolvedProfileRow(
  profiles: readonly ProviderProfile[],
  removedProfiles: readonly RemovedProviderProfile[],
  pinnedId: string | null,
): ProviderProfile | null {
  const resolution = resolveProfilePin(profiles, removedProfiles, pinnedId);
  return resolution.kind === "row" ? resolution.profile : null;
}

export function profileTerminalAccountLine(
  profile: ProviderProfile,
  computerName: string | null,
): string | null {
  if (profile.kind === "ambient" || profile.terminalOnThisComputer !== true) {
    return null;
  }
  return localSignInOnComputer(computerName);
}

const NO_OTHER_NAMES: readonly string[] = [];

export function profileOtherNames(profile: ProviderProfile): readonly string[] {
  return profile.otherNames ?? NO_OTHER_NAMES;
}

export function profileDisplayLabel(
  profile: Pick<ProviderProfile, "kind" | "label">,
): string {
  return profile.kind === "ambient"
    ? localSignInLabel(profile.label)
    : profile.label;
}

/**
 * A row-level admission verdict overlaid onto a profile row by a caller that
 * has its own reason to forbid picking a particular profile.
 * Independent of a profile's own auth status - `profileRowStatusSuffix`
 * still renders "Signed out"/"Unavailable" alongside a `disabled` row.
 */
export interface ProfileRowAdmission {
  readonly disabled: boolean;
  readonly reason: string | null;
}

export function profileAuthStatusText(profile: ProviderProfile): string {
  if (profile.auth.status === "authenticated") return "Signed in";
  if (profile.auth.status === "configured") return "Configured";
  if (profile.auth.status === "unauthenticated") return "Signed out";
  if (profile.auth.status === "unavailable") return "Unavailable";
  return "Unknown";
}

/**
 * Host-reported inventory health, independent of whether usage is observable.
 * A standing's cause is a host code: it stays in the row's attributes.
 */
export function profileInventoryNotice(
  profile: ProviderProfile,
): string | null {
  if (profile.readability?.kind === "unreadable") {
    const reason = profile.readability.reason;
    return reason === null
      ? "Unreadable profile"
      : `Unreadable profile: ${reason}`;
  }
  if (profile.presence?.kind === "revoking") {
    return profileRevocationText(profile.presence.cause);
  }
  const standing = profile.credentialHome?.standing;
  if (standing === undefined) {
    if (
      profile.auth.status === "authenticated" ||
      profile.auth.status === "configured"
    )
      return null;
    return profileAuthStatusText(profile);
  }
  if (standing.observation.status === "unknown" || standing.material === null) {
    return "Status unknown";
  }
  return standing.material === "usable"
    ? null
    : CREDENTIAL_STANDING_TEXT[standing.material];
}

/**
 * The status badge and the line under it. The badge is the word the chooser
 * and the CLI list show (`profileStatusText`), else `probeText`, the surface's
 * reading of the sign-in probe. The line carries only what the badge leaves
 * out: where the account is missing, or an unreadable row's reason.
 */
export function profileInventorySummary(
  profile: ProviderProfile,
  offersSignIns: boolean,
  probeText: string,
): {
  readonly badge: string;
  readonly detail: string | null;
} {
  const status = profileAccountStatusText(profile);
  const missingHome =
    profile.presence?.kind === "no-home"
      ? profileMissingHomeText(offersSignIns)
      : null;
  if (status === null) return { badge: missingHome ?? probeText, detail: null };
  if (missingHome !== null) return { badge: status, detail: missingHome };
  // The computer's word for the person replaces the status words, detail included.
  const showsUnreadableReason =
    (profile.personNotice === null || profile.personNotice === undefined) &&
    profile.readability?.kind === "unreadable" &&
    profile.readability.reason !== null;
  return {
    badge: status,
    detail: showsUnreadableReason ? profileInventoryNotice(profile) : null,
  };
}

/** A disabled account no agent can run on: the composer's Send hint, and the reason its pick is refused. */
export const PROFILE_DISABLED_HINT =
  "Profile disabled — enable it or choose another profile";

/** A `waiting` account settles by itself, and a Traycer one is no login: no surface offers a sign-in over it. */
export function profileSignInWithheld(profile: ProviderProfile): boolean {
  return profile.personNotice === "waiting" || isTraycerAccountRow(profile);
}

/** A sign-in reconnects this account: the computer asks for one, or its probe reads signed out. */
export function profileSignInReconnects(profile: ProviderProfile): boolean {
  return (
    profile.personNotice === "needs-sign-in" ||
    profile.auth.status === "unauthenticated"
  );
}

export const profilePickerSections = [
  "At limit",
  "Needs sign-in",
  "Disabled",
] as const;
export type ProfilePickerSection = (typeof profilePickerSections)[number];

/** Where the model picker lists an account it cannot use as it is; null lists it with the usable ones. */
export function profilePickerSection(
  profile: ProviderProfile,
): ProfilePickerSection | null {
  if (!profile.enabled) return "Disabled";
  if (profileSignInWithheld(profile)) return null;
  if (profileSignInReconnects(profile)) return "Needs sign-in";
  // A cap on one model family leaves the account usable on other models.
  if (
    profile.rateLimitStatus === "hard_limit" &&
    (profile.rateLimitLimitedScopes === null ||
      profile.rateLimitLimitedScopes.some(
        (scope) => scope.severity === "hard_limit" && scope.family === null,
      ))
  ) {
    return "At limit";
  }
  return null;
}

/** Semantic identity of a rendered inventory row, shared across both surfaces. */
export function profileInventoryAttributes(profile: ProviderProfile) {
  return {
    "data-provider-profile-id": profile.profileId,
    "data-provider-profile-kind": profile.kind,
    "data-provider-profile-label": profile.label,
    "data-provider-profile-auth-status": profile.auth.status,
    "data-provider-profile-standing": JSON.stringify(
      profile.credentialHome?.standing ?? null,
    ),
    "data-provider-profile-presence": JSON.stringify(profile.presence ?? null),
    "data-provider-profile-readability": JSON.stringify(
      profile.readability ?? null,
    ),
  };
}

// Dropdown row status suffix: null for a healthy profile (nothing to announce
// beyond its name), else the words the Settings profile row and the CLI list
// show for the same row: the account's own status ahead of its sign-in probe.
export function profileRowStatusSuffix(
  profile: ProviderProfile,
  offersSignIns: boolean,
): string | null {
  const status = profileStatusText(profile, offersSignIns);
  if (status !== null) return status;
  if (profile.auth.status === "unauthenticated") return "Signed out";
  if (profile.auth.status === "unavailable") return "Unavailable";
  return null;
}

export function profileEnablementTooltipText(
  enabled: boolean,
  disabledReason: string | null,
): string {
  if (disabledReason !== null) return disabledReason;
  return enabled
    ? "Enabled: agents can use this profile."
    : "Disabled: agents can’t use this profile.";
}

/**
 * Why this profile's enable switch is held, or null when it may move.
 *
 * A provider that is off holds every profile control (`providerHostBlockLabel`
 * says so), with one exception it cannot do without: the host refuses to turn
 * a provider on while none of its profiles is on, so with every profile off,
 * turning one on is the step the provider's own switch is waiting for. That
 * single move stays open; nothing else does until the provider is on.
 */
export function profileEligibilityToggleDisabledReason(
  providerEnabled: boolean,
  providerLabel: string,
  profile: ProviderProfile,
  profiles: readonly ProviderProfile[],
): string | null {
  if (!providerEnabled) {
    const anyEnabled = profiles.some((candidate) => candidate.enabled);
    return anyEnabled
      ? `${providerLabel} is turned off. Turn it on to change its profiles.`
      : null;
  }
  if (profileUsesRecord(profile)) return null;
  if (!profile.enabled) return null;
  return profiles.some(
    (candidate) =>
      candidate.profileId !== profile.profileId && candidate.enabled,
  )
    ? null
    : "Enable another profile before disabling this one.";
}

export function eligibleProfilesForShortcut(
  profiles: readonly ProviderProfile[],
  profileEnablementPending: (profileId: string | null) => boolean,
  admissionByProfileId: ReadonlyMap<string | null, ProfileRowAdmission> | null,
): ProviderProfile[] {
  return profiles.filter((profile) => {
    const commitId = profileCommitId(profile);
    return (
      profile.enabled &&
      !profileEnablementPending(commitId) &&
      admissionByProfileId?.get(commitId)?.disabled !== true
    );
  });
}

/** The profile a fresh section instance (new provider, or first mount) should
 *  select - first in the host's stable order. `null` when the provider
 *  reports no profiles (callers don't render profile-scoped UI then anyway). */
export function defaultSelectedProfileId(
  profiles: readonly ProviderProfile[],
): string | null {
  const first = profiles.at(0);
  return first === undefined ? null : profileCommitId(first);
}

export function duplicateProfileLabel(
  profile: ProviderProfile,
  profiles: readonly ProviderProfile[],
): string | null {
  if (profile.duplicateOfProfileId === null) return null;
  const duplicate = profiles.find(
    (candidate) => candidate.profileId === profile.duplicateOfProfileId,
  );
  if (duplicate === undefined) return "another profile";
  return profileDisplayLabel(duplicate);
}

/** Chip/dot projection input shared by the rail's corner badge, the trigger's
 *  corner badge, and any other surface that renders an `AccentDot` for a
 *  resolved profile. */
export interface ProfileAccentDotInput {
  readonly profileId: string;
  readonly accentColor: string | null;
  readonly label: string;
}

export function profileAccentDotInput(
  profile: ProviderProfile,
): ProfileAccentDotInput {
  return {
    profileId: profile.profileId,
    accentColor: profile.accentColor,
    label: profileDisplayLabel(profile),
  };
}

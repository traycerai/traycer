import type { ProviderNativeAccountSelector } from "@traycer/protocol/host/provider-native-schemas";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  removedProfilesForProvider,
  resolveProfilePin,
  type ProfilePinResolution,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import { useProvidersList } from "@/hooks/providers/use-providers-list-query";

export const ANTIGRAVITY_TERMINAL_SHARED_SCOPE_NOTICE =
  "Changes to this Terminal account edit ~/.gemini and also reach your other agy sessions.";

export interface AntigravityAccountTabContext {
  readonly state: ProviderCliState;
  readonly selectedProfileId: string | null;
  readonly onSelectedProfileIdChange: (profileId: string | null) => void;
  readonly onAddProfile: (() => void) | null;
  readonly canAddProfile: boolean;
  /** Why Add is held, as the Profiles tab says it; `null` when it is not. */
  readonly addProfileDisabledReason: string | null;
  readonly profileEnablementAvailable: boolean;
  readonly profileEnablementPending: (profileId: string | null) => boolean;
  readonly onSetProfileEnabled: (
    profileId: string | null,
    enabled: boolean,
  ) => void;
}

export interface AntigravityAccountSelection {
  readonly pin: ProfilePinResolution;
  readonly selectedProfile: ProviderProfile | null;
  readonly account: ProviderNativeAccountSelector | null;
  readonly isTerminalSharedScope: boolean;
}

/**
 * Whether two resolved accounts are the same one; `null` is an accountless
 * provider's. A dialog opened for one account closes when the tab re-resolves
 * to another, so its write never reaches an account it was not opened for.
 */
export function sameAntigravityAccount(
  a: ProviderNativeAccountSelector | null,
  b: ProviderNativeAccountSelector | null,
): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === "terminal" || b.kind === "terminal") return a.kind === b.kind;
  return a.profileId === b.profileId;
}

function accountSelectorForProfile(
  profile: ProviderProfile,
): ProviderNativeAccountSelector {
  return profile.kind === "ambient"
    ? { kind: "terminal" }
    : { kind: "managed", profileId: profile.profileId };
}

/**
 * Resolves the active Antigravity account for native MCP / Plugins / Skills
 * tabs without ever falling through to the Terminal account when a specific
 * `selectedProfileId` is removed or unknown, or when no profiles exist.
 */
export function resolveAntigravityAccountSelection(args: {
  readonly profiles: readonly ProviderProfile[];
  readonly removedProfiles: readonly RemovedProviderProfile[];
  readonly selectedProfileId: string | null;
}): AntigravityAccountSelection {
  const { profiles, removedProfiles, selectedProfileId } = args;
  const pin = resolveProfilePin(profiles, removedProfiles, selectedProfileId);
  if (pin.kind === "row") {
    const profile = pin.profile;
    return {
      pin,
      selectedProfile: profile,
      account: accountSelectorForProfile(profile),
      isTerminalSharedScope:
        profile.kind === "ambient" || profile.terminalOnThisComputer === true,
    };
  }
  if (
    selectedProfileId === null &&
    pin.kind === "terminal" &&
    profiles.length > 0
  ) {
    const matched = profiles.find(
      (profile) => profile.terminalOnThisComputer === true,
    );
    const chosen = matched ?? profiles[0];
    return {
      pin: { kind: "row", profile: chosen },
      selectedProfile: chosen,
      account: accountSelectorForProfile(chosen),
      isTerminalSharedScope:
        chosen.kind === "ambient" || chosen.terminalOnThisComputer === true,
    };
  }
  return {
    pin,
    selectedProfile: null,
    account: null,
    isTerminalSharedScope: false,
  };
}

export function useAntigravityAccountSelection(
  context: AntigravityAccountTabContext | null,
): AntigravityAccountSelection | null {
  const providersList = useProvidersList({
    enabled: context !== null,
    subscribed: true,
  }).data;
  if (context === null) return null;
  const removedProfiles = removedProfilesForProvider(
    providersList,
    context.state.providerId,
  );
  return resolveAntigravityAccountSelection({
    profiles: context.state.profiles,
    removedProfiles,
    selectedProfileId: context.selectedProfileId,
  });
}

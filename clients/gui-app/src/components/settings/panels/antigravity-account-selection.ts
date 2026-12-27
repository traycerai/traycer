import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host";
import { negotiatedVersionMeetsRequirement } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { ProviderNativeAccountSelector } from "@traycer/protocol/host/provider-native-schemas";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  useHostMethodSchemaVersion,
  useHostMethodSupport,
} from "@/hooks/host/use-host-supports-method";
import {
  resolveProfilePin,
  type ProfilePinResolution,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";

export const ANTIGRAVITY_TERMINAL_SHARED_SCOPE_NOTICE =
  "Changes to this local sign-in also affect Antigravity outside Traycer on this computer.";

export interface AntigravityAccountTabContext {
  readonly state: ProviderCliState;
  /** The provider's removed profiles, from the list the panel already reads. */
  readonly removedProfiles: readonly RemovedProviderProfile[];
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
  /** The viewed computer's display name when an environment page picks it. */
  readonly computerName: string | null;
}

export interface AntigravityAccountSelection {
  readonly pin: ProfilePinResolution;
  readonly selectedProfile: ProviderProfile | null;
  readonly account: ProviderNativeAccountSelector | null;
  readonly isTerminalSharedScope: boolean;
}

export function accountSelectorForProfile(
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

/**
 * The account an Antigravity native tab acts on; `null` for an accountless
 * provider's tab, which reads nothing to answer it.
 */
export function antigravityAccountSelectionFor(
  context: AntigravityAccountTabContext | null,
): AntigravityAccountSelection | null {
  if (context === null) return null;
  return resolveAntigravityAccountSelection({
    profiles: context.state.profiles,
    removedProfiles: context.removedProfiles,
    selectedProfileId: context.selectedProfileId,
  });
}

/**
 * The identity of the account a tab acts on. A tab keys its account-owned
 * body by it, so a re-resolve to another account remounts the body: a dialog
 * opened for the first account closes, and its write never reaches the other.
 */
export function antigravityAccountKey(
  context: AntigravityAccountTabContext | null,
): string {
  const account = antigravityAccountSelectionFor(context)?.account ?? null;
  if (account === null) return "none";
  return account.kind === "terminal"
    ? "terminal"
    : `managed:${account.profileId}`;
}

export function useAntigravityAccountTabsAllowed(
  hostId: string | null,
): boolean {
  const listVersion = useHostMethodSchemaVersion(hostId, "providers.list");
  const mutateVersion = useHostMethodSchemaVersion(
    hostId,
    "providers.nativeMutate",
  );
  const mutateSupport = useHostMethodSupport(hostId, "providers.nativeMutate");
  if (mutateSupport === false) return false;
  if (
    listVersion !== null &&
    !negotiatedVersionMeetsRequirement(
      listVersion,
      ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
    )
  ) {
    return false;
  }
  if (
    mutateVersion !== null &&
    !negotiatedVersionMeetsRequirement(
      mutateVersion,
      ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
    )
  ) {
    return false;
  }
  return true;
}

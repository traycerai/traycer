import type { ProviderNativeAccountSelector } from "@traycer/protocol/host/provider-native-schemas";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { profileCommitId } from "@/components/providers/provider-profile-model";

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
  readonly selectedProfile: ProviderProfile | null;
  readonly account: ProviderNativeAccountSelector | null;
  readonly isTerminalSharedScope: boolean;
}

const NO_ACCOUNT: AntigravityAccountSelection = {
  selectedProfile: null,
  account: null,
  isTerminalSharedScope: false,
};

function selectionForProfile(
  profile: ProviderProfile,
): AntigravityAccountSelection {
  return {
    selectedProfile: profile,
    account:
      profile.kind === "ambient"
        ? { kind: "terminal" }
        : { kind: "managed", profileId: profile.profileId },
    isTerminalSharedScope:
      profile.kind === "ambient" || profile.terminalOnThisComputer === true,
  };
}

/**
 * Resolves the active Antigravity account for native MCP / Plugins / Skills
 * tabs without ever falling through to the Terminal account when a specific
 * `selectedProfileId` is not listed, or when no profiles exist.
 */
export function resolveAntigravityAccountSelection(args: {
  readonly profiles: readonly ProviderProfile[];
  readonly selectedProfileId: string | null;
}): AntigravityAccountSelection {
  const { profiles, selectedProfileId } = args;
  if (selectedProfileId !== null) {
    const listed = profiles.filter(
      (profile) => profileCommitId(profile) === selectedProfileId,
    );
    return listed.length === 1 ? selectionForProfile(listed[0]) : NO_ACCOUNT;
  }
  const chosen =
    profiles.find((profile) => profile.kind === "ambient") ??
    profiles.find((profile) => profile.terminalOnThisComputer === true) ??
    profiles.at(0);
  return chosen === undefined ? NO_ACCOUNT : selectionForProfile(chosen);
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

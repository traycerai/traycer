import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { PROVIDER_DISPLAY_NAMES } from "@traycer/protocol/host/provider-schemas";
import {
  ProfileDropdown,
  type ProfileDropdownShortcutHint,
} from "@/components/providers/profile-dropdown";
import {
  ownLoginLabel,
  profileCommitId,
  profileEligibilityToggleDisabledReason,
} from "@/components/providers/provider-profile-model";
import { usePersonalHostName } from "@/components/settings/personal/personal-page-context";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { UNRELEASED_FEATURES_ENABLED } from "@/unreleased-features";
import {
  ANTIGRAVITY_TERMINAL_SHARED_SCOPE_NOTICE,
  type AntigravityAccountSelection,
  type AntigravityAccountTabContext,
} from "./antigravity-account-selection";

function noProfileShortcutHint(): ProfileDropdownShortcutHint | null {
  return null;
}

export function AntigravityAccountScopeBar(props: {
  readonly context: AntigravityAccountTabContext;
  readonly selection: AntigravityAccountSelection;
  readonly surfaceLabel: "MCP servers" | "plugins" | "skills";
}): ReactNode {
  const { context, selection, surfaceLabel } = props;
  const { state } = context;
  const pick = useEnvironmentPick();
  const personalHostName = usePersonalHostName();
  const hostName = pick.kind === "local" ? pick.hostName : personalHostName;
  const providerLabel = PROVIDER_DISPLAY_NAMES[state.providerId];
  const ownLogin = ownLoginLabel(providerLabel, hostName);
  // Named the way the Profiles tab names them.
  const labelledProfiles = UNRELEASED_FEATURES_ENABLED
    ? state.profiles.map((profile) =>
        profile.kind === "ambient" ? { ...profile, label: ownLogin } : profile,
      )
    : state.profiles;
  const addProfileDisabled = !context.canAddProfile;
  const activeProfileId =
    selection.selectedProfile === null
      ? context.selectedProfileId
      : profileCommitId(selection.selectedProfile);

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-border/60 p-3"
      data-testid="antigravity-account-scope-bar"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-ui-xs font-medium text-muted-foreground">
          Account
        </span>
      </div>
      {labelledProfiles.length > 0 ? (
        <ProfileDropdown
          providerLabel={providerLabel}
          profiles={labelledProfiles}
          activeProfileId={activeProfileId}
          onSelectProfile={context.onSelectedProfileIdChange}
          onCreateProfile={context.onAddProfile}
          createProfileDisabled={addProfileDisabled}
          createProfileDisabledReason={
            addProfileDisabled
              ? (context.addProfileDisabledReason ?? undefined)
              : undefined
          }
          shortcutHintForIndex={noProfileShortcutHint}
          contentContainer={null}
          onCloseAutoFocus={null}
          usagePresentation={null}
          profileEnablementPending={context.profileEnablementPending}
          eligibilityControls={
            context.profileEnablementAvailable
              ? {
                  pending: context.profileEnablementPending,
                  disabledReason: (profile) =>
                    profileEligibilityToggleDisabledReason(
                      state.enabled,
                      providerLabel,
                      profile,
                      state.profiles,
                    ),
                  onSetEnabled: context.onSetProfileEnabled,
                }
              : null
          }
          admissionByProfileId={null}
          showTerminalBadge={!UNRELEASED_FEATURES_ENABLED}
        />
      ) : null}
      {selection.isTerminalSharedScope ? (
        <div
          role="note"
          data-testid="antigravity-terminal-shared-scope-notice"
          className="flex items-start gap-2 rounded-md border border-border/60 bg-muted/30 px-2.5 py-2 text-ui-xs text-muted-foreground"
        >
          <Info className="mt-0.5 size-3.5 shrink-0" />
          <span>{ANTIGRAVITY_TERMINAL_SHARED_SCOPE_NOTICE}</span>
        </div>
      ) : null}
      {selection.account === null ? (
        <p className="text-ui-xs text-muted-foreground">
          {labelledProfiles.length === 0
            ? `No accounts are available on this host to configure ${surfaceLabel}.`
            : `Select an active account above to view or edit its ${surfaceLabel}.`}
        </p>
      ) : null}
    </div>
  );
}

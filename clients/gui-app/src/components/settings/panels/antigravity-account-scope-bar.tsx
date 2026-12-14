import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { PROVIDER_DISPLAY_NAMES } from "@traycer/protocol/host/provider-schemas";
import {
  ProfileDropdown,
  type ProfileDropdownShortcutHint,
} from "@/components/providers/profile-dropdown";
import {
  listOffersSignIns,
  profileEligibilityToggleDisabledReason,
  type ProfilePinResolution,
} from "@/components/providers/provider-profile-model";
import { usePersonalHostName } from "@/components/settings/personal/personal-page-context";
import { useProvidersList } from "@/hooks/providers/use-providers-list-query";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import {
  ANTIGRAVITY_TERMINAL_SHARED_SCOPE_NOTICE,
  type AntigravityAccountSelection,
  type AntigravityAccountTabContext,
} from "./antigravity-account-selection";

function noProfileShortcutHint(): ProfileDropdownShortcutHint | null {
  return null;
}

function ownLoginLabel(providerLabel: string, hostName: string | null): string {
  return hostName === null
    ? `${providerLabel}'s own login`
    : `${providerLabel}'s own login on ${hostName}`;
}

function labelledPin(
  pin: ProfilePinResolution,
  ownLogin: string,
): ProfilePinResolution {
  if (pin.kind !== "row" || pin.profile.kind !== "ambient") return pin;
  return { kind: "row", profile: { ...pin.profile, label: ownLogin } };
}

export function AntigravityAccountScopeBar(props: {
  readonly context: AntigravityAccountTabContext;
  readonly selection: AntigravityAccountSelection;
  readonly surfaceLabel: "MCP servers" | "plugins" | "skills";
  /** The tab only lists: the bar says nothing about changing what it lists. */
  readonly listOnly: boolean;
}): ReactNode {
  const { context, selection, surfaceLabel, listOnly } = props;
  const { state } = context;
  const pick = useEnvironmentPick();
  const personalHostName = usePersonalHostName();
  const hostName = pick.kind === "local" ? pick.hostName : personalHostName;
  const providersList = useProvidersList({
    enabled: true,
    subscribed: true,
  }).data;
  const offersSignIns = listOffersSignIns(providersList);
  const providerLabel = PROVIDER_DISPLAY_NAMES[state.providerId];
  const ownLogin = ownLoginLabel(providerLabel, hostName);
  const labelledProfiles = state.profiles.map((profile) =>
    profile.kind === "ambient" ? { ...profile, label: ownLogin } : profile,
  );
  const addProfileDisabled = !context.canAddProfile;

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
          unresolvedTriggerProfile={null}
          providerLabel={providerLabel}
          profiles={labelledProfiles}
          pin={labelledPin(selection.pin, ownLogin)}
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
          showTerminalBadge={false}
          terminalComputerName={hostName}
          offersSignIns={offersSignIns}
        />
      ) : null}
      {selection.isTerminalSharedScope && !listOnly ? (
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
          {noAccountLine(labelledProfiles.length > 0, surfaceLabel, listOnly)}
        </p>
      ) : null}
    </div>
  );
}

function noAccountLine(
  hasAccounts: boolean,
  surfaceLabel: string,
  listOnly: boolean,
): string {
  if (!hasAccounts) {
    return listOnly
      ? "No accounts are available on this host."
      : `No accounts are available on this host to configure ${surfaceLabel}.`;
  }
  return listOnly
    ? `Select an active account above to view its ${surfaceLabel}.`
    : `Select an active account above to view or edit its ${surfaceLabel}.`;
}

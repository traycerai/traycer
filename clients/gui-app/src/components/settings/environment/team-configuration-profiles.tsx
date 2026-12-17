import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { releasedManagedProfileValue } from "@traycer-clients/shared/environment/authn-environment-schemas";
import {
  providerProfileAccentColorSchema,
  type ProviderProfile,
  type ProviderProfileAccentColor,
} from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { ProfileDropdown } from "@/components/providers/profile-dropdown";
import {
  profileAuthStatusText,
  profileDisplayLabel,
  resolveProfilePin,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import { ProfileIdentity } from "@/components/settings/panels/provider-profile-scoped-section";
import { ProfileSummaryActions } from "@/components/settings/panels/profile-summary-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { ProfileEditDialogPresentation } from "@/components/settings/panels/profile-edit-dialog-presentation";
import { configurationProfileValueSchema } from "@/hooks/environment/team/configuration-item-values";
import { useConfigurationItemMutations } from "@/hooks/environment/team/use-configuration-item-mutations";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import { useEnvironmentCloudMutation } from "@/hooks/environment/use-environment-cloud";
import { environmentMutationKeys } from "@/lib/query-keys";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import type { EnvironmentAccountDropdown } from "./environment-local-sign-ins";
import {
  useCanEditConfiguration,
  useConfigurationSource,
  type ConfigurationSource,
} from "./configuration-source";

const NO_REMOVED_PROFILES: readonly RemovedProviderProfile[] = [];

/** Configuration profiles have no live auth or usage standing. */
function pickerProfile(item: ConfigurationItem): ProviderProfile {
  const value = configurationProfileValueSchema.parse(item.value);
  return {
    profileId: item.key,
    kind: "managed",
    label: value.name,
    accentColor: providerProfileAccentColorSchema
      .nullable()
      .catch(null)
      .parse(value.color),
    enabled: value.enabled,
    authType: "oauth",
    auth: { status: "unknown", badgeText: null, label: null, detail: null },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
  };
}

/** A viewer can inspect disabled profiles without changing their availability. */
export function ConfigurationProfiles(props: {
  readonly providerLabel: string;
  readonly profiles: readonly ConfigurationItem[];
  readonly accounts: EnvironmentAccountDropdown;
  readonly focusProfileKey: string | null;
  readonly onProfileSignIn: ((profileKey: string | null) => void) | undefined;
  readonly matchedHostProfile: (rowKey: string) => ProviderProfile | null;
  readonly renderProfileLimits: (rowKey: string) => ReactNode;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
}): ReactNode {
  const source = useConfigurationSource();
  const canEdit = useCanEditConfiguration();
  const queries = useQueryClient();
  const setEnabledPut = useEnvironmentCloudMutation({
    method: "environment.configuration.items.put",
    mutationKey: environmentMutationKeys.configurationItemsPut(),
    errorMessage: "Couldn't save these settings.",
    invalidateMethods: [],
  });
  const [pickedKey, setPickedKey] = useState<string | null>(
    props.focusProfileKey,
  );
  const [editOpen, setEditOpen] = useState(false);
  const [editSession, setEditSession] = useState(0);
  const selected = useShownConfigurationProfile(props.profiles, pickedKey);
  const startProfileSignIn = props.onProfileSignIn;
  const addProfile =
    startProfileSignIn === undefined ? null : () => startProfileSignIn(null);
  const renderAddProfileButton = (className: string): ReactNode =>
    addProfile === null ? null : (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className={className}
        onClick={addProfile}
      >
        Add a profile
      </Button>
    );
  if (selected === null)
    return (
      <>
        {renderAddProfileButton("self-start")}
        {props.accounts.standaloneLocalSignIns}
      </>
    );
  const profiles = props.profiles.map(pickerProfile);
  const value = configurationProfileValueSchema.parse(selected.value);
  const liveProfile = props.matchedHostProfile(selected.key);
  const setEnabled = (profileId: string | null, enabled: boolean): void => {
    if (!canEdit || source.kind !== "pool" || setEnabledPut.isPending) return;
    const item = props.profiles.find(
      (candidate) => candidate.key === profileId,
    );
    if (item === undefined) return;
    const environmentId = source.environmentId;
    const reread = (): void =>
      invalidateConfigurationReads(queries, environmentId, [
        "environment.configuration.items",
      ]);
    setEnabledPut.mutate(
      {
        environmentId,
        kind: "managed_profile",
        key: item.key,
        os: null,
        value: { ...releasedManagedProfileValue(item.value), enabled },
        revision: item.revision,
        from: null,
      },
      {
        onSuccess: (result) => {
          props.onOutcome(result);
          reread();
        },
        onError: reread,
      },
    );
  };
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-ui-sm font-medium text-foreground">Profiles</h2>
        {renderAddProfileButton("shrink-0")}
      </div>
      <ProfileDropdown
        unresolvedTriggerProfile={null}
        providerLabel={props.providerLabel}
        profiles={profiles}
        pin={resolveProfilePin(profiles, NO_REMOVED_PROFILES, selected.key)}
        onSelectProfile={setPickedKey}
        onCreateProfile={addProfile}
        createProfileDisabled={false}
        createProfileDisabledReason={undefined}
        shortcutHintForIndex={() => null}
        profileEnablementPending={() => setEnabledPut.isPending}
        contentContainer={null}
        onCloseAutoFocus={null}
        usagePresentation={null}
        eligibilityControls={{
          pending: () => setEnabledPut.isPending,
          disabledReason: () =>
            profileEnablementDisabledReason(canEdit, source),
          onSetEnabled: setEnabled,
        }}
        admissionByProfileId={null}
        showTerminalBadge={false}
        terminalComputerName={null}
        offersSignIns={false}
        accountDetails={props.accounts.accountDetails}
        localSignIns={props.accounts.localSignIns}
      />
      {props.accounts.accountDetails.has(selected.key) ? (
        <p className="text-ui-xs text-muted-foreground">
          {props.accounts.accountDetails.get(selected.key)}
        </p>
      ) : null}
      <ProfileSummaryActions
        onManage={
          canEdit
            ? () => {
                setEditSession(editSession + 1);
                setEditOpen(true);
              }
            : null
        }
        managementHeldReason={null}
        manageHint="Change the profile name and accent color, or remove this profile."
      >
        <ConfigurationProfileSummary
          accountIdentity={value.accountIdentity}
          liveProfile={liveProfile}
        />
        {props.onProfileSignIn === undefined ? null : (
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="shrink-0"
            onClick={() => props.onProfileSignIn?.(selected.key)}
          >
            Sign in again
          </Button>
        )}
      </ProfileSummaryActions>
      {props.renderProfileLimits(selected.key)}
      {canEdit ? (
        <ConfigurationProfileEditor
          key={`${selected.key}:${editSession}`}
          item={selected}
          profiles={profiles}
          open={editOpen}
          onOpenChange={setEditOpen}
          onOutcome={props.onOutcome}
        />
      ) : null}
    </section>
  );
}

function ConfigurationProfileSummary(props: {
  readonly accountIdentity: string | null;
  readonly liveProfile: ProviderProfile | null;
}): ReactNode {
  const { accountIdentity, liveProfile } = props;
  if (liveProfile === null) {
    return accountIdentity === null ? null : (
      <p className="min-w-0 flex-auto whitespace-normal break-words text-ui-xs text-muted-foreground">
        {accountIdentity}
      </p>
    );
  }
  const identityNode = renderConfigurationIdentity(
    liveProfile,
    accountIdentity,
  );
  const statusBadge =
    liveProfile.auth.status === "unknown" ? null : (
      <Badge variant="outline" size="xs" wrap className="shrink-0">
        {profileAuthStatusText(liveProfile)}
      </Badge>
    );
  const planChip = renderProfilePlanChip(liveProfile.identity?.tier ?? null);
  if (identityNode === null && statusBadge === null && planChip === null) {
    return null;
  }
  return (
    <div className="flex min-w-0 flex-auto flex-wrap items-center gap-x-2 gap-y-1 text-ui-xs text-muted-foreground">
      {identityNode}
      {statusBadge}
      {planChip}
    </div>
  );
}

function renderConfigurationIdentity(
  liveProfile: ProviderProfile,
  accountIdentity: string | null,
): ReactNode {
  const email = liveProfile.identity?.email ?? null;
  if (email !== null) {
    return (
      <ProfileIdentity key={liveProfile.profileId} profile={liveProfile} />
    );
  }
  if (accountIdentity === null) return null;
  return (
    <span className="min-w-0 flex-auto whitespace-normal break-words">
      {accountIdentity}
    </span>
  );
}

function renderProfilePlanChip(tier: string | null): ReactNode {
  if (tier === null || tier.length === 0) return null;
  return (
    <TooltipWrapper label={tier} side="top" sideOffset={undefined} align="end">
      <Badge
        variant="outline"
        size="xs"
        className="max-w-[min(28vw,14rem)] shrink-0"
      >
        <span className="truncate">{tier}</span>
      </Badge>
    </TooltipWrapper>
  );
}

function profileEnablementDisabledReason(
  canEdit: boolean,
  source: ConfigurationSource,
): string | null {
  if (canEdit) return null;
  if (source.kind === "pool" && source.transportReadOnly) {
    return "Switch to a Personal computer to change this.";
  }
  return "You have view-only access.";
}

/**
 * The profile the picker shows: the person's pick, else the one it first showed, kept until it is
 * gone, so a profile that arrives ahead of it in the list never takes the switch or Manage from
 * under the person. A list with no profile forgets it.
 */
function useShownConfigurationProfile(
  profiles: readonly ConfigurationItem[],
  pickedKey: string | null,
): ConfigurationItem | null {
  const [shownKey, setShownKey] = useState<string | null>(null);
  const selected =
    profiles.find((item) => item.key === pickedKey) ??
    profiles.find((item) => item.key === shownKey) ??
    profiles.at(0) ??
    null;
  const nextShownKey = pickedKey === null ? (selected?.key ?? null) : shownKey;
  if (nextShownKey !== shownKey) setShownKey(nextShownKey);
  return selected;
}

function ConfigurationProfileEditor(props: {
  readonly item: ConfigurationItem;
  readonly profiles: readonly ProviderProfile[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
}): ReactNode {
  const source = useConfigurationSource();
  const { put, remove } = useConfigurationItemMutations();
  // The fields and this person's edits are one snapshot: a save names the baseline's
  // revision, so an edit over a teammate's change is refused. A picked color is never
  // null, so null means untouched.
  const [baseline, setBaseline] = useState(props.item);
  const [adoptNext, setAdoptNext] = useState(false);
  const [labelOverride, setLabel] = useState<string | null>(null);
  const [accentColorOverride, setAccentColor] =
    useState<ProviderProfileAccentColor | null>(null);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const profile = pickerProfile(baseline);
  const label = labelOverride ?? profile.label;
  const accentColor = accentColorOverride ?? profile.accentColor;
  const trimmedLabel = label.trim();
  const invalid = trimmedLabel.length === 0 || trimmedLabel.length > 64;
  const changed =
    (labelOverride !== null && trimmedLabel !== profile.label) ||
    (accentColorOverride !== null &&
      accentColorOverride !== profile.accentColor);
  if (props.item.revision !== baseline.revision && (adoptNext || !changed)) {
    const next = pickerProfile(props.item);
    setBaseline(props.item);
    if (next.label !== profile.label) setLabel(null);
    if (next.accentColor !== profile.accentColor) setAccentColor(null);
    setAdoptNext(false);
  }
  const busy = put.isPending || remove.isPending;
  const onSuccess = (
    result: EnvironmentConfigurationItemWriteResponse,
  ): void => {
    props.onOutcome(result);
    if (result.outcome === "conflict") setAdoptNext(true);
    if (result.outcome !== "saved") return;
    props.onOpenChange(false);
    setConfirmRemoveOpen(false);
  };
  const save = (): void => {
    if (source.kind !== "pool" || busy || invalid || !changed) return;
    put.mutate(
      {
        environmentId: source.environmentId,
        kind: "managed_profile",
        key: baseline.key,
        os: null,
        value: {
          ...releasedManagedProfileValue(baseline.value),
          ...(labelOverride === null ? {} : { name: trimmedLabel }),
          ...(accentColorOverride === null
            ? {}
            : { color: accentColorOverride }),
        },
        revision: baseline.revision,
        from: null,
      },
      { onSuccess },
    );
  };
  const confirmRemove = (): void => {
    if (source.kind !== "pool" || busy) return;
    remove.mutate(
      {
        environmentId: source.environmentId,
        kind: "managed_profile",
        key: baseline.key,
        os: null,
        revision: baseline.revision,
      },
      { onSuccess },
    );
  };
  const error = put.error ?? remove.error;
  return (
    <ProfileEditDialogPresentation
      profile={profile}
      profiles={props.profiles}
      title="Edit profile"
      description={`Update how ${profileDisplayLabel(profile)} appears.`}
      open={props.open}
      onOpenChange={props.onOpenChange}
      switchingAccount={false}
      signInSettled={false}
      label={label}
      onLabelChange={setLabel}
      accentColor={accentColor}
      onSelectColor={setAccentColor}
      savePending={busy}
      changed={changed}
      invalid={invalid}
      onSave={save}
      footerAction={null}
      removePending={remove.isPending}
      removeDisabledReason={null}
      removeAriaLabel="Remove profile"
      onRequestRemove={() => {
        props.onOpenChange(false);
        setConfirmRemoveOpen(true);
      }}
      confirmRemoveOpen={confirmRemoveOpen}
      onConfirmRemoveOpenChange={setConfirmRemoveOpen}
      removeDescription="Remove this profile from the team."
      removeConfirmation={null}
      onConfirmRemove={confirmRemove}
    >
      {error === null ? null : (
        <p className="text-ui-xs text-destructive">{error.message}</p>
      )}
    </ProfileEditDialogPresentation>
  );
}

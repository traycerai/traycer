import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { releasedManagedProfileValue } from "@traycer-clients/shared/environment/authn-environment-schemas";
import { PROFILE_RECORD_FAILURE_COPY } from "@traycer-clients/shared/host-client/profile-record-actions";
import {
  providerProfileAccentColorSchema,
  type ProviderId,
  type ProviderProfile,
  type ProviderProfileAccentColor,
} from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { profileStatusText } from "@traycer-clients/shared/providers/profile-status";
import { ProfileDropdown } from "@/components/providers/profile-dropdown";
import {
  profileAuthStatusText,
  profileDisplayLabel,
  resolveProfilePin,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import {
  ProfileIdentity,
  ProfilePlanBadge,
} from "@/components/settings/panels/provider-profile-scoped-section";
import { ProfilePersonActionConfirmation } from "@/components/settings/panels/profile-person-action-confirmation";
import { ProfileSummaryActions } from "@/components/settings/panels/profile-summary-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ProfileEditDialogPresentation } from "@/components/settings/panels/profile-edit-dialog-presentation";
import { configurationProfileValueSchema } from "@/hooks/environment/team/configuration-item-values";
import { useConfigurationItemMutations } from "@/hooks/environment/team/use-configuration-item-mutations";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import {
  onPressedSignIn,
  pressedSignInEnded,
  useAuthSavePress,
  useEnvironmentCloudMutation,
  useEnvironmentHandOver,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  SettingsSaveSignInEndedError,
  reportedSaveFailure,
} from "@/lib/environment/settings-save-follow";
import { useAuthService } from "@/lib/host";
import { toastSaveFailure } from "@/lib/host-error-toast";
import { environmentMutationKeys } from "@/lib/query-keys";
import { retireTeamProfileUsage } from "@/lib/rate-limits/retire-profile-usage";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import type { AccountProfileRow } from "./account-profile-rows";
import type { EnvironmentAccountDropdown } from "./environment-local-sign-ins";
import {
  useCanEditConfiguration,
  useCanEditConfigurationNow,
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
  readonly providerId: ProviderId;
  readonly providerLabel: string;
  readonly environmentName: string;
  readonly profiles: readonly AccountProfileRow<ConfigurationItem>[];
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
  const selectedItem = selected.item;
  const profiles = props.profiles.map((row) => pickerProfile(row.item));
  const value = configurationProfileValueSchema.parse(selectedItem.value);
  const liveProfile = props.matchedHostProfile(selectedItem.key);
  const setEnabled = (profileId: string | null, enabled: boolean): void => {
    if (!canEdit || source.kind !== "pool" || setEnabledPut.isPending) return;
    const item = props.profiles.find(
      (candidate) => candidate.item.key === profileId,
    )?.item;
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
        pin={resolveProfilePin(profiles, NO_REMOVED_PROFILES, selectedItem.key)}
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
          offered: () => true,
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
      {props.accounts.accountDetails.has(selectedItem.key) ? (
        <p className="text-ui-xs text-muted-foreground">
          {props.accounts.accountDetails.get(selectedItem.key)}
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
            onClick={() => props.onProfileSignIn?.(selectedItem.key)}
          >
            Sign in again
          </Button>
        )}
      </ProfileSummaryActions>
      {props.renderProfileLimits(selectedItem.key)}
      {canEdit ? (
        <ConfigurationProfileEditor
          key={`${selectedItem.key}:${editSession}`}
          providerId={props.providerId}
          environmentName={props.environmentName}
          item={selectedItem}
          recordProfileId={selected.recordProfileId}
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
  const statusText =
    profileStatusText(liveProfile, false) ??
    (liveProfile.auth.status === "unknown"
      ? null
      : profileAuthStatusText(liveProfile));
  const statusBadge =
    statusText === null ? null : (
      <Badge variant="outline" size="xs" wrap className="shrink-0">
        {statusText}
      </Badge>
    );
  const planTier = liveProfile.identity?.tier ?? null;
  const hasPlan = planTier !== null && planTier.length > 0;
  if (identityNode === null && statusBadge === null && !hasPlan) {
    return null;
  }
  return (
    <div className="flex min-w-0 flex-auto flex-wrap items-center gap-x-2 gap-y-1 text-ui-xs text-muted-foreground">
      {identityNode}
      {statusBadge}
      <ProfilePlanBadge tier={planTier} />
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
  profiles: readonly AccountProfileRow<ConfigurationItem>[],
  pickedKey: string | null,
): AccountProfileRow<ConfigurationItem> | null {
  const [shownKey, setShownKey] = useState<string | null>(null);
  const selected =
    profiles.find((row) => row.item.key === pickedKey) ??
    profiles.find((row) => row.item.key === shownKey) ??
    profiles.at(0) ??
    null;
  const nextShownKey =
    pickedKey === null ? (selected?.item.key ?? null) : shownKey;
  if (nextShownKey !== shownKey) setShownKey(nextShownKey);
  return selected;
}

/**
 * Removes an adopted profile record through `POST .../profile-records/:id/remove`
 * (authn fences `DELETE .../items/managed_profile` for live records) and hands the
 * change to the serving computers.
 */
function useConfigurationProfileRecordRemove(canEditNow: () => boolean) {
  const auth = useAuthService();
  const handOver = useEnvironmentHandOver();
  const press = useAuthSavePress(auth);
  const queries = useQueryClient();
  return usePressCapturedMutation<
    boolean,
    Error,
    {
      readonly environmentId: string;
      readonly providerId: ProviderId;
      readonly profileId: string;
    },
    PressedCloudSave
  >(press, {
    mutationKey: environmentMutationKeys.providersRemove(),
    retry: false,
    mutationFn: (request, pressed) =>
      onPressedSignIn(
        pressed,
        "profile-records.remove",
        PROFILE_RECORD_FAILURE_COPY.action.remove,
        async () => {
          if (!canEditNow()) {
            throw new Error(PROFILE_RECORD_FAILURE_COPY.action.remove);
          }
          const result = await auth.removeProfileRecord(
            { environmentId: request.environmentId, expectedHost: null },
            request.providerId,
            request.profileId,
            null,
          );
          if (result.kind !== "ok") throw new Error(result.message);
          const onOriginSignIn = !pressedSignInEnded(pressed);
          if (onOriginSignIn) {
            await handOver(request.environmentId);
          }
          return onOriginSignIn;
        },
      ),
    onSuccess: (onOriginSignIn, request) => {
      if (!onOriginSignIn) return;
      retireTeamProfileUsage(
        queries,
        request.environmentId,
        request.providerId,
        request.profileId,
      );
    },
    onError: (error: Error) => toastSaveFailure(error, error.message),
    onSettled: (onOriginSignIn, error, request) => {
      if (
        error instanceof SettingsSaveSignInEndedError ||
        onOriginSignIn === false
      )
        return;
      // Invalidates both `environment.configuration.items` and `cloud-provider-keys` (`/profile-records`).
      invalidateConfigurationReads(queries, request.environmentId, [
        "environment.configuration.items",
      ]);
    },
  });
}

function configurationProfileEdits(
  profile: ProviderProfile,
  labelOverride: string | null,
  accentColorOverride: ProviderProfileAccentColor | null,
): {
  readonly label: string;
  readonly accentColor: ProviderProfileAccentColor | null;
  readonly trimmedLabel: string;
  readonly invalid: boolean;
  readonly changed: boolean;
} {
  const label = labelOverride ?? profile.label;
  const accentColor = accentColorOverride ?? profile.accentColor;
  const trimmedLabel = label.trim();
  const invalid = trimmedLabel.length === 0 || trimmedLabel.length > 64;
  const changed =
    (labelOverride !== null && trimmedLabel !== profile.label) ||
    (accentColorOverride !== null &&
      accentColorOverride !== profile.accentColor);
  return { label, accentColor, trimmedLabel, invalid, changed };
}

function configurationProfileEditorError(
  putError: Error | null,
  removeRecordError: Error | null,
  removeError: Error | null,
): Error | null {
  if (putError !== null) {
    return reportedSaveFailure(putError, "Couldn't save these settings.");
  }
  if (removeRecordError !== null) {
    return reportedSaveFailure(
      removeRecordError,
      PROFILE_RECORD_FAILURE_COPY.action.remove,
    );
  }
  return reportedSaveFailure(removeError, "Couldn't remove these settings.");
}

function ConfigurationProfileEditor(props: {
  readonly providerId: ProviderId;
  readonly environmentName: string;
  readonly item: ConfigurationItem;
  readonly recordProfileId: string | null;
  readonly profiles: readonly ProviderProfile[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
}): ReactNode {
  const source = useConfigurationSource();
  const canEditNow = useCanEditConfigurationNow();
  const { put, remove } = useConfigurationItemMutations();
  const removeRecord = useConfigurationProfileRecordRemove(canEditNow);
  const writeSlot = useWriteSlot<"save" | "remove">();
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
  const { label, accentColor, trimmedLabel, invalid, changed } =
    configurationProfileEdits(profile, labelOverride, accentColorOverride);
  if (props.item.revision !== baseline.revision && (adoptNext || !changed)) {
    const next = pickerProfile(props.item);
    setBaseline(props.item);
    if (next.label !== profile.label) setLabel(null);
    if (next.accentColor !== profile.accentColor) setAccentColor(null);
    setAdoptNext(false);
  }
  const removePending =
    writeSlot.holder === "remove" || remove.isPending || removeRecord.isPending;
  const busy = writeSlot.holder !== null || put.isPending || removePending;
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
    const release = writeSlot.take("save");
    if (release === null) return;
    void put
      .mutateAsync({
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
      })
      .then(onSuccess)
      .catch(() => undefined)
      .finally(release);
  };
  const confirmRemove = (): void => {
    if (source.kind !== "pool" || busy) return;
    const release = writeSlot.take("remove");
    if (release === null) return;
    if (props.recordProfileId !== null) {
      void removeRecord
        .mutateAsync({
          environmentId: source.environmentId,
          providerId: props.providerId,
          profileId: props.recordProfileId,
        })
        .then((onOriginSignIn) => {
          if (!onOriginSignIn) return;
          setConfirmRemoveOpen(false);
        })
        .catch(() => undefined)
        .finally(release);
      return;
    }
    void remove
      .mutateAsync({
        environmentId: source.environmentId,
        kind: "managed_profile",
        key: baseline.key,
        os: null,
        revision: baseline.revision,
      })
      .then(onSuccess)
      .catch(() => undefined)
      .finally(release);
  };
  const error = configurationProfileEditorError(
    put.error,
    removeRecord.error,
    remove.error,
  );
  const removeDescription =
    source.kind === "pool" && source.configuration === "personal"
      ? "Remove this profile from Personal."
      : "Remove this profile from the team.";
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
      removePending={removePending}
      removeDisabledReason={null}
      removeAriaLabel="Remove profile"
      onRequestRemove={() => {
        props.onOpenChange(false);
        setConfirmRemoveOpen(true);
      }}
      confirmRemoveOpen={confirmRemoveOpen}
      onConfirmRemoveOpenChange={setConfirmRemoveOpen}
      removeDescription={removeDescription}
      removeConfirmation={
        props.recordProfileId === null ? null : (
          <ProfilePersonActionConfirmation
            action="remove"
            profileName={profileDisplayLabel(profile)}
            environmentName={props.environmentName}
            open={confirmRemoveOpen}
            onOpenChange={setConfirmRemoveOpen}
            isPending={removePending}
            blockedReason={null}
            onConfirm={confirmRemove}
          />
        )
      }
      onConfirmRemove={confirmRemove}
    >
      {error === null ? null : (
        <p className="text-ui-xs text-destructive">{error.message}</p>
      )}
    </ProfileEditDialogPresentation>
  );
}

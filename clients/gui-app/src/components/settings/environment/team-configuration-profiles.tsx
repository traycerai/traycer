import { useItemContext } from "./scoped-items";
import { ScopedProviderSignIn } from "./scoped-provider-sign-in";
import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { releasedManagedProfileValue } from "@traycer-clients/shared/environment/authn-environment-schemas";
import { PROFILE_RECORD_FAILURE_COPY } from "@traycer-clients/shared/host-client/profile-record-actions";
import type {
  ProviderId,
  ProviderProfile,
  ProviderProfileAccentColor,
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
import {
  ProfileEligibilityEditor,
  ProfileSwitchAccountButton,
} from "@/components/settings/panels/profile-edit-dialog-sections";
import { configurationProfileValueSchema } from "@/hooks/environment/team/configuration-item-values";
import {
  useConfigurationProfileEnablement,
  type ConfigurationProfileEnablement,
} from "./use-configuration-profile-enablement";
import { configurationProfile } from "./configuration-profile";
import { SWITCH_ACCOUNT_ADDS_PROFILE_TEXT } from "@/components/providers/profile-sync-copy";
import { useConfigurationItemMutations } from "@/hooks/environment/team/use-configuration-item-mutations";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import {
  onPressedSignIn,
  pressedSignInEnded,
  useAuthSavePress,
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
import { answersShown } from "@/lib/query/answers-shown";
import { retireTeamProfileUsage } from "@/lib/rate-limits/retire-profile-usage";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { configurationProviderItemsKey } from "@/hooks/environment/team/use-provider-items-query";
import { useCloudProviderKeyScope } from "@/hooks/providers/use-cloud-provider-api-key-query";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import type { AccountProfileRow } from "./account-profile-rows";
import {
  useCanEditConfiguration,
  useCanEditConfigurationNow,
  useConfigurationSource,
} from "./configuration-source";

const NO_REMOVED_PROFILES: readonly RemovedProviderProfile[] = [];

/** A viewer can inspect disabled profiles without changing their availability. */
export function ConfigurationProfiles(props: {
  readonly providerId: ProviderId;
  readonly providerLabel: string;
  readonly environmentName: string;
  readonly profiles: readonly AccountProfileRow<ConfigurationItem>[];
  readonly accountDetails: ReadonlyMap<string, string>;
  readonly focusProfileKey: string | null;
  readonly onProfileSignIn: ((profileKey: string | null) => void) | undefined;
  readonly matchedHostProfile: (rowKey: string) => ProviderProfile | null;
  readonly renderProfileLimits: (rowKey: string) => ReactNode;
  readonly renderLaunchCommand: (rowKey: string) => ReactNode;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
}): ReactNode {
  const scoped = useItemContext();
  const canEdit = useCanEditConfiguration();
  const { rows, onSaved } = useRowsAsSaved(props.profiles);
  const enablement = useConfigurationProfileEnablement(rows, props.onOutcome);
  const [pickedKey, setPickedKey] = useState<string | null>(
    props.focusProfileKey,
  );
  const [editOpen, setEditOpen] = useState(false);
  const [editSession, setEditSession] = useState(0);
  const selected = useShownConfigurationProfile(rows, pickedKey);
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
        <p className="text-ui-sm text-muted-foreground">No profiles yet</p>
      </>
    );
  const selectedItem = selected.item;
  const profiles = rows.map((row) => enablement.profileOf(row.item));
  const value = configurationProfileValueSchema.parse(selectedItem.value);
  const liveProfile = props.matchedHostProfile(selectedItem.key);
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
        profileEnablementPending={() => false}
        contentContainer={null}
        onCloseAutoFocus={null}
        usagePresentation={null}
        eligibilityControls={{
          offered: () => true,
          pending: () => false,
          disabledReason: () => enablement.disabledReason,
          onSetEnabled: enablement.setEnabled,
        }}
        admissionByProfileId={null}
        showTerminalBadge={false}
        terminalComputerName={null}
        offersSignIns={false}
        accountDetails={props.accountDetails}
      />
      {props.accountDetails.has(selectedItem.key) ? (
        <p className="text-ui-xs text-muted-foreground">
          {props.accountDetails.get(selectedItem.key)}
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
        manageHint="Change this profile's name, color or account, or remove it."
      >
        <ConfigurationProfileSummary
          accountIdentity={value.accountIdentity}
          liveProfile={liveProfile}
        />
        {scoped || props.onProfileSignIn === undefined ? null : (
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
      <ScopedProviderSignIn
        profile={liveProfile ?? enablement.profileOf(selectedItem)}
        itemKey={selectedItem.storedKey ?? selectedItem.key}
        provider={props.providerLabel}
      />
      {props.renderProfileLimits(selectedItem.key)}
      {canEdit ? (
        <ConfigurationProfileEditor
          key={`${selectedItem.key}:${editSession}`}
          providerId={props.providerId}
          environmentName={props.environmentName}
          item={enablement.savedItem(selectedItem)}
          recordProfileId={selected.recordProfileId}
          profiles={profiles}
          open={editOpen}
          onOpenChange={setEditOpen}
          onOutcome={props.onOutcome}
          onSaved={onSaved}
          enablement={enablement}
          onSwitchAccount={addProfile}
          launchCommand={props.renderLaunchCommand(selectedItem.key)}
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

/** The list's rows, each item the editor saved in place of its row until the list has it. */
function useRowsAsSaved(
  listed: readonly AccountProfileRow<ConfigurationItem>[],
): {
  readonly rows: readonly AccountProfileRow<ConfigurationItem>[];
  readonly onSaved: (item: ConfigurationItem) => void;
} {
  const [saved, setSaved] = useState<ReadonlyMap<string, ConfigurationItem>>(
    () => new Map(),
  );
  const held = new Map(
    [...saved].filter(([key, item]) => {
      const row = listed.find((one) => one.item.key === key);
      return row !== undefined && row.item.revision < item.revision;
    }),
  );
  if (held.size < saved.size) setSaved(held);
  return {
    rows: listed.map((row) => {
      const item = held.get(row.item.key);
      return item === undefined ? row : { ...row, item };
    }),
    onSaved: (item) =>
      setSaved((current) => new Map(current).set(item.key, item)),
  };
}

/**
 * Waits until the page draws the two lists an account is in as a remove leaves
 * them, or as they were when either can't be read. The remove has already
 * asked for both, along with reads nothing here waits for.
 */
function useAccountListsAfterRemove(): () => Promise<void> {
  const queries = useQueryClient();
  const { environmentId, viewerId, identityGeneration } =
    useCloudProviderKeyScope();
  return async () => {
    const reading = [
      configurationProviderItemsKey(environmentId, viewerId),
      cloudProviderKeyKeys.records(viewerId, identityGeneration, environmentId),
    ].map((queryKey) => ({
      queryKey,
      exact: true,
      type: "active" as const,
      fetchStatus: "fetching" as const,
    }));
    // Another refresh can replace a read this waits on, so wait until none is left.
    do {
      await Promise.all(
        reading.map((list) =>
          queries.refetchQueries(list, { cancelRefetch: false }),
        ),
      );
      // A refresh that cancels first asks again a moment later.
      await answersShown();
    } while (reading.some((list) => queries.isFetching(list) > 0));
    await answersShown();
  };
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
            handOver(request.environmentId);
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

function configurationProfileEditorDescription(
  profile: ProviderProfile,
  offersSwitch: boolean,
): string {
  const appears = `Update how ${profileDisplayLabel(profile)} appears`;
  return offersSwitch ? `${appears} and which account it uses.` : `${appears}.`;
}

function adoptsConfigurationItem(input: {
  readonly item: ConfigurationItem;
  readonly baseline: ConfigurationItem;
  readonly adoptNext: boolean;
  readonly changed: boolean;
}): boolean {
  if (input.item.revision === input.baseline.revision) return false;
  if (input.adoptNext || !input.changed) return true;
  // A change that leaves the fields alone, such as this dialog's own switch,
  // moves the baseline on without touching the edits.
  const next = configurationProfile(input.item);
  const shown = configurationProfile(input.baseline);
  return next.label === shown.label && next.accentColor === shown.accentColor;
}

function ConfigurationProfileAccountSection(props: {
  readonly item: ConfigurationItem;
  readonly held: boolean;
  readonly enablement: ConfigurationProfileEnablement;
  readonly launchCommand: ReactNode;
  readonly onSwitchAccount: (() => void) | null;
}): ReactNode {
  return (
    <>
      <ProfileEligibilityEditor
        profile={props.enablement.profileOf(props.item)}
        available
        pending={props.held}
        disabledReason={props.enablement.disabledReason}
        onSetEnabled={(enabled) =>
          props.enablement.setEnabled(props.item.key, enabled)
        }
      />
      {props.launchCommand}
      {props.onSwitchAccount === null ? null : (
        <ProfileSwitchAccountButton
          description={SWITCH_ACCOUNT_ADDS_PROFILE_TEXT}
          disabled={props.held}
          disabledReason={null}
          onSwitch={props.onSwitchAccount}
        />
      )}
    </>
  );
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
  readonly onSaved: (item: ConfigurationItem) => void;
  readonly enablement: ConfigurationProfileEnablement;
  /** Null where this page starts no sign-in. */
  readonly onSwitchAccount: (() => void) | null;
  readonly launchCommand: ReactNode;
}): ReactNode {
  const source = useConfigurationSource();
  const { onSwitchAccount } = props;
  const canEditNow = useCanEditConfigurationNow();
  const { put, remove } = useConfigurationItemMutations();
  const removeRecord = useConfigurationProfileRecordRemove(canEditNow);
  const listsAfterRemove = useAccountListsAfterRemove();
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
  const profile = configurationProfile(baseline);
  const { label, accentColor, trimmedLabel, invalid, changed } =
    configurationProfileEdits(profile, labelOverride, accentColorOverride);
  if (
    adoptsConfigurationItem({ item: props.item, baseline, adoptNext, changed })
  ) {
    const next = configurationProfile(props.item);
    setBaseline(props.item);
    if (next.label !== profile.label) setLabel(null);
    if (next.accentColor !== profile.accentColor) setAccentColor(null);
    setAdoptNext(false);
  }
  const removePending =
    writeSlot.holder === "remove" || remove.isPending || removeRecord.isPending;
  const busy = writeSlot.holder !== null || put.isPending || removePending;
  // The switch writes the same item, so a save waits for its revision.
  const saveHeld = invalid || props.enablement.saving(props.item.key);
  const onAnswer = (
    result: EnvironmentConfigurationItemWriteResponse,
  ): void => {
    props.onOutcome(result);
    if (result.outcome === "conflict") setAdoptNext(true);
  };
  const save = (): void => {
    if (source.kind !== "pool" || busy || saveHeld || !changed) return;
    const release = writeSlot.take("save");
    if (release === null) return;
    const value = {
      ...releasedManagedProfileValue(baseline.value),
      ...(labelOverride === null ? {} : { name: trimmedLabel }),
      ...(accentColorOverride === null ? {} : { color: accentColorOverride }),
    };
    void put
      .mutateAsync({
        environmentId: source.environmentId,
        kind: "managed_profile",
        key: baseline.key,
        os: null,
        value,
        revision: baseline.revision,
        from: null,
      })
      .then((result) => {
        onAnswer(result);
        if (result.outcome !== "saved") return;
        props.onOpenChange(false);
        if (result.revision !== null)
          props.onSaved({ ...baseline, value, revision: result.revision });
      })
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
        .then(async (onOriginSignIn) => {
          if (!onOriginSignIn) return;
          await listsAfterRemove();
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
      .then(async (result) => {
        onAnswer(result);
        if (result.outcome !== "saved") return;
        await listsAfterRemove();
        setConfirmRemoveOpen(false);
      })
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
      description={configurationProfileEditorDescription(
        profile,
        onSwitchAccount !== null,
      )}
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
      invalid={saveHeld}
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
      <ConfigurationProfileAccountSection
        item={props.item}
        held={busy}
        enablement={props.enablement}
        launchCommand={props.launchCommand}
        onSwitchAccount={
          onSwitchAccount === null
            ? null
            : () => {
                props.onOpenChange(false);
                onSwitchAccount();
              }
        }
      />
      {error === null ? null : (
        <p className="text-ui-xs text-destructive">{error.message}</p>
      )}
    </ProfileEditDialogPresentation>
  );
}

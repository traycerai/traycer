import { useItemContext } from "./scoped-items";
import { ScopedProviderSignIn } from "./scoped-provider-sign-in";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { useEffect, useState, type ReactNode } from "react";
import {
  onPressedSignIn,
  pressedSignInEnded,
  type PressedCloudSave,
  useAuthSavePress,
  useEnvironmentHandOver,
} from "@/hooks/environment/use-environment-cloud";
import { useCloudProviderKeyScope } from "@/hooks/providers/use-cloud-provider-api-key-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { answeredSince, type QueryAnswers } from "@/hooks/use-query-answers";
import { useAuthService } from "@/lib/host";
import { toastSaveFailure } from "@/lib/host-error-toast";
import { environmentMutationKeys } from "@/lib/query-keys";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { ProfileDropdown } from "@/components/providers/profile-dropdown";
import {
  profileAuthStatusText,
  profileSignInWithheld,
  resolvedProfileRow,
  resolveProfilePin,
  type ProfilePinResolution,
} from "@/components/providers/provider-profile-model";
import { profileStatusText } from "@traycer-clients/shared/providers/profile-status";
import { ProfileEligibilityEditor } from "@/components/settings/panels/profile-edit-dialog-sections";
import {
  ProfileIdentity,
  ProfilePlanBadge,
} from "@/components/settings/panels/provider-profile-scoped-section";
import { providerSupportsPersonalProfileSignIn } from "@/components/settings/panels/provider-settings-tabs";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import { PROVIDER_STATE_UNREADABLE_COPY } from "@/lib/providers/provider-settings-unreadable-error";
import {
  canManageTeamProviderAccounts,
  useConfigurationSource,
} from "./configuration-source";
import {
  resolveTeamProfile,
  useTeamProviderRecords,
  type TeamProviderRecords,
  type TeamProviderRecordsRead,
} from "./team-provider-records";
import { TeamProfileEditor } from "./team-profile-editor";
import { TeamProfileLoginDialog } from "./team-profile-login-dialog";
import { TeamReadFailed } from "./team-read-failed";
import { useRowSwitches } from "./use-row-switches";

export function TeamSyncedProviderProfiles(props: {
  readonly providerId: ProviderId;
  readonly fallback: ReactNode;
  readonly accountDetails: ReadonlyMap<string, string>;
  readonly signInRequest: {
    readonly providerId: ProviderId;
    readonly profileId: string;
    readonly hostId: string;
  } | null;
  readonly onSignInHandled: () => void;
  readonly matchedHostProfile: (profileId: string) => ProviderProfile | null;
  readonly renderProfileLimits: (profileId: string) => ReactNode;
  readonly renderLaunchCommand: (profileId: string) => ReactNode;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
}): ReactNode {
  const { signInRequest, onSignInHandled, providerId } = props;
  const listed = useTeamProviderRecords();
  const { viewerId, identityGeneration } = useCloudProviderKeyScope();
  const switches = useRowSwitches<true, QueryAnswers>(
    `${viewerId}:${identityGeneration}`,
    (asked) => listed === null || answeredSince(listed, asked),
  );
  const records = withShownSwitches(listed, switches.shown);
  const source = useConfigurationSource();
  const canEdit = canManageTeamProviderAccounts(source);
  const viewingHostId = useTeamViewingHost().viewingHost?.hostId ?? null;
  const auth = useAuthService();
  const handOver = useEnvironmentHandOver();
  const press = useAuthSavePress(auth);
  const put = usePressCapturedMutation<
    void,
    Error,
    {
      readonly environmentId: string;
      readonly providerId: ProviderId;
      readonly profileId: string;
      readonly enabled: boolean;
      readonly pressed: PressedCloudSave;
    },
    PressedCloudSave
  >((request) => request.pressed, {
    mutationKey: environmentMutationKeys.providersSetEnabled(),
    retry: false,
    mutationFn: (request, pressed) =>
      onPressedSignIn(
        pressed,
        "profile-records.set-enabled",
        "Couldn't update profile availability.",
        async () => {
          const result = await auth.setProfileRecordEnabled(
            // A team page names its environment; no computer's placement chose it.
            { environmentId: request.environmentId, expectedHost: null },
            providerIdToGuiHarnessId(request.providerId),
            { profileId: request.profileId, enabled: request.enabled },
            null,
          );
          if (result.kind === "forbidden")
            throw new Error("You don't have permission to do that.");
          if (result.kind === "conflict")
            throw new Error("This connection changed. Refresh and try again.");
          if (result.kind === "failed")
            throw new Error(
              result.mayHaveLanded
                ? "Couldn't confirm this change was saved."
                : "Couldn't update profile availability.",
            );
          // This page reads the cloud's list; a computer runs from its own copy.
          if (!pressedSignInEnded(pressed)) handOver(request.environmentId);
        },
      ),
    onError: (error) => toastSaveFailure(error, error.message),
  });
  const [pickedId, setPickedId] = useState<string | null>(null);
  // The account Manage opened, resolved on every read: never a copy of its row.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [login, setLogin] = useState<{
    readonly profile: ProviderProfile | null;
    readonly switchSourceProfileId: string | null;
    readonly targetHostId: string | null;
  } | null>(null);
  const [acceptedRequest, setAcceptedRequest] =
    useState<typeof signInRequest>(null);
  const [session, setSession] = useState(0);
  useEffect(() => {
    if (acceptedRequest !== null && acceptedRequest === signInRequest) {
      onSignInHandled();
    }
  }, [acceptedRequest, signInRequest, onSignInHandled]);
  const { profiles, selected, edited } = useTeamProfileSelection(
    records,
    props.providerId,
    pickedId,
    editingId,
  );
  if (source.kind !== "pool") return null;
  const requestedLogin = resolveRequestedTeamLogin({
    request: signInRequest,
    providerId,
    viewingHostId,
    canEdit,
    records,
    profiles,
  });
  if (requestedLogin !== null && signInRequest !== acceptedRequest) {
    setAcceptedRequest(signInRequest);
    // An account that reads waiting withholds the sign-in. The request is
    // still consumed, so it cannot start one when the row changes later.
    if (!profileSignInWithheld(requestedLogin.profile))
      setLogin(requestedLogin);
  }
  const activeLogin = login;
  const startLogin = (
    profile: ProviderProfile | null,
    switchSourceProfileId: string | null,
    targetHostId: string | null,
  ): void => {
    setSession((current) => current + 1);
    setLogin({ profile, switchSourceProfileId, targetHostId });
  };
  const setEnabled = (profileId: string | null, enabled: boolean): void => {
    if (!canEdit || listed === null || profileId === null) return;
    const { environmentId } = source;
    const pressed = press();
    switches.press(profileId, {
      enabled,
      send: () =>
        put
          .mutateAsync({
            environmentId,
            providerId,
            profileId,
            enabled,
            pressed,
          })
          .then(
            () => true as const,
            () => null,
          ),
      reread: listed.ask,
    });
  };
  return (
    <>
      <TeamProviderProfileRows
        records={records}
        fallback={props.fallback}
        accountDetails={props.accountDetails}
        providerLabel={providerDisplayName(props.providerId)}
        providerId={props.providerId}
        selected={selected}
        profiles={profiles}
        canEdit={canEdit}
        onSelect={setPickedId}
        onSetEnabled={setEnabled}
        onSignIn={() => startLogin(selected, null, null)}
        onManage={() => setEditingId(selected?.profileId ?? null)}
        onAdd={() => startLogin(null, null, null)}
        matchedHostProfile={props.matchedHostProfile}
        renderProfileLimits={props.renderProfileLimits}
      />
      {selected ? (
        <ScopedProviderSignIn
          profile={selected}
          itemKey={
            providerIdToGuiHarnessId(providerId) + ":" + selected.profileId
          }
          provider={providerDisplayName(providerId)}
        />
      ) : null}
      {canEdit && edited !== null ? (
        <TeamProfileEditor
          key={edited.openedId}
          openedId={edited.openedId}
          providerId={props.providerId}
          target={edited.target}
          profiles={profiles}
          onClose={() => setEditingId(null)}
          onOutcome={props.onOutcome}
          onSwitch={(profileId) => {
            startLogin(null, profileId, null);
            setEditingId(null);
          }}
          onSetEnabled={setEnabled}
          switchSaving={switches.saving}
          renderLaunchCommand={props.renderLaunchCommand}
        />
      ) : null}
      {activeLogin !== null ? (
        <TeamProfileLoginDialog
          key={`${session}:${activeLogin.targetHostId ?? "default"}:${activeLogin.profile?.profileId ?? "new"}`}
          providerId={props.providerId}
          profile={activeLogin.profile}
          switchSourceProfileId={activeLogin.switchSourceProfileId}
          environmentId={source.environmentId}
          targetHostId={activeLogin.targetHostId}
          onClose={() => {
            setLogin(null);
            if (
              activeLogin.targetHostId !== null &&
              activeLogin.profile !== null
            ) {
              setPickedId(activeLogin.profile.profileId);
            }
          }}
          onSelect={setPickedId}
          eligibility={
            <TeamLoginEligibility
              profile={activeLogin.profile}
              profiles={profiles}
              canEdit={canEdit}
              onSetEnabled={setEnabled}
            />
          }
          onAddAsNew={() => {
            startLogin(
              null,
              activeLogin.profile?.profileId ?? null,
              activeLogin.targetHostId,
            );
          }}
        />
      ) : null}
    </>
  );
}

/** The list with each account's switch where the person left it. */
function withShownSwitches(
  records: TeamProviderRecords | null,
  shown: (profileId: string) => boolean | null,
): TeamProviderRecords | null {
  if (records === null) return null;
  return {
    ...records,
    providers: records.providers.map((provider) => ({
      ...provider,
      profiles: provider.profiles.map((profile) => ({
        ...profile,
        enabled: shown(profile.profileId) ?? profile.enabled,
      })),
    })),
  };
}

/** The switch follows the list, not the row the sign-in opened with. */
function TeamLoginEligibility(props: {
  readonly profile: ProviderProfile | null;
  readonly profiles: readonly ProviderProfile[];
  readonly canEdit: boolean;
  readonly onSetEnabled: (profileId: string, enabled: boolean) => void;
}): ReactNode {
  if (props.profile === null) return null;
  const row = resolvedProfileRow(props.profiles, [], props.profile.profileId);
  if (row === null) return null;
  return (
    <ProfileEligibilityEditor
      profile={row}
      available
      pending={false}
      disabledReason={props.canEdit ? null : "You have view-only access."}
      onSetEnabled={(enabled) => props.onSetEnabled(row.profileId, enabled)}
    />
  );
}

function resolveRequestedTeamLogin({
  request,
  providerId,
  viewingHostId,
  canEdit,
  records,
  profiles,
}: {
  readonly request: {
    readonly providerId: ProviderId;
    readonly profileId: string;
    readonly hostId: string;
  } | null;
  readonly providerId: ProviderId;
  readonly viewingHostId: string | null;
  readonly canEdit: boolean;
  readonly records: TeamProviderRecords | null;
  readonly profiles: readonly ProviderProfile[];
}): {
  readonly profile: ProviderProfile;
  readonly switchSourceProfileId: null;
  readonly targetHostId: string;
} | null {
  if (
    request === null ||
    request.providerId !== providerId ||
    request.hostId !== viewingHostId ||
    !canEdit ||
    records === null ||
    records.readPending ||
    records.readFailed
  )
    return null;
  const resolved = resolveProfilePin(profiles, [], request.profileId);
  if (
    resolved.kind !== "row" ||
    resolved.profile.readability?.kind === "unreadable" ||
    resolved.profile.presence?.kind === "revoking"
  )
    return null;
  return {
    profile: resolved.profile,
    switchSourceProfileId: null,
    targetHostId: request.hostId,
  };
}

function TeamProviderProfileRows(props: {
  readonly records: TeamProviderRecords | null;
  readonly fallback: ReactNode;
  readonly accountDetails: ReadonlyMap<string, string>;
  readonly providerLabel: string;
  readonly providerId: ProviderId;
  readonly selected: ProviderProfile | null;
  readonly profiles: readonly ProviderProfile[];
  readonly canEdit: boolean;
  readonly onSelect: (profileId: string | null) => void;
  readonly onSetEnabled: (profileId: string | null, enabled: boolean) => void;
  readonly onSignIn: () => void;
  readonly onManage: () => void;
  readonly onAdd: () => void;
  readonly matchedHostProfile: (profileId: string) => ProviderProfile | null;
  readonly renderProfileLimits: (profileId: string) => ReactNode;
}): ReactNode {
  const records = props.records;
  if (records === null) return props.fallback;
  if (records.readPending) return <MutedAgentSpinner />;
  if (records.readFailed)
    return (
      <TeamReadFailed
        message={PROVIDER_STATE_UNREADABLE_COPY}
        onRetry={() => void records.reread()}
      />
    );
  const addButton =
    props.canEdit && providerSupportsPersonalProfileSignIn(props.providerId) ? (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="shrink-0"
        onClick={props.onAdd}
      >
        Add a profile
      </Button>
    ) : null;
  if (props.selected === null) {
    return (
      <section className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-ui-sm font-medium text-foreground">Profiles</h2>
          {addButton}
        </div>
        <p className="text-ui-sm text-muted-foreground">No profiles yet</p>
      </section>
    );
  }
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-ui-sm font-medium text-foreground">Profiles</h2>
        {addButton}
      </div>
      <TeamSelectedProviderProfile
        providerLabel={props.providerLabel}
        profile={props.selected}
        liveProfile={props.matchedHostProfile(props.selected.profileId)}
        accountDetails={props.accountDetails}
        profiles={props.profiles}
        canEdit={props.canEdit}
        onSelect={props.onSelect}
        onSetEnabled={props.onSetEnabled}
        onSignIn={props.onSignIn}
        onManage={props.onManage}
        renderProfileLimits={props.renderProfileLimits}
      />
    </section>
  );
}

function TeamSelectedProviderProfile(props: {
  readonly providerLabel: string;
  readonly profile: ProviderProfile;
  readonly liveProfile: ProviderProfile | null;
  readonly accountDetails: ReadonlyMap<string, string>;
  readonly profiles: readonly ProviderProfile[];
  readonly canEdit: boolean;
  readonly onSelect: (profileId: string | null) => void;
  readonly onSetEnabled: (profileId: string | null, enabled: boolean) => void;
  readonly onSignIn: () => void;
  readonly onManage: () => void;
  readonly renderProfileLimits: (profileId: string) => ReactNode;
}): ReactNode {
  return (
    <>
      <ProfileDropdown
        unresolvedTriggerProfile={null}
        providerLabel={props.providerLabel}
        profiles={props.profiles}
        pin={resolveProfilePin(props.profiles, [], props.profile.profileId)}
        onSelectProfile={props.onSelect}
        onCreateProfile={null}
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
          disabledReason: () =>
            props.canEdit ? null : "You have view-only access.",
          onSetEnabled: props.onSetEnabled,
        }}
        admissionByProfileId={null}
        showTerminalBadge={false}
        terminalComputerName={null}
        offersSignIns={false}
        accountDetails={props.accountDetails}
      />
      {props.accountDetails.has(props.profile.profileId) ? (
        <p className="text-ui-xs text-muted-foreground">
          {props.accountDetails.get(props.profile.profileId)}
        </p>
      ) : null}
      <TeamSelectedProfileActionsRow
        profile={props.profile}
        liveProfile={props.liveProfile}
        canEdit={props.canEdit}
        onSignIn={props.onSignIn}
        onManage={props.onManage}
      />
      {props.renderProfileLimits(props.profile.profileId)}
    </>
  );
}

function teamProfileStatusLabel(profile: ProviderProfile): string {
  const status = profileStatusText(profile, false);
  if (status !== null) return status;
  return profile.apiKey?.configured === true
    ? "API key set"
    : profileAuthStatusText(profile);
}

function TeamSelectedProfileSummary(props: {
  readonly profile: ProviderProfile;
  readonly liveProfile: ProviderProfile | null;
}): ReactNode {
  const liveEmailProfile =
    props.liveProfile !== null &&
    props.liveProfile.identity?.email !== null &&
    props.liveProfile.identity?.email !== undefined
      ? props.liveProfile
      : null;
  const tier = props.liveProfile?.identity?.tier ?? null;
  return (
    <div className="flex min-w-0 flex-auto flex-wrap items-center gap-x-2 gap-y-1 text-ui-xs text-muted-foreground">
      {liveEmailProfile === null ? null : (
        <ProfileIdentity
          key={liveEmailProfile.profileId}
          profile={liveEmailProfile}
        />
      )}
      <Badge variant="outline" size="xs" wrap className="shrink-0">
        {teamProfileStatusLabel(props.profile)}
      </Badge>
      <ProfilePlanBadge tier={tier} />
    </div>
  );
}

function TeamSelectedProfileActionsRow(props: {
  readonly profile: ProviderProfile;
  readonly liveProfile: ProviderProfile | null;
  readonly canEdit: boolean;
  readonly onSignIn: () => void;
  readonly onManage: () => void;
}): ReactNode {
  const scoped = useItemContext();
  const showSignInAgain =
    !scoped &&
    props.profile.apiKey?.configured !== true &&
    !profileSignInWithheld(props.profile);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <TeamSelectedProfileSummary
        profile={props.profile}
        liveProfile={props.liveProfile}
      />
      {props.canEdit ? (
        <>
          {showSignInAgain ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={props.onSignIn}
            >
              Sign in again
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={props.onManage}
          >
            Manage
          </Button>
        </>
      ) : null}
    </div>
  );
}

interface TeamProfileSelection {
  readonly profiles: readonly ProviderProfile[];
  readonly selected: ProviderProfile | null;
  readonly edited: {
    readonly openedId: string;
    readonly target: ProfilePinResolution;
  } | null;
}

/**
 * With nothing picked, the account first shown stays shown until it is gone: a record that arrives
 * ahead of it in the list never takes the Use switch, Manage or Sign in from under the person. An
 * answered read with no account forgets it; a read not answered yet keeps it.
 */
function useTeamProfileSelection(
  records: TeamProviderRecords | null,
  providerId: ProviderId,
  pickedId: string | null,
  editingId: string | null,
): TeamProfileSelection {
  const [shownId, setShownId] = useState<string | null>(null);
  const selection = teamProfileSelection(
    records,
    providerId,
    pickedId ?? shownId,
    editingId,
  );
  const answered =
    records !== null && !records.readPending && !records.readFailed;
  const nextShownId =
    pickedId !== null || (selection.selected === null && !answered)
      ? shownId
      : (selection.selected?.profileId ?? null);
  if (nextShownId !== shownId) setShownId(nextShownId);
  return selection;
}

function teamProfileSelection(
  records: TeamProviderRecordsRead | null,
  providerId: ProviderId,
  pickedId: string | null,
  editingId: string | null,
): TeamProfileSelection {
  const profiles =
    records?.providers.find((provider) => provider.providerId === providerId)
      ?.profiles ?? [];
  return {
    profiles,
    selected:
      resolvedProfileRow(profiles, [], pickedId) ?? profiles.at(0) ?? null,
    edited:
      editingId === null
        ? null
        : {
            openedId: editingId,
            target: resolveTeamProfile(records, providerId, editingId),
          },
  };
}

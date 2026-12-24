import { useEffect, useState, type ReactNode } from "react";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  profileSignInWithheld,
  profileUsesRecord,
} from "@/components/providers/provider-profile-model";
import { providerCanStartProfileOauth } from "@/components/providers/provider-signin-availability";
import { useScopedHostBinding } from "@/components/settings/host-scope/use-scoped-host-binding";
import { AddProviderProfileDialog } from "@/components/settings/panels/add-provider-profile-dialog";
import {
  ADD_PROFILE_DIALOG_TITLE,
  profileSignInTitle,
} from "@/components/providers/profile-sync-copy";
import { ProfileSignInDialog } from "@/components/settings/panels/profile-edit-dialog-presentation";
import { ProfileEligibilityEditor } from "@/components/settings/panels/profile-edit-dialog-sections";
import { ProviderProfileReauthPanel } from "@/components/settings/panels/provider-profile-reauth-panel";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { HostRuntimeContext, type HostRpcRegistry } from "@/lib/host";
import type { AccountProfileRow } from "./account-profile-rows";
import {
  computerProviderState,
  type ComputerProviderState,
} from "./environment-provider-accounts";
import { configurationProfile } from "./configuration-profile";
import { useConfigurationProfileEnablement } from "./use-configuration-profile-enablement";
import type { EnvironmentProviderComputer } from "./use-environment-provider-computers";

export interface PersonalProfileLoginRequest {
  readonly providerId: ProviderId;
  readonly profileId: string | null;
  readonly hostId: string | null;
}

interface PersonalProfileLoginProps {
  readonly computers: readonly EnvironmentProviderComputer[];
  readonly request: PersonalProfileLoginRequest;
  readonly environmentId: string;
  readonly profileRows: readonly AccountProfileRow<ConfigurationItem>[];
  readonly profileRowsById: ReadonlyMap<string, string>;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
  readonly onClose: () => void;
  readonly onSignedIn: (profileId: string) => void;
  readonly onAddAsNew: (hostId: string) => void;
}

function matchesRequestedProfile(
  profile: ProviderProfile,
  requested: string,
  rows: ReadonlyMap<string, string>,
): boolean {
  if (profile.kind !== "managed" || profileSignInWithheld(profile))
    return false;
  const requestedRow = rows.get(requested) ?? requested;
  return [
    profile.profileId,
    profile.environmentProfileId,
    ...(profile.aliases ?? []),
  ].some(
    (id) =>
      typeof id === "string" &&
      (id === requested || rows.get(id) === requestedRow),
  );
}

function personalLoginCandidate(input: {
  readonly computer: EnvironmentProviderComputer | undefined;
  readonly request: PersonalProfileLoginRequest;
  readonly profileRowsById: ReadonlyMap<string, string>;
  readonly client: HostClient<HostRpcRegistry> | null;
}): {
  readonly state: ComputerProviderState | undefined;
  readonly profile: ProviderProfile | null | undefined;
  readonly available: boolean;
  readonly isLocal: boolean;
} {
  const { computer, request, profileRowsById, client } = input;
  const state = computerProviderState(computer, request.providerId);
  const requested = request.profileId;
  const profile =
    requested === null
      ? null
      : state?.profiles.find((row) =>
          matchesRequestedProfile(row, requested, profileRowsById),
        );
  const route = client?.getActiveHost() ?? null;
  const isLocal = route?.kind === "local";
  const available =
    computer?.offline === false &&
    state !== undefined &&
    profile !== undefined &&
    route !== null &&
    providerCanStartProfileOauth(state, isLocal);
  return { state, profile, available, isLocal };
}

/** Absent for a sign-in named by a profile the environment does not list. */
function requestedProfileRow(
  props: Pick<
    PersonalProfileLoginProps,
    "request" | "profileRows" | "profileRowsById"
  >,
): AccountProfileRow<ConfigurationItem> | undefined {
  const requested = props.request.profileId;
  if (requested === null) return undefined;
  const rowKey = props.profileRowsById.get(requested) ?? requested;
  return props.profileRows.find(({ item }) => item.key === rowKey);
}

function personalLoginTitle(
  request: PersonalProfileLoginRequest,
  row: AccountProfileRow<ConfigurationItem> | undefined,
): string {
  if (request.profileId === null) return ADD_PROFILE_DIALOG_TITLE;
  return row === undefined
    ? "Sign in again"
    : profileSignInTitle(configurationProfile(row.item));
}

export function PersonalProviderProfileLogin(
  props: PersonalProfileLoginProps,
): ReactNode {
  const { request, onClose } = props;
  const pendingComputer = props.computers.find(
    (computer) => computer.hostId === request.hostId,
  );
  const client = useHostClientForHostId(request.hostId);
  const { state, profile, available, isLocal } = personalLoginCandidate({
    computer: pendingComputer,
    request,
    profileRowsById: props.profileRowsById,
    client,
  });
  const [admittedProfile, setAdmittedProfile] = useState<
    ProviderProfile | null | undefined
  >(undefined);
  if (admittedProfile === undefined && available) setAdmittedProfile(profile);
  const lost =
    admittedProfile !== undefined &&
    (pendingComputer === undefined || state === undefined);
  useEffect(() => {
    if (lost) onClose();
  }, [lost, onClose]);
  const row = requestedProfileRow(props);

  if (
    admittedProfile !== undefined &&
    state !== undefined &&
    pendingComputer !== undefined &&
    client !== null
  ) {
    return (
      <PersonalProfileLoginOnComputer
        {...props}
        state={state}
        profile={admittedProfile}
        computer={pendingComputer}
        client={client}
        isLocalHost={isLocal}
      />
    );
  }
  if (lost) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{personalLoginTitle(request, row)}</DialogTitle>
          <DialogDescription>
            Sign-in needs an available computer with this provider.
          </DialogDescription>
        </DialogHeader>
      </DialogContent>
    </Dialog>
  );
}

function PersonalProfileLoginOnComputer(
  props: PersonalProfileLoginProps & {
    readonly state: ComputerProviderState;
    readonly computer: EnvironmentProviderComputer;
    readonly profile: ProviderProfile | null;
    readonly client: HostClient<HostRpcRegistry>;
    readonly isLocalHost: boolean;
  },
): ReactNode {
  const { state, computer, profile, client, isLocalHost } = props;
  const [settled, setSettled] = useState(false);
  const scopedBinding = useScopedHostBinding({
    hostId: computer.hostId,
    client,
    status: "ready",
  });
  const reader = computer.profilesReader(state.providerId);
  const offersSignIns = computer.list?.offersSignIns === true;
  const admitDispatch = () =>
    computer.authorizeWrite(state.providerId, false, undefined);
  if (profile === null)
    return (
      <AddProviderProfileDialog
        target={null}
        targetResult={null}
        state={state}
        client={client}
        namedHostId={computer.hostId}
        isLocalHost={isLocalHost}
        admitDispatch={admitDispatch}
        validatedOutcomes={{ offersSignIns, reader }}
        open
        onOpenChange={(open) => {
          if (!open) props.onClose();
        }}
        onFailedAttempt={() => {}}
        onProfileCreated={props.onSignedIn}
      />
    );
  if (scopedBinding === null) return null;
  const row = requestedProfileRow(props);
  return (
    <ProfileSignInDialog
      profile={row === undefined ? profile : configurationProfile(row.item)}
      settled={settled}
      onClose={props.onClose}
    >
      {row === undefined ? null : (
        <ConfigurationProfileEligibility
          row={row}
          onOutcome={props.onOutcome}
        />
      )}
      <HostRuntimeContext.Provider value={scopedBinding}>
        <ProviderProfileReauthPanel
          state={state}
          profile={profile}
          isLocalHost={isLocalHost}
          admitDispatch={admitDispatch}
          recordEnvironmentId={
            profileUsesRecord(profile) ? props.environmentId : null
          }
          onCancel={props.onClose}
          onDone={() =>
            props.onSignedIn(profile.environmentProfileId ?? profile.profileId)
          }
          onSameAccountReconnected={(updated) =>
            props.onSignedIn(updated.environmentProfileId ?? updated.profileId)
          }
          signInOutcomes={
            offersSignIns
              ? {
                  reader,
                  onAddAsNewProfile: () => props.onAddAsNew(computer.hostId),
                  onSettledChange: setSettled,
                }
              : null
          }
        />
      </HostRuntimeContext.Provider>
    </ProfileSignInDialog>
  );
}

function ConfigurationProfileEligibility(props: {
  readonly row: AccountProfileRow<ConfigurationItem>;
  readonly onOutcome: (
    result: EnvironmentConfigurationItemWriteResponse,
  ) => void;
}): ReactNode {
  const { item } = props.row;
  const enablement = useConfigurationProfileEnablement(
    [props.row],
    props.onOutcome,
  );
  return (
    <ProfileEligibilityEditor
      profile={configurationProfile(item)}
      available
      pending={enablement.pending}
      disabledReason={enablement.disabledReason}
      onSetEnabled={(enabled) => enablement.setEnabled(item.key, enabled)}
    />
  );
}

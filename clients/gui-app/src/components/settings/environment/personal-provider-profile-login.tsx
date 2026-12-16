import { useEffect, useState, type ReactNode } from "react";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  profileSignInWithheld,
  profileUsesRecord,
} from "@/components/providers/provider-profile-model";
import { providerCanStartProfileOauth } from "@/components/providers/provider-signin-availability";
import { useScopedHostBinding } from "@/components/settings/host-scope/use-scoped-host-binding";
import { AddProviderProfileDialog } from "@/components/settings/panels/add-provider-profile-dialog";
import { ProviderProfileReauthPanel } from "@/components/settings/panels/provider-profile-reauth-panel";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { HostRuntimeContext, type HostRpcRegistry } from "@/lib/host";
import {
  computerProviderState,
  type ComputerProviderState,
} from "./environment-provider-accounts";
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
  readonly profileRowsById: ReadonlyMap<string, string>;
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

export function PersonalProviderProfileLogin(
  props: PersonalProfileLoginProps,
): ReactNode {
  const { request, onClose } = props;
  const [hostId, setHostId] = useState(request.hostId);
  const pendingComputer = props.computers.find(
    (computer) => computer.hostId === hostId,
  );
  const client = useHostClientForHostId(hostId);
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
  const title = request.profileId === null ? "Add a profile" : "Sign in again";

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
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {hostId === null
              ? "Choose a computer to sign in on."
              : "Sign-in needs an available computer with this provider."}
          </DialogDescription>
        </DialogHeader>
        {request.hostId === null
          ? props.computers.map((computer) => (
              <ProfileLoginComputerButton
                key={computer.hostId}
                computer={computer}
                request={request}
                profileRowsById={props.profileRowsById}
                onChoose={setHostId}
              />
            ))
          : null}
      </DialogContent>
    </Dialog>
  );
}

function ProfileLoginComputerButton(props: {
  readonly computer: EnvironmentProviderComputer;
  readonly request: PersonalProfileLoginRequest;
  readonly profileRowsById: ReadonlyMap<string, string>;
  readonly onChoose: (hostId: string) => void;
}): ReactNode {
  const { computer, request } = props;
  const client = useHostClientForHostId(computer.hostId);
  const { available } = personalLoginCandidate({
    computer,
    request,
    profileRowsById: props.profileRowsById,
    client,
  });
  return (
    <Button
      type="button"
      variant="outline"
      disabled={!available}
      onClick={() => props.onChoose(computer.hostId)}
    >
      {computer.name}
      {computer.offline ? " · Offline" : ""}
    </Button>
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
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Sign in again</DialogTitle>
          <DialogDescription>{computer.name}</DialogDescription>
        </DialogHeader>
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
              props.onSignedIn(
                profile.environmentProfileId ?? profile.profileId,
              )
            }
            onSameAccountReconnected={(updated) =>
              props.onSignedIn(
                updated.environmentProfileId ?? updated.profileId,
              )
            }
            signInOutcomes={
              offersSignIns
                ? {
                    reader,
                    onAddAsNewProfile: () => props.onAddAsNew(computer.hostId),
                    onSettledChange: () => {},
                  }
                : null
            }
          />
        </HostRuntimeContext.Provider>
      </DialogContent>
    </Dialog>
  );
}

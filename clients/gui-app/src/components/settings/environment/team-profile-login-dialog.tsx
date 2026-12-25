import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { useComputerNeededFor } from "@/hooks/host/use-computer-needed";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  ProviderId,
  ProviderProfile,
  ProviderCliState,
  ProviderLoginTargetRefusal,
} from "@traycer/protocol/host/provider-schemas";
import {
  AddProviderProfileDialog,
  AddProfileWaitingStep,
  type ProviderTargetLoginControls,
} from "@/components/settings/panels/add-provider-profile-dialog";
import { profileSignInTitle } from "@/components/providers/profile-sync-copy";
import { ProfileSignInDialog } from "@/components/settings/panels/profile-edit-dialog-presentation";
import {
  providerProfileLoginProgress,
  providerLoginDestinationSupported,
  resultWithoutRow,
  useProviderDestinationLoginFlow,
  type ProviderTargetLoginResult,
} from "@/components/settings/panels/use-provider-profile-login-flow";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useProvidersStartLoginForClient } from "@/hooks/providers/use-providers-start-login-mutation";
import { useProvidersDestinationAwaitLoginForClient } from "@/hooks/providers/use-providers-await-login-mutation";
import { useProvidersCancelLoginForClient } from "@/hooks/providers/use-providers-cancel-login-mutation";
import { useProvidersEnsurePackForClient } from "@/hooks/providers/use-providers-ensure-pack-mutation";
import { useProvidersSubmitLoginCodeForClient } from "@/hooks/providers/use-providers-submit-login-code-mutation";
import { useProvidersTouchLoginForClient } from "@/hooks/providers/use-providers-touch-login-mutation";
import { useProvidersLoginOwnershipForClient } from "@/hooks/providers/use-providers-login-ownership";
import {
  useHostNegotiatedMethodVersion,
  type NegotiatedMethodVersion,
} from "@/hooks/host/use-host-negotiated-method-version";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useOpenLink } from "@/lib/links/open-link";
import { Button } from "@/components/ui/button";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  canManageTeamProviderAccounts,
  useConfigurationSource,
} from "./configuration-source";
import { useTeamProviderSignInRead } from "./team-provider-records";
import { usePickedTeamLabel } from "./team-pick-label";
import { teamSignInRefusalText } from "./team-profile-login-copy";
import { TeamProfileLoginResult } from "./team-profile-login-result";

const TEAM_SIGN_IN_AWAIT_LOGIN_MINOR = 5;

interface TeamLoginProps {
  readonly providerId: ProviderId;
  readonly profile: ProviderProfile | null;
  readonly switchSourceProfileId: string | null;
  readonly environmentId: string;
  readonly targetHostId: string | null;
  readonly onClose: () => void;
  readonly onSelect: (profileId: string) => void;
  readonly onAddAsNew: () => void;
  /** The profile's agents switch, shown above a sign-in to that profile. */
  readonly eligibility: ReactNode;
}

export function TeamProfileLoginDialog(props: TeamLoginProps): ReactNode {
  const caller = useHostClient();
  const [loginHostId] = useState(
    () => props.targetHostId ?? caller.getActiveHostId(),
  );
  const client = useHostClientForHostId(loginHostId);
  // Signing in runs on a computer; with none serving while Traycer cloud
  // does, the dialog offers one instead of a refusal.
  const computerNeeded = useComputerNeededFor(
    loginHostId,
    "providers.startLogin",
  );
  const localHostId = useReactiveLocalHostId();
  const isLocalHost = loginHostId !== null && loginHostId === localHostId;
  const startVersion = useHostNegotiatedMethodVersion(
    client,
    "providers.startLogin",
  );
  const awaitVersion = useHostNegotiatedMethodVersion(
    client,
    "providers.awaitLogin",
  );
  const source = useConfigurationSource();
  const canManage = canManageTeamProviderAccounts(source);
  const tooOld = teamComputerTooOld({ client, startVersion, awaitVersion });
  const canRead = canManage && !tooOld;
  const records = useTeamProviderSignInRead(props.environmentId, canRead);
  const readingRecords = canRead && (records.isIdle || records.isPending);
  const refusalReason = teamLoginRefusal({
    tooOld,
    canManage,
    records: records.data ?? null,
    providerId: props.providerId,
    profileId: props.profile?.profileId ?? null,
  });
  const catalog = useProvidersListForClient(client, {
    enabled: client !== null && refusalReason === null,
    subscribed: true,
  });
  const state = catalog.data?.providers.find(
    (provider) => provider.providerId === props.providerId,
  );
  const teamName = usePickedTeamLabel(props.environmentId);
  if (teamName === null) return null;
  const refusal =
    refusalReason === null
      ? null
      : teamSignInRefusalText(refusalReason, teamName);
  if (
    state === undefined ||
    !readyToSignIn({ computerNeeded, refusal, readingRecords })
  )
    return (
      <TeamLoginNotReadyDialog
        profile={props.profile}
        teamName={teamName}
        computerNeeded={computerNeeded}
        refusal={refusal}
        readingRecords={readingRecords}
        catalogPending={catalog.isPending}
        clientAvailable={client !== null}
        onClose={props.onClose}
      />
    );
  if (props.profile !== null)
    return (
      <TeamProfileReauthDialog
        {...props}
        state={state}
        profile={props.profile}
        teamName={teamName}
        client={client}
        isLocalHost={isLocalHost}
      />
    );
  return (
    <TeamAddLoginContext.Provider value={{ ...props, teamName }}>
      <AddProviderProfileDialog
        state={{
          ...state,
          profiles: teamProfilesOf(records.data, props.providerId),
        }}
        client={client}
        isLocalHost={isLocalHost}
        open
        onOpenChange={(open) => {
          if (!open) props.onClose();
        }}
        onFailedAttempt={() => {}}
        onProfileCreated={(profileId) => {
          props.onSelect(profileId);
          props.onClose();
        }}
        target={{
          kind: "environment",
          environmentId: props.environmentId,
          profileId: null,
        }}
        targetResult={renderTeamAddLoginResult}
      />
    </TeamAddLoginContext.Provider>
  );
}

/** What a new profile sits beside: the team's, not those of the computer it signs in on. */
function teamProfilesOf(
  records: EnvironmentProfileRecords | null | undefined,
  providerId: ProviderId,
): ProviderProfile[] {
  const listed = records?.providers.find(
    (provider) => provider.providerId === providerId,
  );
  return (listed?.profiles ?? []).map((profile) => ({
    ...profile,
    environmentProfileId: profile.profileId,
  }));
}

/** Whether the dialog can offer a sign-in, rather than say why not. */
function readyToSignIn(input: {
  readonly computerNeeded: boolean;
  readonly refusal: string | null;
  readonly readingRecords: boolean;
}): boolean {
  return (
    !input.computerNeeded && input.refusal === null && !input.readingRecords
  );
}

function TeamLoginNotReadyDialog(props: {
  readonly profile: ProviderProfile | null;
  readonly teamName: string;
  readonly computerNeeded: boolean;
  readonly refusal: string | null;
  readonly readingRecords: boolean;
  readonly catalogPending: boolean;
  readonly clientAvailable: boolean;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {props.profile === null
              ? "Add a profile"
              : profileSignInTitle(props.profile)}
          </DialogTitle>
        </DialogHeader>
        <TeamLoginNotReadyBody {...props} />
      </DialogContent>
    </Dialog>
  );
}

function TeamLoginNotReadyBody(props: {
  readonly teamName: string;
  readonly computerNeeded: boolean;
  readonly refusal: string | null;
  readonly readingRecords: boolean;
  readonly catalogPending: boolean;
  readonly clientAvailable: boolean;
  readonly onClose: () => void;
}): ReactNode {
  if (props.computerNeeded) {
    return (
      <>
        <ComputerNeededState testId="team-sign-in-computer-needed" />
        <Button type="button" onClick={props.onClose}>
          Done
        </Button>
      </>
    );
  }
  if (
    props.readingRecords ||
    (props.catalogPending && props.clientAvailable && props.refusal === null)
  ) {
    return <MutedAgentSpinner />;
  }
  return (
    <>
      <p>
        {props.refusal ??
          `This computer can't sign in for ${props.teamName}. Use another computer.`}
      </p>
      <Button type="button" onClick={props.onClose}>
        Done
      </Button>
    </>
  );
}

function teamLoginRefusal(input: {
  readonly tooOld: boolean;
  readonly canManage: boolean;
  readonly records: EnvironmentProfileRecords | null;
  readonly providerId: ProviderId;
  readonly profileId: string | null;
}): ProviderLoginTargetRefusal | null {
  if (input.tooOld) return "unsupported-computer";
  if (!input.canManage) return "not-authorized";
  if (input.records?.profileSyncEnabled !== true) return "target-unavailable";
  if (
    input.profileId !== null &&
    !input.records.providers.some(
      (provider) =>
        provider.providerId === input.providerId &&
        provider.profiles.some(
          (profile) => profile.profileId === input.profileId,
        ),
    )
  )
    return "target-removed";
  return null;
}

function teamComputerTooOld(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly startVersion: NegotiatedMethodVersion;
  readonly awaitVersion: NegotiatedMethodVersion;
}): boolean {
  if (input.client === null) return true;
  if (input.startVersion === null || input.awaitVersion === null) return false;
  if (input.awaitVersion === false) return true;
  return (
    !providerLoginDestinationSupported(input.client) ||
    input.awaitVersion.minor < TEAM_SIGN_IN_AWAIT_LOGIN_MINOR
  );
}

function TeamProfileReauthDialog(
  props: TeamLoginProps & {
    readonly state: ProviderCliState;
    readonly client: HostClient<HostRpcRegistry> | null;
    readonly isLocalHost: boolean;
    readonly profile: ProviderProfile;
    readonly teamName: string;
  },
): ReactNode {
  const client = props.client;
  const startLoginHostId = useRequesterHostId(client);
  const openLink = useOpenLink();
  const startLogin = useProvidersStartLoginForClient(client, undefined);
  const awaitLogin = useProvidersDestinationAwaitLoginForClient(
    { client, getCacheHostId: () => client?.getActiveHostId() ?? null },
    true,
  );
  const cancelLogin = useProvidersCancelLoginForClient(client);
  const submittedLoginCode = useSubmittedSecretInput<string>(
    "Provider login code input is unavailable.",
  );
  const submitLoginCode = useProvidersSubmitLoginCodeForClient(
    client,
    submittedLoginCode.read,
    submittedLoginCode.clear,
    undefined,
  );
  const touchLogin = useProvidersTouchLoginForClient(client, undefined);
  const ensurePack = useProvidersEnsurePackForClient(client, undefined);
  const supportsLoginOwnership = useProvidersLoginOwnershipForClient(client);
  const flow = useProviderDestinationLoginFlow(
    {
      hostBlock: null,
      supportsLoginOwnership,
      startLoginHostId,
      mode: "reauth",
      providerId: props.providerId,
      existingProfileId: null,
      loginCapability: props.state.loginCapability,
      startLogin,
      awaitLogin,
      cancelLogin,
      submitLoginCode,
      setSubmittedLoginCode: submittedLoginCode.set,
      touchLogin,
      ensurePack,
      failureMessages: {
        notStarted: "Sign-in did not start. Try again when ready.",
        notFinished: "Sign-in did not finish. Try again.",
      },
      onFailed: () => {},
    },
    null,
    {
      kind: "environment",
      environmentId: props.environmentId,
      profileId: props.profile.profileId,
    },
    client,
  );
  const started = useRef(false);
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      flow.start({ label: null, shareSkillsAndPlugins: false });
    }
  }, [flow]);
  const completed = flow.state.kind === "completed";
  // The computer has the sign-in and has not named its profile yet: closing
  // leaves it there, it does not cancel it.
  const pendingSentence = resultWithoutRow(flow.state);
  const settled =
    flow.state.kind === "target-refused" ||
    flow.state.kind === "target-outcome" ||
    flow.state.kind === "failed" ||
    pendingSentence !== null ||
    completed;
  const close = (): void => {
    if (!settled) flow.cancel();
    props.onClose();
  };
  const closeOnCompleted = useRef(false);
  useEffect(() => {
    if (!completed || closeOnCompleted.current) return;
    closeOnCompleted.current = true;
    props.onClose();
  });
  let body: ReactNode;
  if (
    flow.state.kind === "target-refused" ||
    flow.state.kind === "target-outcome"
  ) {
    body = (
      <TeamProfileLoginResult
        {...props}
        result={flow.state}
        controls={null}
        entryProfile={props.profile}
      />
    );
  } else if (pendingSentence !== null) {
    body = (
      <>
        <p role="status">{pendingSentence}</p>
        <Button type="button" onClick={close}>
          Done
        </Button>
      </>
    );
  } else if (flow.state.kind === "failed") {
    body = (
      <>
        <p role="status">{flow.state.message}</p>
        <Button type="button" onClick={close}>
          Done
        </Button>
      </>
    );
  } else {
    body = (
      <AddProfileWaitingStep
        {...providerProfileLoginProgress(flow.state)}
        loginCapability={props.state.loginCapability}
        isLocalHost={props.isLocalHost}
        queuePending={flow.startPending}
        startingCopy={flow.startingCopy}
        cancelPending={flow.cancelPending}
        cancelDisabled={flow.commitPending}
        codePaste={flow.codePaste}
        onOpenExternalLink={(url) => {
          void openLink(url, "auth", null);
        }}
        onCancel={close}
      />
    );
  }
  return (
    <ProfileSignInDialog
      profile={props.profile}
      settled={settled}
      onClose={close}
    >
      {props.eligibility}
      {body}
    </ProfileSignInDialog>
  );
}

const TeamAddLoginContext = createContext<
  (TeamLoginProps & { readonly teamName: string }) | null
>(null);

function renderTeamAddLoginResult(
  result: ProviderTargetLoginResult,
  controls: ProviderTargetLoginControls,
): ReactNode {
  return <TeamAddLoginResult result={result} controls={controls} />;
}

function TeamAddLoginResult(props: {
  readonly result: ProviderTargetLoginResult;
  readonly controls: ProviderTargetLoginControls;
}): ReactNode {
  const context = useContext(TeamAddLoginContext);
  if (context === null) return null;
  return (
    <TeamProfileLoginResult
      {...context}
      result={props.result}
      controls={props.controls}
      entryProfile={null}
    />
  );
}

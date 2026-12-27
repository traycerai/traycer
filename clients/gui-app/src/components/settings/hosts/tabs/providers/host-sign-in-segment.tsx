import { useState, type ReactNode } from "react";
import { LogIn } from "lucide-react";
import { anyAbortSignal } from "@traycer-clients/shared/auth/request-abort";
import { AMBIENT_PROFILE_ID_SENTINEL } from "@traycer/protocol/host/agent/shared";
import { providerSupportsManagedProfiles } from "@traycer/protocol/host/provider-profile-inheritance";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  guardHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  mayChangeConfiguration,
  useConfigurationSource,
  useLiveFlag,
} from "@/components/settings/environment/configuration-source";
import { EnvironmentLocalSignInDialog } from "@/components/settings/environment/environment-local-sign-in-dialog";
import {
  computerProviderState,
  type ComputerProviderState,
} from "@/components/settings/environment/environment-provider-accounts";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { TeamViewingHostBinding } from "@/components/settings/environment/team-viewing-host-binding";
import {
  useEnvironmentProviderComputers,
  type EnvironmentProviderComputer,
} from "@/components/settings/environment/use-environment-provider-computers";
import { profileCommitId } from "@/components/providers/provider-profile-model";
import { EmbeddedProviderRateLimitForProvider } from "@/components/settings/panels/provider-rate-limit-section";
import { useLocalProviderSignInMode } from "@/components/settings/panels/use-local-provider-sign-in-mode";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useConfigurationHostListQuery } from "@/hooks/environment/use-configuration-host-list-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useRequesterHost } from "@/hooks/host/use-requester-host-id";
import { useCloudProviderKeyScope } from "@/hooks/providers/use-cloud-provider-api-key-query";
import { useProvidersSetProfileEnabledForClient } from "@/hooks/providers/use-providers-set-profile-enabled-mutation";
import {
  hasUsableCredential,
  isRateLimitProfileFetchEligible,
  resolveRateLimitFetchEligibility,
} from "@/lib/rate-limit-providers";
import { HostSignInCard, type HostSignInSwitch } from "./host-sign-in-card";
import type { HostLiveReadiness, HostTabMeta } from "./use-host-live-readiness";

interface HostSignInSegmentProps {
  readonly environmentId: string;
  readonly hostId: string;
  readonly providerId: ProviderId;
  readonly meta: HostTabMeta;
  readonly readiness: HostLiveReadiness;
  readonly canEdit: boolean;
}

/** The provider's own CLI login on one computer, which no environment holds. */
export function HostSignInSegment(props: HostSignInSegmentProps): ReactNode {
  const providerName = PROVIDER_DISPLAY_NAMES[props.providerId];
  return (
    <section
      aria-label="Local sign-in"
      className="flex min-w-0 max-w-2xl flex-col gap-3"
      data-testid="host-sign-in-segment"
    >
      <p className="text-ui-sm text-muted-foreground">
        The account {providerName} is signed in to on{" "}
        {props.meta.hostDisplayName}. It stays on this computer.
      </p>
      <HostSignInBody {...props} />
    </section>
  );
}

function HostSignInBody(props: HostSignInSegmentProps): ReactNode {
  const { environmentId, hostId, providerId, meta, readiness } = props;
  const inventory = useConfigurationHostListQuery({
    environmentId,
    enabled: true,
    poll: false,
  });
  const computer = useEnvironmentProviderComputers(
    inventory,
    { ...useCloudProviderKeyScope(), environmentId },
    meta.isPersonalEnvironment,
    { hostId, readable: readiness.liveReadable },
  ).at(0);
  const state = computerProviderState(computer, providerId);
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];

  if (computer !== undefined && state?.localSignIn !== undefined)
    return <HostSignInAccount {...props} computer={computer} state={state} />;
  if (state !== undefined)
    return (
      <HostSignInNote>
        {providerName} has no sign-in of its own on this computer.
      </HostSignInNote>
    );
  if (readiness.offlineNote !== null)
    return <HostSignInNote>{readiness.offlineNote}</HostSignInNote>;
  if (inventory.isPending || computer?.query.isFetching === true)
    return (
      <div role="status" aria-label="Loading the local sign-in">
        <MutedAgentSpinner />
      </div>
    );
  // A computer that joined moments ago says so before the cloud's list does.
  if (computer === undefined && inventory.isSuccess)
    return (
      <TeamReadFailed
        message={`${meta.hostDisplayName} isn't confirmed in ${meta.environmentName} yet. Its sign-in shows here once it is.`}
        onRetry={() => void inventory.refetch()}
      />
    );
  const refetch = computer?.query.refetch ?? inventory.refetch;
  return (
    <TeamReadFailed
      message="Couldn't read this computer's sign-in."
      onRetry={() => void refetch()}
    />
  );
}

function HostSignInNote(props: { readonly children: ReactNode }): ReactNode {
  return (
    <p
      role="status"
      className="rounded-lg border border-dashed border-border/60 p-3 text-ui-sm text-muted-foreground"
    >
      {props.children}
    </p>
  );
}

interface LocalAccount {
  readonly profile: ProviderProfile | null;
  /** The environment profile that is this same account, which governs its use. */
  readonly coveredBy: string | null;
}

function localAccountOf(state: ComputerProviderState): LocalAccount {
  const own =
    state.localSignIn?.disabledProfile ??
    state.profiles.find((profile) => profile.kind === "ambient");
  if (own !== undefined) return { profile: own, coveredBy: null };
  const same = state.profiles.find(
    (profile) => profile.terminalOnThisComputer === true,
  );
  return same === undefined
    ? { profile: null, coveredBy: null }
    : { profile: same, coveredBy: same.label };
}

function accountTitle(
  state: ComputerProviderState,
  profile: ProviderProfile | null,
): string {
  if (profile !== null && hasUsableCredential(profile.auth.status))
    return (
      profile.identity?.email ?? profile.auth.badgeText ?? "Account not named"
    );
  return state.localSignIn?.status === "signed-out" ||
    profile?.auth.status === "unauthenticated"
    ? "Not signed in"
    : "Not checked";
}

function HostSignInAccount(
  props: HostSignInSegmentProps & {
    readonly computer: EnvironmentProviderComputer;
    readonly state: ComputerProviderState;
  },
): ReactNode {
  const { computer, state, providerId, hostId } = props;
  const [signingIn, setSigningIn] = useState(false);
  const canEdit = useCanEditSignIns(props);
  // A request that lost its permission must not start again when it returns.
  if (signingIn && !canEdit) setSigningIn(false);
  const client = useHostClientForHostId(hostId);
  const mode = useLocalProviderSignInMode(
    state,
    hostId,
    useRequesterHost(client)?.kind === "local",
  );
  const { profile, coveredBy } = localAccountOf(state);
  const signedIn = profile !== null && hasUsableCredential(profile.auth.status);
  const agentsSwitch = useAgentsSwitch({
    computer,
    state,
    canEdit,
    // A profile that is this same account has a switch of its own.
    offered: coveredBy === null && profile !== null,
  });
  const offersSignIn =
    state.localSignIn?.needsSignIn === true && canEdit && mode !== null;
  return (
    <>
      <HostSignInCard
        providerId={providerId}
        title={accountTitle(state, profile)}
        account={signedIn ? profile : null}
        offline={computer.offline}
        coveredBy={coveredBy}
        configurationName={props.meta.environmentName}
        agentsSwitch={agentsSwitch}
        limits={
          profile === null || computer.offline ? null : (
            <HostSignInLimits
              hostId={hostId}
              state={state}
              profile={profile}
              canResetCredit={props.canEdit}
            />
          )
        }
        action={
          offersSignIn ? (
            <Button
              type="button"
              size="sm"
              className="shrink-0"
              disabled={computer.offline}
              onClick={() => setSigningIn(true)}
            >
              <LogIn data-icon="inline-start" />
              Sign in
            </Button>
          ) : null
        }
      />
      {signingIn ? (
        <EnvironmentLocalSignInDialog
          computers={[computer]}
          request={{ hostId, providerId }}
          onClose={() => setSigningIn(false)}
        />
      ) : null}
    </>
  );
}

/** Read from this computer, whichever one the rest of the window is on. */
function HostSignInLimits(props: {
  readonly hostId: string;
  readonly state: ComputerProviderState;
  readonly profile: ProviderProfile;
  readonly canResetCredit: boolean;
}): ReactNode {
  const { state, profile } = props;
  if (
    !isRateLimitProfileFetchEligible(
      resolveRateLimitFetchEligibility(state),
      profile,
    )
  )
    return null;
  return (
    <TeamViewingHostBinding hostId={props.hostId} unavailable={null}>
      <EmbeddedProviderRateLimitForProvider
        providerId={state.providerId}
        profileId={profileCommitId(profile)}
        usageUpdatedAt={profile.usageUpdatedAt}
        fetchEligible
        canResetCredit={props.canResetCredit}
        manualRefresh
      />
    </TeamViewingHostBinding>
  );
}

/** A person's own computer that serves this window read-only still takes their sign-in. */
function useCanEditSignIns(props: HostSignInSegmentProps): boolean {
  const source = useConfigurationSource();
  return (
    props.canEdit ||
    (source.kind === "pool" &&
      source.environmentId === props.environmentId &&
      mayChangeConfiguration(source.effectiveRole))
  );
}

function useAgentsSwitch(input: {
  readonly computer: EnvironmentProviderComputer;
  readonly state: ComputerProviderState;
  readonly canEdit: boolean;
  readonly offered: boolean;
}): HostSignInSwitch | null {
  const { computer, state } = input;
  const supportsToggle = useHostSupportsMethod(
    computer.hostId,
    "providers.setProfileEnabled",
  );
  const mayWrite = useLiveFlag(input.canEdit);
  const setEnabled = useProvidersSetProfileEnabledForClient(
    useHostClientForHostId(computer.hostId),
    state.providerId,
    async () => {
      const admission = await computer.authorizeWrite(
        state.providerId,
        false,
        undefined,
      );
      // The permission can go while the computer is asked, or while this queues.
      return {
        ...admission,
        signal: guardHostDispatch(
          anyAbortSignal([admission.signal]),
          () => mayWrite() && hostDispatchIsCurrent(admission.signal),
        ),
      };
    },
  );
  const enabled = state.localSignIn?.status !== "disabled";
  if (
    (enabled && !input.offered) ||
    !localSignInToggleAvailable(state, supportsToggle || computer.offline)
  )
    return null;
  return {
    label: `Allow agents to use the local sign-in on ${computer.name}`,
    enabled,
    disabled: !input.canEdit || setEnabled.isPending || computer.offline,
    onChange: (next) =>
      setEnabled.mutate({
        providerId: state.providerId,
        profileId: AMBIENT_PROFILE_ID_SENTINEL,
        enabled: next,
      }),
  };
}

function localSignInToggleAvailable(
  state: ComputerProviderState,
  supportsToggle: boolean,
): boolean {
  if (!supportsToggle || !providerSupportsManagedProfiles(state.providerId))
    return false;
  // The host allows clearing a saved disablement without a managed profile.
  if (state.localSignIn?.status === "disabled") return true;
  // Only a row backed by this computer's registry can establish Off support.
  return state.profiles.some(
    (profile) => profile.kind === "managed" && profile.recordVersion === 1,
  );
}

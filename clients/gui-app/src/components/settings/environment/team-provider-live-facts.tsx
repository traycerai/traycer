import { useState, type ReactNode } from "react";
import type { EnvironmentPlan } from "@traycer/protocol/host/environment/configuration-contracts";
import type {
  ProviderCliState,
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { useConfigurationPlansQuery } from "@/hooks/environment/team/use-plans-query";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { unreachableNoticeTitle } from "@/components/settings/host-scope/host-scope-status";
import { ProviderRateLimitForProvider } from "@/components/settings/panels/provider-rate-limit-section";
import {
  isRateLimitProfileFetchEligible,
  resolveRateLimitFetchEligibility,
} from "@/lib/rate-limit-providers";
import { TeamViewingHostBinding } from "./team-viewing-host-binding";
import { TeamViewingHostPicker } from "./team-viewing-host-picker";
import {
  canManageTeamProviderAccounts,
  useConfigurationSource,
  type ConfigurationSource,
} from "./configuration-source";
import { usePickedTeamLabel } from "./team-pick-label";
import { TeamReadFailed } from "./team-read-failed";
import { TeamContentNeedsHost } from "./team-content-needs-host";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import type { EnvironmentProviderComputer } from "./use-environment-provider-computers";
import {
  useTeamProviderRecords,
  type TeamProviderRecords,
} from "./team-provider-records";
import {
  profileSignInWithheld,
  resolveProfilePin,
} from "@/components/providers/provider-profile-model";

export function TeamProviderLiveFacts(props: {
  readonly providerId: ProviderId;
  readonly computer: Pick<
    EnvironmentProviderComputer,
    "name" | "offline" | "list" | "query"
  > | null;
  readonly onSignInProfile?: (profileId: string, hostId: string) => void;
}): ReactNode {
  const scope = useTeamViewingHost();
  const source = useConfigurationSource();
  const records = useTeamProviderRecords();
  const name =
    usePickedTeamLabel(source.kind === "pool" ? source.environmentId : "") ??
    "this team";
  const { computer } = props;
  const linkedProfileIds = linkedPlanProfileIds(
    useConfigurationPlansQuery().data?.plans ?? [],
    props.providerId,
  );
  const [picking, setPicking] = useState(false);
  const state =
    computer?.offline === false
      ? computer.list?.providers.find(
          (provider) => provider.providerId === props.providerId,
        )
      : undefined;
  const { hostLabel, hostId: viewingHostId } = scope.viewingHost ?? {
    hostLabel: null,
    hostId: null,
  };
  const offlineMessage =
    computer?.offline === true ? `${unreachableNoticeTitle(computer)}.` : null;
  const offlineNotice =
    offlineMessage === null ? null : (
      <p
        role="status"
        className="wrap-anywhere text-ui-sm text-muted-foreground"
      >
        {offlineMessage}
      </p>
    );
  const noHost = (
    <TeamContentNeedsHost
      content="rate-limits"
      teamName={name}
      onPickHost={() => setPicking(true)}
    />
  );
  return (
    <div className="flex flex-col gap-3">
      <section className="flex flex-col gap-3 rounded-lg border border-border/60 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-ui-sm font-medium">Rate limits</h3>
          <TeamViewingHostPicker
            open={picking}
            onOpenChange={setPicking}
            configurationName={name}
          />
        </div>
        <TeamViewingHostBinding unavailable={offlineNotice ?? noHost}>
          {teamProviderListFailure(computer, viewingHostId, offlineMessage) ??
            offlineNotice}
          {state === undefined ? null : (
            <>
              <NextRunBinaryLine
                state={state}
                hostName={hostLabel ?? "This host"}
              />
              <TeamPlanLimits
                providerId={props.providerId}
                state={state}
                linkedProfileIds={linkedProfileIds}
                signInProfiles={teamSignInProfiles(records, props.providerId)}
                onSignInProfile={teamSignInAction(
                  source,
                  viewingHostId,
                  props.onSignInProfile,
                )}
              />
            </>
          )}
        </TeamViewingHostBinding>
      </section>
    </div>
  );
}

function teamProviderListFailure(
  computer: Pick<EnvironmentProviderComputer, "query"> | null,
  hostId: string | null,
  offlineMessage: string | null,
): ReactNode {
  const query = computer?.query;
  if (query?.isError !== true || query.refetch === null) return null;
  const { refetch } = query;
  return (
    <TeamReadFailed
      message={offlineMessage ?? "Couldn't read this host's providers."}
      onRetry={() => {
        if (hostId !== null) redialHostForRetry(hostId);
        void refetch();
      }}
    />
  );
}

function teamSignInProfiles(
  records: TeamProviderRecords | null,
  providerId: ProviderId,
): readonly ProviderProfile[] {
  if (records === null || records.readPending || records.readFailed) return [];
  return (
    records.providers.find((provider) => provider.providerId === providerId)
      ?.profiles ?? []
  );
}

function teamSignInAction(
  source: ConfigurationSource,
  hostId: string | null,
  onSignIn: ((profileId: string, hostId: string) => void) | undefined,
): ((profileId: string) => void) | null {
  if (
    !canManageTeamProviderAccounts(source) ||
    hostId === null ||
    onSignIn === undefined
  )
    return null;
  return (profileId) => onSignIn(profileId, hostId);
}

/** The next executable reported by the viewing host. */
function NextRunBinaryLine(props: {
  readonly state: ProviderCliState;
  readonly hostName: string;
}): ReactNode {
  const binary = props.state.nextRunBinary;
  if (binary === undefined || binary === null) return null;
  return (
    <p className="min-w-0 wrap-anywhere text-ui-xs text-muted-foreground">
      {props.hostName} uses: {binary.path ?? "Included agent"}
      {binary.version === null ? "" : ` · ${binary.version}`}.
    </p>
  );
}

/** The profiles of the team's linked plans for this provider. */
function linkedPlanProfileIds(
  plans: readonly EnvironmentPlan[],
  providerId: ProviderId,
): readonly string[] {
  return plans
    .filter(
      (plan) =>
        plan.harness === providerIdToGuiHarnessId(providerId) &&
        plan.status === "linked",
    )
    .map((plan) => plan.profileId);
}

/**
 * The limits of the team's linked plans as this host signs them in: each
 * linked plan is a managed profile on the host, read with that profile's own
 * eligibility. The host's ambient login is never a team plan's source.
 *
 * A linked plan with no profile of its id here draws nothing: a copy the host
 * received through profile sync has a local id of its own, and
 * `providers.list` names only that one, so nothing can be said about the
 * plan from here.
 */
function TeamPlanLimits(props: {
  readonly providerId: ProviderId;
  readonly state: ProviderCliState;
  readonly linkedProfileIds: readonly string[];
  readonly signInProfiles: readonly ProviderProfile[];
  readonly onSignInProfile: ((profileId: string) => void) | null;
}): ReactNode {
  const eligibility = resolveRateLimitFetchEligibility(props.state);
  const profiles = props.state.profiles.filter(
    (profile) =>
      profile.kind === "managed" &&
      props.linkedProfileIds.includes(profile.profileId),
  );
  if (props.linkedProfileIds.length === 0) return null;
  return profiles.map((profile) => (
    <ProviderRateLimitForProvider
      key={profile.profileId}
      providerId={props.providerId}
      profileId={profile.profileId}
      onSignIn={
        props.onSignInProfile === null ||
        profileSignInWithheld(profile) ||
        !canSignInTeamProfile(props.signInProfiles, profile.profileId)
          ? null
          : () => props.onSignInProfile?.(profile.profileId)
      }
      usageUpdatedAt={profile.usageUpdatedAt}
      fetchEligible={isRateLimitProfileFetchEligible(eligibility, profile)}
    />
  ));
}

function canSignInTeamProfile(
  profiles: readonly ProviderProfile[],
  profileId: string,
): boolean {
  const resolved = resolveProfilePin(profiles, [], profileId);
  return (
    resolved.kind === "row" &&
    resolved.profile.readability?.kind !== "unreadable" &&
    resolved.profile.presence?.kind !== "revoking"
  );
}

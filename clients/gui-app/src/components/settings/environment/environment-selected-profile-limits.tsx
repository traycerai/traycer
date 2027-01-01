import type { ReactNode } from "react";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { unreachableNoticeTitle } from "@/components/settings/host-scope/host-scope-status";
import {
  EmbeddedProviderRateLimitForProvider,
  ProviderRateLimitForProvider,
} from "@/components/settings/panels/provider-rate-limit-section";
import { providerSupportsManagedProfiles } from "@traycer/protocol/host/provider-profile-inheritance";
import { providerSupportsPersonalProfileSignIn } from "@/components/settings/panels/provider-settings-tabs";
import {
  isRateLimitCapableProvider,
  isRateLimitProfileFetchEligible,
  resolveRateLimitFetchEligibility,
} from "@/lib/rate-limit-providers";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import {
  profileSignInWithheld,
  resolveProfilePin,
} from "@/components/providers/provider-profile-model";
import {
  canManageTeamProviderAccounts,
  mayChangeConfiguration,
  useCanEditConfiguration,
  useConfigurationSource,
  type ConfigurationSource,
} from "./configuration-source";
import {
  computerProviderState,
  matchedHostProfileForRow,
} from "./environment-provider-accounts";
import { TeamContentNeedsHost } from "./team-content-needs-host";
import { useConfigurationName } from "./team-pick-label";
import {
  useTeamProviderRecords,
  type TeamProviderRecords,
} from "./team-provider-records";
import { TeamReadFailed } from "./team-read-failed";
import { TeamViewingHostBinding } from "./team-viewing-host-binding";
import type { EnvironmentProviderComputer } from "./use-environment-provider-computers";

type ViewingComputer = Pick<
  EnvironmentProviderComputer,
  "hostId" | "name" | "offline" | "list" | "query"
>;

type ViewingComputerLimitGuard =
  | { readonly kind: "none" }
  | { readonly kind: "blocked"; readonly content: ReactNode }
  | {
      readonly kind: "ready";
      readonly computer: ViewingComputer;
      readonly viewingHostId: string;
      readonly unavailable: ReactNode;
    };

function useViewingComputerLimitGuard(
  computer: ViewingComputer | null,
): ViewingComputerLimitGuard {
  const scope = useTeamViewingHost();
  const configurationName = useConfigurationName();
  const viewingHostId = computer?.hostId ?? scope.viewingHost?.hostId ?? null;
  const offlineMessage =
    computer?.offline === true ? `${unreachableNoticeTitle(computer)}.` : null;
  const offlineNotice = renderStatusNotice(offlineMessage);
  const failure = computerListFailure(computer, viewingHostId, offlineMessage);
  const noHost = (
    <TeamContentNeedsHost
      content="rate-limits"
      teamName={configurationName}
      onPickHost={null}
    />
  );
  const unavailable = offlineNotice ?? noHost;

  if (viewingHostId === null) {
    if (scope.hosts.isPending) {
      return { kind: "none" };
    }
    return {
      kind: "blocked",
      content: (
        <TeamViewingHostBinding hostId={null} unavailable={unavailable}>
          {null}
        </TeamViewingHostBinding>
      ),
    };
  }
  if (computer === null) {
    return { kind: "none" };
  }
  if (failure !== null || offlineNotice !== null) {
    return {
      kind: "blocked",
      content: (
        <TeamViewingHostBinding
          hostId={viewingHostId}
          unavailable={unavailable}
        >
          {failure ?? offlineNotice}
        </TeamViewingHostBinding>
      ),
    };
  }
  if (computer.query.isError) {
    return {
      kind: "blocked",
      content: (
        <TeamViewingHostBinding
          hostId={viewingHostId}
          unavailable={unavailable}
        >
          {renderStatusNotice("Couldn't read this host's providers.")}
        </TeamViewingHostBinding>
      ),
    };
  }
  return { kind: "ready", computer, viewingHostId, unavailable };
}

/**
 * Embedded rate limits inside the unified Profiles card, scoped strictly to
 * the currently selected environment profile.
 */
export function EnvironmentSelectedProfileLimits(props: {
  readonly providerId: ProviderId;
  readonly selectedRowKey: string;
  readonly profileRowsById: ReadonlyMap<string, string>;
  readonly computer: ViewingComputer | null;
  readonly onSignInProfile:
    | ((profileId: string, hostId: string) => void)
    | null;
}): ReactNode {
  const source = useConfigurationSource();
  const canEdit = useCanEditConfiguration();
  const records = useTeamProviderRecords();
  const guard = useViewingComputerLimitGuard(props.computer);
  if (!isRateLimitCapableProvider(props.providerId)) return null;
  if (guard.kind === "none") return null;
  if (guard.kind === "blocked") {
    return (
      <div className="border-t border-border/60 pt-3">{guard.content}</div>
    );
  }

  const state = computerProviderState(guard.computer, props.providerId);
  const hostProfile = matchedHostProfileForRow(
    state,
    props.selectedRowKey,
    props.profileRowsById,
  );
  if (state === undefined || hostProfile === null) return null;

  const eligibility = resolveRateLimitFetchEligibility(state);
  const onSignIn = profileRateLimitSignInAction({
    source,
    records,
    providerId: props.providerId,
    selectedRowKey: props.selectedRowKey,
    hostProfile,
    viewingHostId: guard.viewingHostId,
    onSignInProfile: props.onSignInProfile,
  });

  return (
    <TeamViewingHostBinding
      hostId={guard.viewingHostId}
      unavailable={guard.unavailable}
    >
      <EmbeddedProviderRateLimitForProvider
        providerId={props.providerId}
        canResetCredit={canEdit}
        manualRefresh
        profileId={hostProfile.profileId}
        usageUpdatedAt={hostProfile.usageUpdatedAt}
        fetchEligible={isRateLimitProfileFetchEligible(
          eligibility,
          hostProfile,
        )}
        onSignIn={onSignIn}
      />
    </TeamViewingHostBinding>
  );
}

/**
 * Rate-limit surface when the provider has no environment profiles yet: keeps
 * the no-computer / offline prompt and shows unscoped limits for key-backed
 * providers (or Personal's own ambient sign-in). A team never reads a host's
 * ambient login as a team plan.
 */
export function EnvironmentNoProfileRateLimits(props: {
  readonly providerId: ProviderId;
  readonly personal: boolean;
  readonly computer: ViewingComputer | null;
}): ReactNode {
  const canEdit = useCanEditConfiguration();
  const guard = useViewingComputerLimitGuard(props.computer);
  if (!isRateLimitCapableProvider(props.providerId)) return null;
  if (guard.kind === "none") return null;
  if (guard.kind === "blocked") {
    return (
      <div className="rounded-lg border border-border/60 p-3">
        {guard.content}
      </div>
    );
  }

  const state = computerProviderState(guard.computer, props.providerId);
  if (state === undefined) return null;
  // The page's "Not signed in" row says it all, as it does in the usage panel.
  if (state.localSignIn?.needsSignIn === true) return null;

  const ambientEligible = resolveRateLimitFetchEligibility(state).ambient;
  const showUnscoped =
    !providerSupportsManagedProfiles(props.providerId) ||
    (props.personal && ambientEligible);
  if (!showUnscoped) return null;

  return (
    <TeamViewingHostBinding
      hostId={guard.viewingHostId}
      unavailable={guard.unavailable}
    >
      <ProviderRateLimitForProvider
        providerId={props.providerId}
        canResetCredit={canEdit}
        profileId={null}
        usageUpdatedAt={null}
        fetchEligible={ambientEligible}
        onSignIn={null}
      />
    </TeamViewingHostBinding>
  );
}

function renderStatusNotice(message: string | null): ReactNode {
  if (message === null) return null;
  return (
    <p role="status" className="wrap-anywhere text-ui-sm text-muted-foreground">
      {message}
    </p>
  );
}

function computerListFailure(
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

function profileRateLimitSignInAction(input: {
  readonly source: ConfigurationSource;
  readonly records: TeamProviderRecords | null;
  readonly providerId: ProviderId;
  readonly selectedRowKey: string;
  readonly hostProfile: ProviderProfile;
  readonly viewingHostId: string;
  readonly onSignInProfile:
    | ((profileId: string, hostId: string) => void)
    | null;
}): (() => void) | null {
  const {
    source,
    records,
    providerId,
    selectedRowKey,
    hostProfile,
    viewingHostId,
    onSignInProfile,
  } = input;
  if (
    source.kind !== "pool" ||
    onSignInProfile === null ||
    profileSignInWithheld(hostProfile)
  )
    return null;
  if (source.configuration === "personal") {
    return mayChangeConfiguration(source.effectiveRole) &&
      providerSupportsPersonalProfileSignIn(providerId)
      ? () => onSignInProfile(selectedRowKey, viewingHostId)
      : null;
  }
  if (!canManageTeamProviderAccounts(source)) return null;
  const lookupId = hostProfile.environmentProfileId ?? hostProfile.profileId;
  const teamProfileId = signInTeamProfileId(
    teamSignInProfiles(records, providerId),
    lookupId,
  );
  if (teamProfileId === null) return null;
  return () => onSignInProfile(teamProfileId, viewingHostId);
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

function signInTeamProfileId(
  profiles: readonly ProviderProfile[],
  lookupId: string,
): string | null {
  const resolved = resolveProfilePin(profiles, [], lookupId);
  if (
    resolved.kind !== "row" ||
    resolved.profile.readability?.kind === "unreadable" ||
    resolved.profile.presence?.kind === "revoking" ||
    resolved.profile.apiKey?.configured === true ||
    profileSignInWithheld(resolved.profile)
  ) {
    return null;
  }
  return resolved.profile.profileId;
}

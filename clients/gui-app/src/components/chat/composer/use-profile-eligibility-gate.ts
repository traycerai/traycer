import { useListActivity } from "@/components/home/composer/surface-activity-hooks";
import type {
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import type { GuiHarnessId } from "@traycer/protocol/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  profileCommitId,
  removedProfilesForProvider,
  resolvedProfileRow,
} from "@/components/providers/provider-profile-model";
import { useAccountProfileSetEnabledForClient } from "@/hooks/providers/use-account-profile-set-enabled";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useProviderProfileEnablementPending } from "@/hooks/providers/use-providers-set-profile-enabled-mutation";
import type { HostRpcRegistry } from "@/lib/host";
import { guiHarnessIdToProviderId } from "@/lib/provider-ordering";

export interface ProfileEligibilityGate {
  readonly disabled: boolean;
  readonly profileLabel: string | null;
  readonly enablePending: boolean;
  readonly enableProfile: () => void;
}

const NO_PROFILES: readonly ProviderProfile[] = [];

interface ObservedProfileEligibilityGate extends ProfileEligibilityGate {
  readonly providersList: ProvidersListResponse | undefined;
}

export function useProfileEligibilityGate(
  client: HostClient<HostRpcRegistry> | null,
  harnessId: GuiHarnessId,
  profileId: string | null,
  active: boolean,
): ObservedProfileEligibilityGate {
  const providerId = guiHarnessIdToProviderId(harnessId);
  const providersQuery = useProvidersListForClient(
    client,
    useListActivity(active),
  );
  const provider = providersQuery.data?.providers.find(
    (candidate) => candidate.providerId === providerId,
  );
  // A record-backed profile is enabled by its record, as in Settings; the
  // host's local switch refuses it.
  const mutation = useAccountProfileSetEnabledForClient(client, providerId, {
    profiles: provider?.profiles ?? NO_PROFILES,
    environmentId: providersQuery.data?.profileRecordsEnvironmentId,
  });
  const profileEnablementPending = useProviderProfileEnablementPending(
    client,
    providerId,
  );
  const profile =
    provider === undefined
      ? undefined
      : (resolvedProfileRow(
          provider.profiles,
          removedProfilesForProvider(providersQuery.data, providerId),
          profileId,
        ) ?? undefined);
  const enablePending = profileEnablementPending(
    profile === undefined ? profileId : profileCommitId(profile),
  );

  return {
    providersList: providersQuery.data,
    disabled: profile?.enabled === false || enablePending,
    profileLabel: profile?.label ?? null,
    enablePending,
    enableProfile: () => {
      if (providerId === null || profile === undefined || enablePending) return;
      mutation.mutate({
        providerId,
        profileId: profile.profileId,
        enabled: true,
      });
    },
  };
}

import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useListActivity } from "@/components/home/composer/surface-activity-hooks";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import { useHostQuery } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import { resolveSeededProfileId } from "@/lib/composer/resolve-seeded-profile-id";
import { removedProfilesForProvider } from "@/components/providers/provider-profile-model";

const SEEDED_PROFILE_REFRESH_MS = 15 * 60 * 1000;

/**
 * Validates a fork dialog's seeded `profileId` against the LIVE
 * `providers.list` of the SAME host the fork's create call will actually hit
 * - not the app-wide active host. A fork dialog has no send-time reauth gate
 * of its own (unlike the main chat composer), so a source's profileId that
 * was tombstoned since it last ran must be caught HERE, at seed time.
 *
 * The fork dialog passes the tab client explicitly because the tab can
 * target a different host with different profiles from the active host.
 */
export function useResolvedSeededProfileId(
  harnessId: GuiHarnessId,
  profileId: string | null,
  active: boolean,
  client: HostClient<HostRpcRegistry> | null,
): string | null {
  const providerId = providerCliIdForHarness(harnessId);
  const providersQuery = useHostQuery<HostRpcRegistry, "providers.list">({
    cacheKeyIdentity: undefined,
    client,
    method: "providers.list",
    params: { native: null },
    options: {
      ...useListActivity(active),
      staleTime: SEEDED_PROFILE_REFRESH_MS,
    },
  });
  // `providers.list` always returns every configured provider in one atomic
  // response - once this has landed, a missing/empty entry for `providerId`
  // is a real "no support" verdict, not a partial load. `providerId === null`
  // (a harness with no provider-CLI concept, e.g. `traycer`) never settles -
  // there is nothing to judge a profile against either way.
  const settled = providerId !== null && providersQuery.data !== undefined;
  const profiles =
    providerId === null
      ? undefined
      : providersQuery.data?.providers.find(
          (provider) => provider.providerId === providerId,
        )?.profiles;
  return resolveSeededProfileId(
    profileId,
    profiles,
    removedProfilesForProvider(providersQuery.data, providerId),
    settled,
  );
}

import { hashKey, type QueryClient } from "@tanstack/react-query";
import type {
  ProvidersListResponse,
  ProviderProfile,
  ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { spendScopeKeysEqual } from "@traycer/protocol/host/provider-profile-inheritance";
import { hostQueryKeys, providersListQueryKey } from "@/lib/query-keys";
import {
  profileComparisonObservations,
  profileRecordObservations,
  profileObservations,
} from "@/lib/rate-limits/profile-observation-store";
import {
  profileUsageRefreshPending,
  retireProfileUsage,
} from "@/lib/rate-limits/retire-profile-usage";
import { shareAccountUsage } from "@/lib/rate-limits/share-account-usage";

function revisionChanged(
  before: number | "unknown",
  after: number | "unknown",
): boolean {
  return (
    typeof before === "number" && typeof after === "number" && before !== after
  );
}

function identityRelation(
  before: ProviderProfile,
  after: ProviderProfile,
): "same" | "different" | "unknown" {
  const oldIdentity = before.credentialIdentity;
  const newIdentity = after.credentialIdentity;
  if (
    oldIdentity?.kind !== "spend-scoped" ||
    newIdentity?.kind !== "spend-scoped"
  )
    return "unknown";
  return spendScopeKeysEqual(
    oldIdentity.spendScopeKey,
    newIdentity.spendScopeKey,
  )
    ? "same"
    : "different";
}

function credentialChanged(
  before: ProviderProfile,
  after: ProviderProfile,
): boolean {
  const identity = identityRelation(before, after);
  if (identity === "different") return true;
  if (
    before.presence?.kind === "admitted" &&
    after.presence !== undefined &&
    after.presence.kind !== "admitted"
  )
    return true;
  const oldHome = before.credentialHome;
  const newHome = after.credentialHome;
  if (oldHome === undefined || newHome === undefined) return false;
  if (
    oldHome.homeAddress !== newHome.homeAddress ||
    revisionChanged(oldHome.bindingVersion, newHome.bindingVersion)
  )
    return true;
  if (homeWasRetired(before, after)) return true;
  return (
    before.kind === "managed" &&
    after.kind === "managed" &&
    identity !== "same" &&
    revisionChanged(oldHome.materialRevision, newHome.materialRevision)
  );
}

function localSignInUsageOwner(
  profiles: readonly ProviderProfile[],
): ProviderProfile | undefined {
  // Older lists can also include the ambient row. The marked managed card
  // can still draw from its usage cache.
  return (
    profiles.find(
      (profile) =>
        profile.kind === "managed" && profile.terminalOnThisComputer === true,
    ) ?? profiles.find((profile) => profile.kind === "ambient")
  );
}

function foldedLocalSignInChanged(
  previous: readonly ProviderProfile[],
  current: readonly ProviderProfile[],
  retained: readonly ProviderProfile[],
): boolean {
  const before = localSignInUsageOwner(previous);
  const after = localSignInUsageOwner(current);
  if (
    before === undefined ||
    (before.kind !== "managed" && after?.kind !== "managed")
  )
    return false;
  if (after === undefined) return true;
  const knownBefore =
    retained.find((profile) => profile.profileId === before.profileId) ??
    before;
  return before.profileId === after.profileId
    ? credentialChanged(knownBefore, after)
    : identityRelation(knownBefore, after) !== "same";
}

function homeWasRetired(
  before: ProviderProfile,
  after: ProviderProfile,
): boolean {
  const oldPresence = before.credentialHome?.environmentPresence?.state;
  const newPresence = after.credentialHome?.environmentPresence?.state;
  return (
    (newPresence === "revoking" || newPresence === "absent") &&
    oldPresence !== newPresence
  );
}

function listHostId(queryKey: readonly unknown[]): string | null {
  const hostId = queryKey[1];
  if (
    queryKey[0] !== "host" ||
    typeof hostId !== "string" ||
    queryKey[2] !== "providers.list" ||
    queryKey.length !== 4
  )
    return null;
  return hashKey(queryKey) === hashKey(providersListQueryKey(hostId))
    ? hostId
    : null;
}

/**
 * Keeps stored usage readings true to the accounts the computers list: drops
 * the reading of a sign-in that changed, then shares what is left between the
 * computers signed in to the same account. Observes every host's list, not only
 * the selected one's.
 */
export function observeProfileUsage(queryClient: QueryClient): () => void {
  const latest = profileObservations(queryClient);
  const previous = profileComparisonObservations(queryClient);
  const recordRows = profileRecordObservations(queryClient);
  function observe(hostId: string, next: ProvidersListResponse): void {
    const old = previous.get(hostId);
    if (old === undefined) {
      previous.set(hostId, next);
    } else {
      retireChangedProfiles(
        queryClient,
        hostId,
        { listed: latest.get(hostId), retained: old },
        next,
      );
      const current = retainKnownObservations(old, next);
      previous.set(
        hostId,
        retainOmittedRows(queryClient, hostId, old, current),
      );
    }
    const priorRecords = recordRows.get(hostId);
    recordRows.set(
      hostId,
      priorRecords !== undefined &&
        next.profileRecordsEnvironmentId !== undefined &&
        priorRecords.profileRecordsEnvironmentId ===
          next.profileRecordsEnvironmentId
        ? retainOmittedRows(queryClient, hostId, priorRecords, next)
        : next,
    );
    latest.set(hostId, next);
    shareAccountUsage(queryClient, hostId, next);
  }
  for (const query of queryClient.getQueryCache().getAll()) {
    const hostId = listHostId(query.queryKey);
    if (hostId === null) continue;
    const list = queryClient.getQueryData<ProvidersListResponse>(
      providersListQueryKey(hostId),
    );
    if (list !== undefined) observe(hostId, list);
  }
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    const queryKey: unknown = event.query.queryKey;
    if (!Array.isArray(queryKey)) return;
    const hostId = listHostId(queryKey);
    if (hostId === null) return;
    const next = queryClient.getQueryData<ProvidersListResponse>(
      providersListQueryKey(hostId),
    );
    if (next !== undefined) observe(hostId, next);
  });
}

function retireChangedProfiles(
  queryClient: QueryClient,
  hostId: string,
  previous: {
    readonly listed: ProvidersListResponse | undefined;
    readonly retained: ProvidersListResponse;
  },
  next: ProvidersListResponse,
): void {
  const priorProviders = new Map(
    previous.listed?.providers.map((provider) => [
      provider.providerId,
      provider,
    ]),
  );
  const currentProviders = new Map(
    next.providers.map((provider) => [provider.providerId, provider]),
  );
  const removedIds = new Set<string>();
  for (const removed of next.removedProfiles ?? []) {
    for (const id of [removed.profileId, ...removed.aliases]) {
      removedIds.add(JSON.stringify([removed.providerId, id]));
    }
  }
  for (const provider of previous.retained.providers) {
    const current = currentProviders.get(provider.providerId);
    const prior = priorProviders.get(provider.providerId);
    // Retained credential evidence can include a row that no longer owns the
    // local sign-in. Use the actual lists, including a provider's absence.
    if (
      prior !== undefined &&
      foldedLocalSignInChanged(
        prior.profiles,
        current?.profiles ?? [],
        provider.profiles,
      )
    )
      retireProfileUsage(queryClient, hostId, provider.providerId, "ambient");
    const profiles = new Map(
      current?.profiles.map((profile) => [profile.profileId, profile]) ?? [],
    );
    for (const profile of provider.profiles) {
      const updated = profiles.get(profile.profileId);
      if (
        removedIds.has(
          JSON.stringify([provider.providerId, profile.profileId]),
        ) ||
        (updated !== undefined && credentialChanged(profile, updated))
      ) {
        retireProfileUsage(
          queryClient,
          hostId,
          provider.providerId,
          profile.profileId,
        );
      }
    }
  }
}

function retainKnownObservations(
  old: ProvidersListResponse,
  next: ProvidersListResponse,
): ProvidersListResponse {
  const providers = new Map(
    old.providers.map((provider) => [provider.providerId, provider]),
  );
  return {
    ...next,
    providers: next.providers.map((provider) => {
      const prior = providers.get(provider.providerId);
      const profiles = new Map(
        prior?.profiles.map((profile) => [profile.profileId, profile]) ?? [],
      );
      return {
        ...provider,
        profiles: provider.profiles.map((profile) => {
          const before = profiles.get(profile.profileId);
          if (before === undefined || credentialChanged(before, profile))
            return profile;
          const home = profile.credentialHome;
          const oldHome = before.credentialHome;
          return {
            ...profile,
            credentialIdentity: retainKnownIdentity(
              before.credentialIdentity,
              profile.credentialIdentity,
            ),
            credentialHome: retainKnownHome(oldHome, home),
            presence: profile.presence ?? before.presence,
          };
        }),
      };
    }),
  };
}

function retainKnownHome(
  oldHome: ProviderProfile["credentialHome"],
  home: ProviderProfile["credentialHome"],
): ProviderProfile["credentialHome"] {
  if (home === undefined) return oldHome;
  if (oldHome === undefined) return home;
  return {
    ...home,
    bindingVersion:
      home.bindingVersion === "unknown"
        ? oldHome.bindingVersion
        : home.bindingVersion,
    materialRevision:
      home.materialRevision === "unknown"
        ? oldHome.materialRevision
        : home.materialRevision,
  };
}

function retainKnownIdentity(
  before: ProviderProfile["credentialIdentity"],
  current: ProviderProfile["credentialIdentity"],
): ProviderProfile["credentialIdentity"] {
  if (
    before?.kind === "spend-scoped" &&
    (current === undefined || current.kind === "unidentified")
  )
    return before;
  return current;
}

/** Missing rows can reappear; a tombstone is the only removal evidence. */
function retainOmittedRows(
  queryClient: QueryClient,
  hostId: string,
  old: ProvidersListResponse,
  current: ProvidersListResponse,
): ProvidersListResponse {
  const tombstones = new Set<string>();
  for (const removed of current.removedProfiles ?? []) {
    for (const id of [removed.profileId, ...removed.aliases])
      tombstones.add(JSON.stringify([removed.providerId, id]));
  }
  const providers = new Map(
    current.providers.map((provider) => [provider.providerId, provider]),
  );
  for (const oldProvider of old.providers) {
    const currentProvider = providers.get(oldProvider.providerId);
    const profiles = currentProvider?.profiles ?? [];
    const seen = new Set(profiles.map((profile) => profile.profileId));
    const missing = oldProvider.profiles.filter(
      (profile) =>
        !seen.has(profile.profileId) &&
        !tombstones.has(
          JSON.stringify([oldProvider.providerId, profile.profileId]),
        ) &&
        hasUsage(queryClient, hostId, oldProvider.providerId, profile),
    );
    if (missing.length === 0) continue;
    providers.set(oldProvider.providerId, {
      ...(currentProvider ?? oldProvider),
      profiles: [...profiles, ...missing],
    });
  }
  return { ...current, providers: [...providers.values()] };
}

function hasUsage(
  queryClient: QueryClient,
  hostId: string,
  providerId: ProviderId,
  profile: ProviderProfile,
): boolean {
  if (
    profileUsageRefreshPending(
      queryClient,
      hostId,
      providerId,
      profile.profileId,
    )
  )
    return true;
  const key = [
    ...hostQueryKeys.methodScope(hostId, "host.getRateLimitUsage"),
    {
      providerId,
      profileId: profile.kind === "ambient" ? null : profile.profileId,
    },
  ];
  return queryClient
    .getQueryCache()
    .findAll({ queryKey: key })
    .some(
      (query) =>
        query.state.data !== undefined || query.state.fetchStatus !== "idle",
    );
}

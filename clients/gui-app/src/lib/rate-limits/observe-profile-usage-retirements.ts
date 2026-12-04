import { hashKey, type QueryClient } from "@tanstack/react-query";
import type {
  ProvidersListResponse,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { spendScopeKeysEqual } from "@traycer/protocol/host/provider-profile-inheritance";
import { providersListQueryKey } from "@/lib/query-keys";
import { retireProfileUsage } from "@/lib/rate-limits/retire-profile-usage";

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

/** Observe list updates for every host, including hosts other than the selected one. */
export function observeProfileUsageRetirements(
  queryClient: QueryClient,
): () => void {
  const previous = new Map<string, ProvidersListResponse>();
  for (const query of queryClient.getQueryCache().getAll()) {
    const hostId = listHostId(query.queryKey);
    if (hostId === null) continue;
    const list = queryClient.getQueryData<ProvidersListResponse>(
      providersListQueryKey(hostId),
    );
    if (list !== undefined) previous.set(hostId, list);
  }
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" && event.type !== "removed") return;
    const queryKey: unknown = event.query.queryKey;
    if (!Array.isArray(queryKey)) return;
    const hostId = listHostId(queryKey);
    if (hostId === null) return;
    if (event.type === "removed") {
      previous.delete(hostId);
      return;
    }
    if (event.action.type !== "success") return;
    const next = queryClient.getQueryData<ProvidersListResponse>(
      providersListQueryKey(hostId),
    );
    const old = previous.get(hostId);
    if (next === undefined) previous.delete(hostId);
    else previous.set(hostId, next);
    if (old === undefined || next === undefined) return;
    retireChangedProfiles(queryClient, hostId, old, next);
  });
}

function retireChangedProfiles(
  queryClient: QueryClient,
  hostId: string,
  old: ProvidersListResponse,
  next: ProvidersListResponse,
): void {
  const currentProviders = new Map(
    next.providers.map((provider) => [provider.providerId, provider]),
  );
  const removedIds = new Set<string>();
  for (const removed of next.removedProfiles ?? []) {
    for (const id of [removed.profileId, ...removed.aliases]) {
      removedIds.add(JSON.stringify([removed.providerId, id]));
    }
  }
  for (const provider of old.providers) {
    const current = currentProviders.get(provider.providerId);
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

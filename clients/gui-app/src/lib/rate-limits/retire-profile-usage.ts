import { hashKey, type QueryClient } from "@tanstack/react-query";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import type { ProviderId } from "@traycer/protocol/host/provider-ids";
import {
  profileObservations,
  profileComparisonObservations,
  profileRecordObservations,
} from "@/lib/rate-limits/profile-observation-store";
import { hostQueryKeys, providersListQueryKey } from "@/lib/query-keys";

const generations = new WeakMap<QueryClient, Map<string, number>>();

function generationKey(
  hostId: string,
  providerId: ProviderId,
  profileId: string,
): string {
  return JSON.stringify([
    hostId,
    providerId,
    profileId === "ambient" ? null : profileId,
  ]);
}

export function profileUsageGeneration(
  queryClient: QueryClient,
  hostId: string,
  providerId: ProviderId,
  profileId: string,
): number {
  return (
    generations
      .get(queryClient)
      ?.get(generationKey(hostId, providerId, profileId)) ?? 0
  );
}

const pendingRefreshes = new WeakMap<QueryClient, Map<string, number>>();

export function beginProfileUsageRefresh(
  queryClient: QueryClient,
  hostId: string,
  providerId: ProviderId,
  profileId: string,
): () => void {
  let entries = pendingRefreshes.get(queryClient);
  if (entries === undefined) {
    entries = new Map();
    pendingRefreshes.set(queryClient, entries);
  }
  const key = generationKey(hostId, providerId, profileId);
  entries.set(key, (entries.get(key) ?? 0) + 1);
  const counts = entries;
  return () => {
    const count = counts.get(key) ?? 0;
    if (count <= 1) counts.delete(key);
    else counts.set(key, count - 1);
  };
}

export function profileUsageRefreshPending(
  queryClient: QueryClient,
  hostId: string,
  providerId: ProviderId,
  profileId: string,
): boolean {
  return (
    (pendingRefreshes
      .get(queryClient)
      ?.get(generationKey(hostId, providerId, profileId)) ?? 0) > 0
  );
}

function antigravityModelPins(
  queryClient: QueryClient,
  hostId: string,
  profileId: string,
): Set<string> {
  // A saved selection may still use a previous name. During a list
  // replacement the last observation still has the outgoing aliases.
  const pins = new Set([profileId]);
  for (const list of [
    profileComparisonObservations(queryClient).get(hostId),
    profileObservations(queryClient).get(hostId),
    queryClient.getQueryData<ProvidersListResponse>(
      providersListQueryKey(hostId),
    ),
  ]) {
    const provider = list?.providers.find(
      (row) => row.providerId === "antigravity",
    );
    const removed = list?.removedProfiles?.filter(
      (row) => row.providerId === "antigravity",
    );
    for (const row of [...(provider?.profiles ?? []), ...(removed ?? [])]) {
      if (row.profileId !== profileId && !row.aliases?.includes(profileId))
        continue;
      pins.add(row.profileId);
      for (const alias of row.aliases ?? []) pins.add(alias);
    }
  }
  return pins;
}

/** Fence both query reads and profile-status mutations started before retirement. */
export function retireProfileUsage(
  queryClient: QueryClient,
  hostId: string,
  providerId: ProviderId,
  profileId: string,
): void {
  let entries = generations.get(queryClient);
  if (entries === undefined) {
    entries = new Map();
    generations.set(queryClient, entries);
  }
  const key = generationKey(hostId, providerId, profileId);
  entries.set(key, (entries.get(key) ?? 0) + 1);
  // The same selection can now name a different sign-in. A normal
  // invalidation leaves the previous models visible during the read.
  if (providerId === "antigravity") {
    const pins = antigravityModelPins(queryClient, hostId, profileId);
    void queryClient.resetQueries({
      queryKey: [
        ...hostQueryKeys.methodScope(hostId, "agent.gui.listModels"),
        { harnessId: "antigravity" },
      ],
      predicate: (query) => {
        const params = query.queryKey[3];
        const selected =
          params && typeof params === "object" && "profileId" in params
            ? params.profileId
            : null;
        return pins.has(typeof selected === "string" ? selected : "ambient");
      },
    });
  }
  const filters = {
    queryKey: [
      ...hostQueryKeys.methodScope(hostId, "host.getRateLimitUsage"),
      { providerId, profileId: profileId === "ambient" ? null : profileId },
    ],
  };
  void queryClient.cancelQueries(filters);
  for (const query of queryClient.getQueryCache().findAll(filters))
    query.reset();
}

/** An environment record can name a different row ID on this host. */
export function retireProfileUsageForRecord(
  queryClient: QueryClient,
  hostId: string,
  providerId: ProviderId,
  recordId: string,
): void {
  const list = queryClient.getQueryData<ProvidersListResponse>(
    providersListQueryKey(hostId),
  );
  const retained = profileRecordObservations(queryClient).get(hostId);
  const latest = list ?? profileObservations(queryClient).get(hostId);
  const matches = matchingRecordIds(providerId, recordId, [
    latest,
    latest?.profileRecordsEnvironmentId !== undefined &&
    retained?.profileRecordsEnvironmentId === latest.profileRecordsEnvironmentId
      ? retained
      : undefined,
  ]);
  matches.add(recordId);
  for (const profileId of matches)
    retireProfileUsage(queryClient, hostId, providerId, profileId);
}

function matchingRecordIds(
  providerId: ProviderId,
  recordId: string,
  lists: ReadonlyArray<ProvidersListResponse | undefined>,
): Set<string> {
  const matches = new Set<string>();
  for (const list of lists) {
    const provider = list?.providers.find(
      (item) => item.providerId === providerId,
    );
    for (const profile of provider?.profiles ?? []) {
      if (
        profile.profileId === recordId ||
        profile.environmentProfileId === recordId ||
        profile.aliases?.includes(recordId)
      )
        matches.add(profile.profileId);
    }
  }
  return matches;
}

/** A team record can have a different local row on each host. */
export function retireTeamProfileUsage(
  queryClient: QueryClient,
  environmentId: string,
  providerId: ProviderId,
  recordId: string,
): void {
  const entries = queryClient.getQueriesData<ProvidersListResponse>({
    queryKey: hostQueryKeys.base(),
  });
  const lists = new Map(profileObservations(queryClient));
  for (const [key, list] of entries) {
    const hostId = key[1];
    if (
      typeof hostId !== "string" ||
      key[2] !== "providers.list" ||
      key.length !== 4 ||
      hashKey(key) !== hashKey(providersListQueryKey(hostId))
    )
      continue;
    if (list !== undefined) lists.set(hostId, list);
  }
  for (const [hostId, list] of lists) {
    if (list.profileRecordsEnvironmentId !== environmentId) continue;
    const retained = profileRecordObservations(queryClient).get(hostId);
    const matches = matchingRecordIds(providerId, recordId, [
      list,
      retained?.profileRecordsEnvironmentId === environmentId
        ? retained
        : undefined,
    ]);
    for (const profileId of matches)
      retireProfileUsage(queryClient, hostId, providerId, profileId);
  }
}

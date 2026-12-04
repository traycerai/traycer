import type { QueryClient } from "@tanstack/react-query";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";

const observations = new WeakMap<
  QueryClient,
  Map<string, ProvidersListResponse>
>();

export function profileObservations(
  queryClient: QueryClient,
): Map<string, ProvidersListResponse> {
  let entries = observations.get(queryClient);
  if (entries === undefined) {
    entries = new Map();
    observations.set(queryClient, entries);
  }
  return entries;
}

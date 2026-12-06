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

const comparisons = new WeakMap<
  QueryClient,
  Map<string, ProvidersListResponse>
>();

export function profileComparisonObservations(
  queryClient: QueryClient,
): Map<string, ProvidersListResponse> {
  let entries = comparisons.get(queryClient);
  if (entries === undefined) {
    entries = new Map();
    comparisons.set(queryClient, entries);
  }
  return entries;
}

const recordMappings = new WeakMap<
  QueryClient,
  Map<string, ProvidersListResponse>
>();

/** Rows retained within one uninterrupted environment witness. */
export function profileRecordObservations(
  queryClient: QueryClient,
): Map<string, ProvidersListResponse> {
  let entries = recordMappings.get(queryClient);
  if (entries === undefined) {
    entries = new Map();
    recordMappings.set(queryClient, entries);
  }
  return entries;
}

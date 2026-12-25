import type { Query, QueryClient } from "@tanstack/react-query";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

const generations = new WeakMap<Query, number>();
const trackedClients = new WeakSet<QueryClient>();

export function markModelCatalogInvalidationsTracked(
  client: QueryClient,
): void {
  trackedClients.add(client);
}

export function tracksModelCatalogInvalidations(client: QueryClient): boolean {
  return trackedClients.has(client);
}

export function isModelCatalogQuery(query: Query): boolean {
  return hostQueryKeys.matchesMethodOnAnyHost(
    query.queryKey,
    "agent.gui.listModels",
  );
}

export function modelCatalogGeneration(query: Query): number {
  return generations.get(query) ?? 0;
}

export function noteModelCatalogInvalidation(query: Query): void {
  generations.set(query, modelCatalogGeneration(query) + 1);
}

/**
 * Reads of what each host does differently from its environment, partitioned
 * by the signed-in viewer. Every key starts with the environment, so a write
 * rereads that environment's override reads and no other's.
 */
export const hostOverrideQueryKeys = {
  environment: (environmentId: string) =>
    ["host-overrides", environmentId] as const,
  /** Every viewer's summary of one environment. */
  summaries: (environmentId: string) =>
    ["host-overrides", environmentId, "summary"] as const,
  summary: (environmentId: string, viewerId: string) =>
    ["host-overrides", environmentId, "summary", viewerId] as const,
  kind: (environmentId: string, kind: string, viewerId: string) =>
    ["host-overrides", environmentId, "kind", kind, viewerId] as const,
  host: (environmentId: string, hostId: string, viewerId: string) =>
    ["host-overrides", environmentId, "host", hostId, viewerId] as const,
  connectorNames: (environmentId: string, viewerId: string) =>
    ["host-overrides", environmentId, "connector-names", viewerId] as const,
  inventory: (environmentId: string, viewerId: string) =>
    ["host-overrides", environmentId, "inventory", viewerId] as const,
  modelProviderKeys: (environmentId: string, viewerId: string) =>
    ["host-overrides", environmentId, "model-provider-keys", viewerId] as const,
};

/** The connector names of one environment, under any viewer. */
export function matchesConnectorNamesRead(
  queryKey: readonly unknown[],
  environmentId: string,
): boolean {
  const [scope, env, segment] = hostOverrideQueryKeys.connectorNames(
    environmentId,
    "",
  );
  return (
    queryKey[0] === scope && queryKey[1] === env && queryKey[2] === segment
  );
}

export const hostOverrideMutationKeys = {
  put: () => ["host-overrides.put"] as const,
  delete: () => ["host-overrides.delete"] as const,
  modelProviderKey: () => ["model-provider-keys.change"] as const,
};

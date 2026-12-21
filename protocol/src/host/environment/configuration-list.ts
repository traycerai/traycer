import type {
  EnvironmentDescriptor,
  EnvironmentDescriptorV11,
} from "@traycer/protocol/host/environment/contracts";

export interface ConfigurationListFacts {
  hosts(
    environmentId: string,
  ): Promise<number | readonly { readonly purgePending: boolean }[]>;
  team(environment: EnvironmentDescriptor): Promise<{
    readonly providerHandle: string;
    readonly effectiveRole: "admin" | "editor" | "viewer";
  }>;
  rowFailed(
    environmentId: string,
    facts: "hosts" | "team",
    error: unknown,
  ): void;
}

/**
 * One row's refused facts never fail the list: unread hosts count none, and an
 * unread team role lists as a viewer with no provider handle.
 */
export function enrichConfigurationList(
  environments: readonly EnvironmentDescriptor[],
  facts: ConfigurationListFacts,
): Promise<EnvironmentDescriptorV11[]> {
  return Promise.all(
    environments.map(async (environment) => {
      let hostCount = 0;
      try {
        const hosts = await facts.hosts(environment.environmentId);
        hostCount =
          typeof hosts === "number"
            ? hosts
            : hosts.filter((host) => !host.purgePending).length;
      } catch (error) {
        facts.rowFailed(environment.environmentId, "hosts", error);
      }
      if (environment.ownerKind === "user") {
        return {
          ...environment,
          kind: "personal" as const,
          effectiveRole: "owner" as const,
          hostCount,
          providerHandle: null,
        };
      }
      let team: {
        readonly providerHandle: string | null;
        readonly effectiveRole: "admin" | "editor" | "viewer";
      };
      try {
        team = await facts.team(environment);
      } catch (error) {
        facts.rowFailed(environment.environmentId, "team", error);
        team = { providerHandle: null, effectiveRole: "viewer" };
      }
      return { ...environment, ...team, kind: "team" as const, hostCount };
    }),
  );
}

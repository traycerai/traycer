import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  guiHarnessIdSchema,
  type GuiHarnessId,
  type HarnessId,
} from "@traycer/protocol/host/agent/shared";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { useViewingHostDropsWhenUnreachable } from "@/hooks/environment/team/use-viewing-host-drops-when-unreachable";

/** The computer whose accounts and models the page shows; `client` null when none is online. */
export interface RoutingComputer {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly hostLabel: string | null;
  /** It can run Test a model's walk: `previewTierGroups` 1.1 or later. */
  readonly canSimulate: boolean;
}

function useCanSimulate(hostId: string | null): boolean {
  const line = useHostMethodSchemaVersion(
    hostId,
    "providers.fallbackPolicy.previewTierGroups",
  );
  return (
    line !== null && (line.major > 1 || (line.major === 1 && line.minor >= 1))
  );
}

/** For an environment: this computer when it runs it, else an online one, else none. */
export function useEnvironmentRoutingComputer(): RoutingComputer {
  const scope = useTeamViewingHost();
  const hostId =
    scope.client === null ? null : (scope.viewingHost?.hostId ?? null);
  useViewingHostDropsWhenUnreachable(hostId, scope.hosts.refetch);
  const canSimulate = useCanSimulate(hostId);
  return {
    client: hostId === null ? null : scope.client,
    hostId,
    hostLabel: hostId === null ? null : (scope.viewingHost?.hostLabel ?? null),
    canSimulate,
  };
}

/** For a computer's own policy: that computer. */
export function useScopedRoutingComputer(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
  hostLabel: string | null,
): RoutingComputer {
  const canSimulate = useCanSimulate(hostId);
  return { client, hostId, hostLabel, canSimulate };
}

export function asGuiHarnessId(harnessId: HarnessId): GuiHarnessId | null {
  const parsed = guiHarnessIdSchema.safeParse(harnessId);
  return parsed.success ? parsed.data : null;
}

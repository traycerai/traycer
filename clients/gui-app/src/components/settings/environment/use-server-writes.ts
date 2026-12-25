import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentConfigurationWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  useConfigurationMcpServerMutations,
  useFencedMcpServerRemove,
  useFencedMcpServerSetEnabled,
  type EnvironmentMcpServer,
  type GuardedConnectorFence,
} from "@/hooks/environment/team/use-mcp-servers";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { toastFromHostError } from "@/lib/host-error-toast";
import { useConfigurationSource } from "./configuration-source";
import {
  typedWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { useConfigurationName } from "./mcp-servers-model";
import { serverSwitchFailed, serverSwitchRefusal } from "./mcp-skills-copy";

export const DISCONNECT_FAILED = "Couldn't disconnect. Try again.";

interface ServerWrites {
  readonly server: EnvironmentMcpServer;
  readonly displayName: string;
  readonly fence: GuardedConnectorFence | null;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}

function switchIssue(
  result: EnvironmentConfigurationWriteResponse,
  configuration: string,
  server: string,
  enabled: boolean,
): ConfigurationWriteIssue {
  if (result.outcome === "forbidden") return { kind: "forbidden" };
  if (result.outcome === "refused")
    return {
      kind: "refused",
      line: serverSwitchRefusal(result.reason, configuration, server, enabled),
    };
  return null;
}

/** A server's switch: one write at a time, from the press to its answer. */
export function useServerSwitch(row: ServerWrites) {
  const source = useConfigurationSource();
  const name = useConfigurationName();
  const { setEnabled } = useConfigurationMcpServerMutations();
  const fencedSetEnabled = useFencedMcpServerSetEnabled();
  const slot = useWriteSlot<"switch">();
  const setServerEnabled = (next: boolean): void => {
    if (source.kind !== "pool") return;
    const release = slot.take("switch");
    if (release === null) return;
    const write = {
      environmentId: source.environmentId,
      serverId: row.server.serverId,
      enabled: next,
    };
    void (
      row.fence === null
        ? setEnabled.mutateAsync(write)
        : fencedSetEnabled.mutateAsync({ ...write, fence: row.fence })
    )
      // A switch answers a configuration write, not an item write: it has no
      // conflict to show.
      .then((result) =>
        row.onIssue(switchIssue(result, name, row.displayName, next)),
      )
      .catch((error: HostRpcError) =>
        toastFromHostError(error, serverSwitchFailed(row.displayName, next)),
      )
      .finally(release);
  };
  return { switching: slot.holder !== null, setServerEnabled };
}

/** A server's removal: one write at a time, from the press to its answer. */
export function useServerRemoval(row: ServerWrites) {
  const source = useConfigurationSource();
  const { remove } = useConfigurationMcpServerMutations();
  const fencedRemove = useFencedMcpServerRemove();
  const slot = useWriteSlot<"remove">();
  /** `disconnects` where the press was the connector's Disconnect. */
  const removeServer = (disconnects: boolean, onSettled: () => void): void => {
    if (source.kind !== "pool") return;
    const release = slot.take("remove");
    if (release === null) return;
    const { fence } = row;
    const failedLine = disconnects
      ? DISCONNECT_FAILED
      : "Couldn't remove this server.";
    const write = {
      environmentId: source.environmentId,
      serverId: row.server.serverId,
    };
    void (
      fence === null
        ? remove.mutateAsync(write)
        : fencedRemove.mutateAsync({ ...write, fence })
    )
      .then((result) => row.onIssue(typedWriteIssue(result, failedLine)))
      .catch(() => {
        // An unfenced removal that failed says so in a toast of its own.
        if (fence !== null) row.onIssue({ kind: "refused", line: failedLine });
      })
      .finally(() => {
        release();
        onSettled();
      });
  };
  return { removing: slot.holder !== null, removeServer };
}

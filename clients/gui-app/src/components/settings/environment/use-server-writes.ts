import { useState } from "react";
import {
  useQueryClient,
  type QueryClient,
  type QueryFilters,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentConfigurationWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { wasRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { refreshReadsAfterItemWrite } from "@/hooks/environment/revision-rereads";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import {
  MCP_SERVER_READS,
  configurationMcpServersKey,
  refreshGuardedServices,
  spentRenderedSnapshot,
  useConfigurationMcpServerMutations,
  useFencedMcpServerRemove,
  useFencedMcpServerSetEnabled,
  useServicesViewerId,
  type EnvironmentMcpServer,
  type GuardedConnectorFence,
} from "@/hooks/environment/team/use-mcp-servers";
import { createStore, useStore } from "zustand";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { toastFromHostError } from "@/lib/host-error-toast";
import { answersShown } from "@/lib/query/answers-shown";
import {
  useConfigurationSource,
  useConfigurationEnvironmentId,
} from "./configuration-source";
import {
  typedWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { dismissToolUndo } from "./connector-tool-undo";
import { useConfigurationName } from "./mcp-servers-model";
import { serverSwitchFailed, serverSwitchRefusal } from "./mcp-skills-copy";

export const DISCONNECT_FAILED = "Couldn't disconnect. Try again.";

interface ServerWrites {
  readonly server: EnvironmentMcpServer;
  readonly displayName: string;
  readonly fence: GuardedConnectorFence | null;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}

interface ServerWrite {
  readonly queries: QueryClient;
  readonly environmentId: string;
  readonly serverId: string;
}

// The menu belongs to a row. Its write can outlive the row and its mutation
// can finish before the list has stopped offering the old item.
const serverWrites = createStore<readonly ServerWrite[]>(() => []);

export function useServerWritePending(
  environmentId: string | null,
  serverId: string,
): boolean {
  const queries = useQueryClient();
  return useStore(serverWrites, (writes) =>
    writes.some(
      (write) =>
        write.queries === queries &&
        write.environmentId === environmentId &&
        write.serverId === serverId,
    ),
  );
}

export function useServerWriteSlot(kind: "switch" | "remove" | "disconnect") {
  const queries = useQueryClient();
  const environmentId = useConfigurationEnvironmentId();
  const viewerId = useCloudChatViewerId();
  const slot = useWriteSlot<typeof kind>();
  const take = (serverId: string | null): (() => void) | null => {
    const release = slot.take(kind);
    if (!release || environmentId === null || serverId === null) return release;
    dismissToolUndo(serverId);
    const write = { queries, environmentId, serverId };
    serverWrites.setState((writes) => [...writes, write], true);
    const done = (): void => {
      // A closed page has no active reread to join. Do not let reopening
      // offer the old item while a fresh list is still on its way.
      queries.removeQueries({
        queryKey: configurationMcpServersKey(environmentId, viewerId),
        exact: true,
        type: "inactive",
      });
      serverWrites.setState(
        (writes) => writes.filter((other) => other !== write),
        true,
      );
    };
    return () => {
      release();
      // The switch already waits for both reads in settleSwitchReads.
      if (kind === "switch") done();
      else
        void joinActiveConnectorReads(
          queries,
          environmentId,
          viewerId,
          false,
        ).finally(done);
    };
  };
  return { holder: slot.holder, take };
}

interface PressedSwitch {
  readonly environmentId: string;
  readonly viewerId: string;
  readonly enabled: boolean;
}

type SwitchWriteOutcome =
  | {
      readonly ok: true;
      readonly result: EnvironmentConfigurationWriteResponse;
    }
  | { readonly ok: false; readonly error: HostRpcError };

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

/**
 * Joins every active list reread until none is fetching, including replacement
 * reads started right after a cancel (`useRereadOnRevision`), then waits one
 * notification turn so React has drawn the new list before the switch unlocks.
 */
export async function joinActiveConnectorReads(
  queries: QueryClient,
  environmentId: string,
  viewerId: string,
  fenced: boolean,
): Promise<void> {
  const reading: QueryFilters[] = [
    {
      queryKey: configurationMcpServersKey(environmentId, viewerId),
      exact: true,
      type: "active",
      fetchStatus: "fetching",
    },
  ];
  if (fenced) {
    reading.push({
      queryKey: connectorServicesScopeKey(environmentId, viewerId),
      type: "active",
      fetchStatus: "fetching",
    });
  }
  do {
    await Promise.all(
      reading.map((list) =>
        queries.refetchQueries(list, { cancelRefetch: false }),
      ),
    );
    await answersShown();
  } while (reading.some((list) => queries.isFetching(list) > 0));
  await answersShown();
}

/** Rereads what a switch moved, and waits for the reads its row is drawn from. */
async function settleSwitchReads(input: {
  readonly queries: QueryClient;
  readonly environmentId: string;
  readonly viewerId: string;
  readonly fence: GuardedConnectorFence | null;
  readonly stored: boolean;
  readonly spent: boolean;
}): Promise<void> {
  const { queries, environmentId, viewerId, fence, stored, spent } = input;
  void refreshReadsAfterItemWrite(
    queries,
    environmentId,
    stored,
    MCP_SERVER_READS,
  );
  await refreshGuardedServices({
    queries,
    environmentId,
    viewerId,
    fence,
    spent,
  });
  await joinActiveConnectorReads(
    queries,
    environmentId,
    viewerId,
    fence !== null,
  );
}

/**
 * A server's switch: shows the pressed state at once and holds the row until
 * the write and the list rereads after it are drawn.
 */
export function useServerSwitch(row: ServerWrites) {
  const source = useConfigurationSource();
  const environmentId = source.kind === "pool" ? source.environmentId : null;
  const viewerId = useCloudChatViewerId();
  const viewerIdRef = useServicesViewerId();
  const queries = useQueryClient();
  const name = useConfigurationName();
  const { setEnabled } = useConfigurationMcpServerMutations();
  const fencedSetEnabled = useFencedMcpServerSetEnabled();
  const slot = useServerWriteSlot("switch");
  const [pressed, setPressed] = useState<PressedSwitch | null>(null);
  const sameScope =
    pressed !== null &&
    pressed.environmentId === environmentId &&
    pressed.viewerId === viewerId;
  if (pressed !== null && !sameScope) setPressed(null);
  const shown = sameScope ? pressed.enabled : row.server.item !== null;
  const setServerEnabled = (next: boolean): void => {
    if (environmentId === null) return;
    const release = slot.take(row.server.serverId);
    if (release === null) return;
    const press: PressedSwitch = { environmentId, viewerId, enabled: next };
    setPressed(press);
    const clearPressed = (): void =>
      setPressed((current) => (current === press ? null : current));
    const { fence } = row;
    const write = {
      environmentId,
      serverId: row.server.serverId,
      enabled: next,
    };
    void (async () => {
      try {
        const outcome: SwitchWriteOutcome = await (
          fence === null
            ? setEnabled.mutateAsync(write)
            : fencedSetEnabled.mutateAsync({ ...write, fence })
        ).then(
          (result) => ({ ok: true as const, result }),
          (error: HostRpcError) => ({ ok: false as const, error }),
        );
        const stored = outcome.ok && outcome.result.outcome === "saved";
        if (!stored) clearPressed();
        if (outcome.ok) {
          // A switch answers a configuration write, not an item write: it has no
          // conflict to show.
          row.onIssue(switchIssue(outcome.result, name, row.displayName, next));
        } else {
          toastFromHostError(
            outcome.error,
            serverSwitchFailed(row.displayName, next),
          );
        }
        if (fence !== null || outcome.ok || !wasRequestNotSent(outcome.error)) {
          await settleSwitchReads({
            queries,
            environmentId,
            viewerId: viewerIdRef.current,
            fence,
            stored,
            spent: spentRenderedSnapshot(
              outcome.ok && !stored,
              outcome.ok ? null : outcome.error,
            ),
          });
        }
      } finally {
        clearPressed();
        release();
      }
    })();
  };
  return { switching: slot.holder !== null, shown, setServerEnabled };
}

/** A server's removal: one write at a time, from the press to its answer. */
export function useServerRemoval(row: ServerWrites) {
  const source = useConfigurationSource();
  const { remove } = useConfigurationMcpServerMutations();
  const fencedRemove = useFencedMcpServerRemove();
  const slot = useServerWriteSlot("remove");
  /** `disconnects` where the press was the connector's Disconnect. */
  const removeServer = (disconnects: boolean, onSettled: () => void): void => {
    if (source.kind !== "pool") return;
    const release = slot.take(row.server.serverId);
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

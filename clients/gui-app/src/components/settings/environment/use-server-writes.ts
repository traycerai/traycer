import type {
  EnvironmentConnectorSummary,
  GithubConnectorAccount,
  GithubConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import {
  useQueryClient,
  type QueryClient,
  type QueryFilters,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentConfigurationWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { wasRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import { useShallow } from "zustand/react/shallow";
import { useSignInLifetime } from "@/hooks/auth/use-verified-session";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { refreshReadsAfterItemWrite } from "@/hooks/environment/revision-rereads";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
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
import { toastFromHostError } from "@/lib/host-error-toast";
import { answersShown } from "@/lib/query/answers-shown";
import { useConfigurationEnvironmentId } from "./configuration-source";
import {
  typedWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { dismissToolUndo } from "./connector-tool-undo";
import { useConfigurationName } from "./mcp-servers-model";
import { serverSwitchFailed, serverSwitchRefusal } from "./mcp-skills-copy";

export const DISCONNECT_FAILED = "Couldn't disconnect. Try again.";

interface ServerWrites<
  Server extends EnvironmentMcpServer = EnvironmentMcpServer,
> {
  readonly server: Server;
  readonly displayName: string;
  readonly fence: GuardedConnectorFence | null;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}

type Action =
  | { readonly kind: "switch" | "reverted" }
  | { readonly kind: "remove"; readonly disconnects: boolean }
  | {
      readonly kind: "disconnect";
      readonly key: string;
      readonly service: EnvironmentConnectorSummary | null;
    }
  | {
      readonly kind: "github";
      readonly account: GithubConnectorAccount;
      readonly index: number;
    };

interface ServerWrite {
  readonly queries: QueryClient;
  readonly environmentId: string;
  readonly viewerId: string;
  readonly signIn: string | null;
  readonly onOriginSignIn: () => boolean;
  readonly serverId: string | null;
  readonly action: Action;
  readonly snapshot: {
    readonly server: ConfigurationConnectorServer;
    readonly index: number;
  } | null;
}

// A press belongs to the signed-in viewer, even if Settings closes and a new
// row mounts while the computer is applying the change.
const serverWrites = createStore<readonly ServerWrite[]>(() => []);

function useWriteScope(environmentId: string | null) {
  const queries = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const signIn = useSignInLifetime();
  const matches = (write: ServerWrite): boolean =>
    write.queries === queries &&
    write.environmentId === environmentId &&
    write.viewerId === viewerId &&
    write.signIn === signIn &&
    write.onOriginSignIn();
  return { queries, viewerId, signIn, matches };
}

function usePendingServerWrite(
  matches: (write: ServerWrite) => boolean,
  serverId: string,
) {
  return useStore(serverWrites, (writes) =>
    writes.find((write) => matches(write) && write.serverId === serverId),
  );
}

export function useAnyServerWritePending(
  servers: readonly ConfigurationConnectorServer[],
): boolean {
  const { matches } = useWriteScope(useConfigurationEnvironmentId());
  return useStore(serverWrites, (writes) =>
    writes.some(
      (write) =>
        matches(write) &&
        servers.some((server) => write.serverId === server.serverId),
    ),
  );
}

export function useServerWritePending(
  environmentId: string | null,
  serverId: string,
): boolean {
  const { matches } = useWriteScope(environmentId);
  return usePendingServerWrite(matches, serverId) !== undefined;
}

/** Subscribe the list only when a read overtakes a write. The row already
 * subscribes to its own progress, so a press need not redraw its siblings.
 */
export function useServersDuringWrite(
  query: UseQueryResult<readonly ConfigurationConnectorServer[], HostRpcError>,
) {
  const { matches } = useWriteScope(useConfigurationEnvironmentId());
  const pending = useStore(
    serverWrites,
    useShallow((writes) =>
      writes.filter((write) => {
        const { snapshot, action } = write;
        if (!matches(write) || snapshot === null || action.kind === "reverted")
          return false;
        const live = query.data?.find((row) => row.serverId === write.serverId);
        return (
          !live ||
          (action.kind === "disconnect" &&
            live.oauthConnected !== snapshot.server.oauthConnected)
        );
      }),
    ),
  );
  if (!query.isSuccess) return [];
  let shown = query.data;
  for (const { snapshot } of pending) {
    if (!snapshot) continue;
    const { server } = snapshot;
    const index = shown.findIndex((row) => row.serverId === server.serverId);
    if (index < 0) {
      shown = shown.toSpliced(snapshot.index, 0, server);
      continue;
    }
    shown = shown.with(index, {
      ...shown[index],
      oauthConnected: server.oauthConnected,
    });
  }
  return shown;
}

function useServerWriteSlot(environmentId: string | null) {
  const { queries, viewerId, signIn, matches } = useWriteScope(environmentId);
  const cloud = useEnvironmentCloud();
  const take = (serverId: string | null, action: Action) => {
    if (environmentId === null || !cloud) return null;
    const origin = cloud();
    // Check the store at the press, including a second press before React draws.
    if (
      serverWrites
        .getState()
        .some(
          (other) =>
            matches(other) &&
            ((serverId !== null && other.serverId === serverId) ||
              ((action.kind === "disconnect" || action.kind === "github") &&
                other.action.kind === action.kind)),
        )
    )
      return null;
    if (serverId !== null) dismissToolUndo(serverId);
    const rows =
      serverId !== null && action.kind !== "github"
        ? queries.getQueryData<readonly ConfigurationConnectorServer[]>(
            configurationMcpServersKey(environmentId, viewerId),
          )
        : undefined;
    const index =
      rows?.findIndex((server) => server.serverId === serverId) ?? -1;
    let write: ServerWrite = {
      queries,
      environmentId,
      viewerId,
      signIn,
      onOriginSignIn: () => origin.onOriginSignIn(),
      serverId,
      action,
      snapshot: rows && index >= 0 ? { server: rows[index], index } : null,
    };
    serverWrites.setState((writes) => [...writes, write], true);
    const replace = (next: Action): void => {
      const previous = write;
      write = { ...previous, action: next };
      serverWrites.setState(
        (writes) => writes.map((other) => (other === previous ? write : other)),
        true,
      );
    };
    const done = (): void => {
      // A closed page has no active reread to join. Do not let reopening
      // offer the old item while a fresh list is still on its way.
      if (serverId !== null && write.onOriginSignIn())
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
    const release = (): void => {
      if (
        serverId === null ||
        action.kind === "switch" ||
        action.kind === "github"
      ) {
        done();
        return;
      }
      // The service has answered. Only the server's removal can still be
      // waiting for a list read, so let the service show its new standing.
      if (action.kind === "disconnect")
        replace({ kind: "remove", disconnects: true });
      void joinActiveConnectorReads(
        queries,
        environmentId,
        viewerId,
        false,
      ).finally(done);
    };
    return {
      release,
      failed: done,
      revert: () => replace({ kind: "reverted" }),
    };
  };
  return { take, matches };
}

export function useServerDisconnect() {
  const { take, matches } = useServerWriteSlot(useConfigurationEnvironmentId());
  const pending = useStore(serverWrites, (writes) =>
    writes.find(
      (write) => matches(write) && write.action.kind === "disconnect",
    ),
  );
  return {
    key: pending?.action.kind === "disconnect" ? pending.action.key : null,
    service:
      pending?.action.kind === "disconnect" ? pending.action.service : null,
    take: (
      serverId: string | null,
      target: EnvironmentConnectorSummary | string,
    ) =>
      take(serverId, {
        kind: "disconnect",
        key: typeof target === "string" ? target : target.catalogueId,
        service: typeof target === "string" ? null : target,
      }),
  };
}

export function useGithubDisconnect(
  environmentId: string | null,
  row: GithubConnectorSummary | undefined,
) {
  const { take, matches } = useServerWriteSlot(environmentId);
  const pending = useStore(
    serverWrites,
    (writes) =>
      writes.find((write) => matches(write) && write.action.kind === "github")
        ?.action,
  );
  const accounts = row?.github.accounts ?? [];
  const pressed = pending?.kind === "github" ? pending : null;
  // Keep the rest of the live answer, including newly approved accounts.
  const shown =
    row &&
    pressed &&
    !accounts.some((account) => account.linkId === pressed.account.linkId)
      ? {
          ...row,
          github: {
            ...row.github,
            accounts: accounts.toSpliced(pressed.index, 0, pressed.account),
          },
        }
      : row;
  return {
    shown,
    disconnecting: pressed?.account.linkId ?? null,
    take: (account: GithubConnectorAccount) =>
      take(account.toolsServerId, {
        kind: "github",
        account,
        index: accounts.findIndex((other) => other.linkId === account.linkId),
      })?.release ?? null,
  };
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
 * Turn on shows immediately. Turn off keeps showing On through the hand-over
 * and reread, even if a revision poll has already removed the item.
 */
export function useServerSwitch<Server extends EnvironmentMcpServer>(
  row: ServerWrites<Server>,
) {
  const environmentId = useConfigurationEnvironmentId();
  const viewerIdRef = useServicesViewerId();
  const queries = useQueryClient();
  const name = useConfigurationName();
  const { setEnabled } = useConfigurationMcpServerMutations();
  const fencedSetEnabled = useFencedMcpServerSetEnabled();
  const slot = useServerWriteSlot(environmentId);
  const pending = usePendingServerWrite(slot.matches, row.server.serverId);
  const kind = pending?.action.kind;
  const switching = kind === "switch" || kind === "reverted";
  // Off and Remove can both delete the item before the computer answers.
  // Use the same selections for the row and Tools, leaving newer edits alone.
  const before = kind === "reverted" ? null : pending?.snapshot?.server.item;
  const toolsServer =
    row.server.item === null && before
      ? { ...row.server, item: before }
      : row.server;
  const shown = kind === "switch" || toolsServer.item !== null;
  const setServerEnabled = (next: boolean): void => {
    if (environmentId === null) return;
    const press = slot.take(row.server.serverId, { kind: "switch" });
    if (press === null) return;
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
        if (!stored) press.revert();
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
        press.release();
      }
    })();
  };
  return { switching, shown, toolsServer, setServerEnabled };
}

/** A server's removal: one write at a time, from the press to its answer. */
export function useServerRemoval(
  row: ServerWrites & { readonly onRemoveError?: () => void },
) {
  const { remove } = useConfigurationMcpServerMutations();
  const fencedRemove = useFencedMcpServerRemove();
  const environmentId = useConfigurationEnvironmentId();
  const slot = useServerWriteSlot(environmentId);
  const action = usePendingServerWrite(
    slot.matches,
    row.server.serverId,
  )?.action;
  const removing = action?.kind === "remove";
  /** `disconnects` where the press was the connector's Disconnect. */
  const removeServer = (disconnects: boolean, onSettled: () => void): void => {
    if (environmentId === null) return;
    const press = slot.take(row.server.serverId, {
      kind: "remove",
      disconnects,
    });
    if (press === null) return;
    const { fence } = row;
    const failedLine = disconnects
      ? DISCONNECT_FAILED
      : "Couldn't remove this server.";
    const write = {
      environmentId,
      serverId: row.server.serverId,
    };
    void (
      fence === null
        ? remove.mutateAsync(write)
        : fencedRemove.mutateAsync({ ...write, fence })
    )
      .then((result) => row.onIssue(typedWriteIssue(result, failedLine)))
      .catch(() => {
        row.onRemoveError?.();
        // An unfenced removal that failed says so in a toast of its own.
        if (fence !== null) row.onIssue({ kind: "refused", line: failedLine });
      })
      .finally(() => {
        press.release();
        onSettled();
      });
  };
  return {
    removing,
    disconnecting: removing && action.disconnects,
    removeServer,
  };
}

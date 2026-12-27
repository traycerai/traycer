import { useEffect, useRef } from "react";
import type {
  QueryClient,
  QueryKey,
  UseQueryResult,
} from "@tanstack/react-query";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import {
  putConfigurationMcpServer,
  listConfigurationMcpServers,
  disconnectConfigurationMcpServer,
  deleteConfigurationMcpServer,
  deleteSeenConfigurationMcpServer,
  setConfigurationMcpServerEnabled,
  type ConfigurationConnectorServer,
  type McpServerSwitchAnswer,
  type RenderedMcpServerFence,
  type SeenMcpServerItem,
} from "@traycer-clients/shared/environment/configuration-settings";
import type { ConnectorCatalogueEntry } from "@traycer/protocol/environment/connector-catalogue";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentConfigurationWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import { refreshReadsAfterItemWrite } from "@/hooks/environment/revision-rereads";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import { ConnectorStartRefusal } from "@traycer-clients/shared/environment/configuration-connectors";
import {
  connectorServicesScopeKey,
  retireUnreplacedConnectorRead,
  type ConnectorServicesFencedRead,
} from "@/hooks/environment/use-connector-services";
import { wasRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  environmentCloudQuery,
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentCloudMutation,
  useEnvironmentCloudQuery,
  useEnvironmentCloudOwnRead,
  useEnvironmentHandOver,
  useHandOverAwaitingBoth,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { useLiveSecretsQuery } from "@/hooks/environment/use-live-secrets-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import {
  environmentCloudHostError,
  type EnvironmentHandOver,
  type AwaitedEnvironmentHandOver,
} from "@/lib/environment/environment-cloud-calls";
import {
  knownRevision,
  noteItemDeleted,
  noteItemSaved,
} from "@/lib/environment/revision-reads";
import type { HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { toastFromHostError } from "@/lib/host-error-toast";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { environmentMutationKeys } from "@/lib/query-keys";

export function useConnectorSecrets(enabled: boolean, secretId: string | null) {
  const source = useConfigurationSource();
  return useLiveSecretsQuery({
    environmentId: source.kind === "pool" ? source.environmentId : null,
    secretId,
    enabled,
  });
}

export type EnvironmentMcpServer = ResponseOfMethod<
  HostRpcRegistry,
  "environment.configuration.mcpServers.list"
>["servers"][number];

const MCP_SERVERS_LIST_METHOD = "environment.configuration.mcpServers.list";

/** Query key for the page's own MCP servers list read (`useConfigurationMcpServersQuery`). */
export function configurationMcpServersKey(
  environmentId: string,
  viewerId: string,
): QueryKey {
  return environmentCloudQuery(
    MCP_SERVERS_LIST_METHOD,
    { environmentId },
    viewerId,
    [],
  ).queryKey;
}

/**
 * The configuration's MCP servers, each with its `mcp_server` item, read by
 * the app itself from authn on the viewer's sign-in.
 */
export function useConfigurationMcpServersQuery(
  poll: boolean,
): UseQueryResult<readonly ConfigurationConnectorServer[], HostRpcError> {
  const source = useConfigurationSource();
  return useEnvironmentMcpServersQuery(
    source.kind === "pool" ? source.environmentId : null,
    poll,
  );
}

/** The same list for Settings search, outside the page's source boundary. */
export function useEnvironmentMcpServersQuery(
  environmentId: string | null,
  poll: boolean,
): UseQueryResult<readonly ConfigurationConnectorServer[], HostRpcError> {
  return useEnvironmentCloudOwnRead({
    method: MCP_SERVERS_LIST_METHOD,
    params: { environmentId: environmentId ?? "" },
    read: async (cloud) =>
      (await listConfigurationMcpServers(cloud, environmentId ?? "")).servers,
    enabled: environmentId !== null,
    poll,
  });
}

/**
 * Whether the environment's server list is being read. It redraws its caller
 * alone: reading `fetchStatus` from the query would redraw whoever draws the
 * rows at the start of every reread.
 */
export function useConfigurationMcpServersReading(): boolean {
  const source = useConfigurationSource();
  const viewerId = useCloudChatViewerId();
  return (
    useIsFetching({
      queryKey: configurationMcpServersKey(
        source.kind === "pool" ? source.environmentId : "",
        viewerId,
      ),
    }) > 0
  );
}

/**
 * A rendered row's stamp and the combined read that row was rendered from.
 * They travel together on every guarded write, so a refusal retires the
 * answer the stamp came from and never a later one that reached the cache
 * while the write was in flight.
 */
export interface GuardedConnectorFence {
  readonly stamp: RenderedMcpServerFence;
  readonly read: ConnectorServicesFencedRead | null;
}

export type ConnectorAction =
  | {
      kind: "create";
      environmentId: string;
      entry: ConnectorCatalogueEntry;
      name: string;
      fence: GuardedConnectorFence | null;
      current: () => boolean;
    }
  | {
      kind: "disconnect";
      environmentId: string;
      serverId: string;
      fence: GuardedConnectorFence | null;
    };

interface ConnectorActionResult {
  reason: string | null;
  /** False only for a press that stopped before its first request left. */
  sent: boolean;
}

const CONNECT_REFUSED = "Couldn't connect. Try again.";

function toolsConnectRefusal(error: unknown): string | null {
  if (!(error instanceof EnvironmentCloudError)) return null;
  if (error.kind === "unauthorized") return "unauthorized";
  if (error instanceof ConnectorStartRefusal) return error.code;
  if (error.kind === "forbidden") return "forbidden";
  if (error.kind === "not_readable") return "environment_not_found";
  return null;
}

function pressStillCurrent(
  cloud: EnvironmentCloud,
  current: () => boolean,
): boolean {
  return current() && cloud.onOriginSignIn();
}

async function createConnectorServer(
  cloud: EnvironmentCloud,
  action: Extract<ConnectorAction, { kind: "create" }>,
  handOver: EnvironmentHandOver,
): Promise<ConnectorActionResult> {
  if (!pressStillCurrent(cloud, action.current)) {
    return {
      reason: CONNECT_REFUSED,
      sent: false,
    };
  }
  if (action.entry.signIn !== "none")
    throw hostClientUnavailableError(SAVE_METHOD);
  const saved = await putConfigurationMcpServer(
    cloud,
    {
      environmentId: action.environmentId,
      serverId: null,
      name: action.name,
      transport: "http",
      url: action.entry.url,
      command: null,
      args: [],
      env: [],
      toolToggles: {},
      offFor: [],
      credential: { kind: "none" },
    },
    null,
    action.fence?.stamp ?? null,
  );
  if (saved.outcome !== "saved") {
    return {
      reason: saved.reason ?? saved.outcome,
      sent: true,
    };
  }
  const serverId = saved.serverId;
  if (serverId === null) throw hostClientUnavailableError(SAVE_METHOD);
  handOver(action.environmentId);
  return { reason: null, sent: true };
}

async function performConnectorAction(
  cloud: EnvironmentCloud,
  action: ConnectorAction,
  handOver: EnvironmentHandOver,
  afterDisconnect: AwaitedEnvironmentHandOver,
): Promise<ConnectorActionResult> {
  if (action.kind === "disconnect") {
    await disconnectConfigurationMcpServer(
      cloud,
      action.environmentId,
      action.serverId,
      action.fence?.stamp ?? null,
    );
    await afterDisconnect(action.environmentId);
    return {
      reason: null,
      sent: true,
    };
  }
  return createConnectorServer(cloud, action, handOver);
}

/**
 * Whether this settle spent the rendered snapshot its write carried: the
 * request reached the server and the write did not take. A press that stopped
 * before its request left leaves that read usable.
 */
export function spentRenderedSnapshot(
  refused: boolean,
  error: HostRpcError | null,
): boolean {
  if (error !== null) return !wasRequestNotSent(error);
  return refused;
}

/**
 * A guarded write's settle, refusal included, waits for the combined read to
 * render again, so a manual retry can only send a snapshot read after it. A
 * reload that leaves the same answer in place - it failed, or answered a body
 * this build cannot read - retires it, so a spent snapshot is never sent
 * twice.
 */
export async function refreshGuardedServices(input: {
  readonly queries: QueryClient;
  readonly environmentId: string;
  readonly viewerId: string;
  readonly fence: GuardedConnectorFence | null;
  readonly spent: boolean;
}): Promise<void> {
  const fence = input.fence;
  if (fence === null) return;
  await input.queries.invalidateQueries({
    queryKey: connectorServicesScopeKey(input.environmentId, input.viewerId),
  });
  const read = fence.read;
  if (!input.spent || read === null) return;
  await retireUnreplacedConnectorRead(read);
}

/** The mutation observer keeps its first callbacks, so the viewer is read at settle time. */
export function useServicesViewerId(): { readonly current: string } {
  const viewerId = useCloudChatViewerId();
  const viewerIdRef = useRef(viewerId);
  useEffect(() => {
    viewerIdRef.current = viewerId;
  }, [viewerId]);
  return viewerIdRef;
}

export function useConnectorAction(
  onConnectRefusal: (reason: string, origin: EnvironmentCloud) => void,
) {
  const queries = useQueryClient();
  const viewerId = useServicesViewerId();
  const press = useCloudSavePress();
  const handOver = useEnvironmentHandOver();
  const afterDisconnect = useHandOverAwaitingBoth();
  return usePressCapturedMutation<
    ConnectorActionResult,
    HostRpcError,
    ConnectorAction,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.configurationMcpServersPut(),
    mutationFn: (action, pressed) =>
      onPressedSignIn(pressed, SAVE_METHOD, SAVE_FAILED, (cloud) =>
        withHostQueryErrorBoundary(SAVE_METHOD, async () => {
          cloudVerdictPreflight(SAVE_METHOD)();
          if (cloud === null) throw hostClientUnavailableError(SAVE_METHOD);
          let result: ConnectorActionResult;
          try {
            result = await performConnectorAction(
              cloud,
              action,
              handOver,
              afterDisconnect,
            );
          } catch (error) {
            const reason = toolsConnectRefusal(error);
            if (action.kind === "disconnect" || reason === null)
              throw environmentCloudHostError(SAVE_METHOD, error);
            result = {
              reason,
              sent: true,
            };
          }
          if (
            action.kind !== "disconnect" &&
            result.sent &&
            result.reason !== null
          )
            onConnectRefusal(result.reason, cloud);
          return result;
        }),
      ),
    onSuccess: async (result, action) => {
      if (result.reason !== null || action.fence === null) {
        return;
      }
      await invalidateBotConnectorSettings(queries);
    },
    onSettled: async (result, error, action) => {
      invalidateConfigurationReads(
        queries,
        action.environmentId,
        MCP_SERVER_READS,
      );
      await refreshGuardedServices({
        queries,
        environmentId: action.environmentId,
        viewerId: viewerId.current,
        fence: action.fence,
        spent: spentRenderedSnapshot(
          result !== undefined && result.sent && result.reason !== null,
          error,
        ),
      });
    },
    onError: (error, action) =>
      toastFromHostError(
        error,
        action.kind === "disconnect"
          ? "Couldn't disconnect. Try again."
          : "Couldn't connect. Try again.",
      ),
  });
}

/**
 * The names of the MCP servers whose credential is one of `secretIds`, in
 * `environment`. Empty until known, and while `enabled` is false.
 */
export function useSecretMcpServerNames(
  environment: {
    readonly environmentId: string | null;
    readonly resolved: boolean;
  },
  secretIds: readonly string[],
  enabled: boolean,
): readonly string[] {
  const { environmentId, resolved } = environment;
  const servers = useEnvironmentCloudQuery({
    method: "environment.configuration.mcpServers.list",
    params: { environmentId: environmentId ?? "" },
    cacheKeyIdentity: [],
    mapResponse: (response): readonly EnvironmentMcpServer[] =>
      response.servers,
    enabled: enabled && resolved && environmentId !== null,
    poll: false,
  });
  if (!enabled || environmentId === null) return NO_SERVER_NAMES;
  const ids = new Set(secretIds);
  return (servers.data ?? [])
    .filter(
      (server) =>
        server.credential.kind === "secret" &&
        server.credential.secretId !== null &&
        ids.has(server.credential.secretId),
    )
    .map((server) => server.name);
}

const NO_SERVER_NAMES: readonly string[] = [];

/** Every read a server write moves: the servers, their items, the hosts' reports. */
export const MCP_SERVER_READS = [
  MCP_SERVERS_LIST_METHOD,
  "environment.configuration.items",
] as const;

export const SAVE_METHOD = "environment.configuration.mcpServers.put";
export const SAVE_FAILED = "Couldn't save this server.";

/** A switch that wrote its server's item says how far that moved the environment. */
function noteServerSwitched(
  queries: QueryClient,
  environmentId: string,
  { itemWritten }: McpServerSwitchAnswer,
  knownWhenSent: bigint | null,
): void {
  if (itemWritten?.method === "PUT")
    noteItemSaved(
      queries,
      { environmentId, kind: "mcp_server" },
      itemWritten.movedTo,
    );
  if (itemWritten?.method === "DELETE")
    noteItemDeleted(
      queries,
      { environmentId, revision: itemWritten.revision },
      knownWhenSent,
    );
}

export const MCP_ITEM_SAVE_FAILED = "Couldn't save these settings.";

export function useMcpServerItemPut(options: {
  readonly handOver?: EnvironmentHandOver;
  readonly errorMessage: string | null;
  readonly takeOrigin: (() => EnvironmentCloud | null) | undefined;
}) {
  const queries = useQueryClient();
  return useEnvironmentCloudMutation({
    method: "environment.configuration.items.put",
    mutationKey: environmentMutationKeys.configurationItemsPut(),
    ...options,
    invalidateMethods: [],
    onSuccess: ({ outcome, movedTo }, request) => {
      noteItemSaved(queries, request, movedTo);
      void refreshReadsAfterItemWrite(
        queries,
        request.environmentId,
        outcome === "saved",
        MCP_SERVER_READS,
      );
    },
  });
}

/**
 * A server's removal (`delete`), its Enabled switch (`setEnabled`), and its
 * item (`putItem`: the per-provider and per-tool switches).
 */
export function useConfigurationMcpServerMutations() {
  const queries = useQueryClient();
  const handOver = useHandOverAwaitingBoth();
  // A configuration write refreshes every cached projection of its server
  // list, including readers mounted under another host scope.
  const reread = (environmentId: string): void =>
    invalidateConfigurationReads(queries, environmentId, MCP_SERVER_READS);
  const remove = useEnvironmentCloudMutation({
    handOver,
    method: "environment.configuration.mcpServers.delete",
    mutationKey: environmentMutationKeys.configurationMcpServersDelete(),
    errorMessage: "Couldn't remove this server.",
    invalidateMethods: [],
    onSuccess: (_result, request) => reread(request.environmentId),
  });
  const putItem = useMcpServerItemPut({
    errorMessage: MCP_ITEM_SAVE_FAILED,
    takeOrigin: undefined,
  });
  const setEnabled = useEnvironmentCloudMutation({
    handOver,
    method: "environment.configuration.mcpServers.setEnabled",
    mutationKey: environmentMutationKeys.configurationMcpServersSetEnabled(),
    // The toast names the server and the way it was switched. The switch
    // itself rereads the list, and waits for it (`useServerSwitch`).
    errorMessage: null,
    invalidateMethods: [],
    captureContext: (request) => knownRevision(queries, request.environmentId),
    onSuccess: (result, { environmentId }, _hostId, knownWhenSent) =>
      noteServerSwitched(queries, environmentId, result, knownWhenSent),
  });
  return { remove, putItem, setEnabled };
}

const SET_ENABLED_METHOD = "environment.configuration.mcpServers.setEnabled";

/**
 * The selected tools row's Enabled switch. The fence travels with the server
 * write the switch sends first, so a refused fence answers before the row's
 * item is written or removed.
 */
export function useFencedMcpServerSetEnabled() {
  const handOver = useHandOverAwaitingBoth();
  const queries = useQueryClient();
  const press = useCloudSavePress();
  return usePressCapturedMutation<
    McpServerSwitchAnswer,
    HostRpcError,
    {
      readonly environmentId: string;
      readonly serverId: string;
      readonly enabled: boolean;
      readonly fence: GuardedConnectorFence;
    },
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.configurationMcpServersSetEnabled(),
    // The switch runs and awaits both list rereads and fence retirement.
    mutationFn: ({ environmentId, serverId, enabled, fence }, pressed) =>
      onPressedSignIn(pressed, SET_ENABLED_METHOD, SAVE_FAILED, (cloud) =>
        withHostQueryErrorBoundary(SET_ENABLED_METHOD, async () => {
          cloudVerdictPreflight(SET_ENABLED_METHOD)();
          if (cloud === null)
            throw hostClientUnavailableError(SET_ENABLED_METHOD);
          const knownWhenSent = knownRevision(queries, environmentId);
          try {
            const answer = await setConfigurationMcpServerEnabled(
              cloud,
              { environmentId, serverId, enabled },
              fence.stamp,
            );
            if (answer.outcome === "saved") await handOver(environmentId);
            noteServerSwitched(queries, environmentId, answer, knownWhenSent);
            return answer;
          } catch (error) {
            throw environmentCloudHostError(SET_ENABLED_METHOD, error);
          }
        }),
      ),
  });
}

const DELETE_METHOD = "environment.configuration.mcpServers.delete";
export const REMOVE_FAILED = "Couldn't remove this server.";

/**
 * Removes a server only as it was last seen: one changed since then stays. The
 * caller says how it ended.
 */
export function useSeenMcpServerRemove() {
  const handOver = useEnvironmentHandOver();
  const queries = useQueryClient();
  return usePressCapturedMutation<
    EnvironmentConfigurationWriteResponse,
    HostRpcError,
    {
      readonly environmentId: string;
      readonly serverId: string;
      readonly item: SeenMcpServerItem;
      readonly pressed: PressedCloudSave;
    },
    PressedCloudSave
  >(({ pressed }) => pressed, {
    mutationKey: environmentMutationKeys.configurationMcpServersDelete(),
    mutationFn: ({ environmentId, serverId, item }, pressed) =>
      onPressedSignIn(pressed, DELETE_METHOD, REMOVE_FAILED, (cloud) =>
        withHostQueryErrorBoundary(DELETE_METHOD, async () => {
          cloudVerdictPreflight(DELETE_METHOD)();
          if (cloud === null) throw hostClientUnavailableError(DELETE_METHOD);
          try {
            const answer = await deleteSeenConfigurationMcpServer(
              cloud,
              { environmentId, serverId },
              item,
            );
            handOver(environmentId);
            return answer;
          } catch (error) {
            throw environmentCloudHostError(DELETE_METHOD, error);
          }
        }),
      ),
    onSettled: (_result, _error, { environmentId }) =>
      invalidateConfigurationReads(queries, environmentId, MCP_SERVER_READS),
  });
}

/** One DELETE of the selected tools row. Items stay until that request's fence passes. */
export function useFencedMcpServerRemove() {
  const handOver = useHandOverAwaitingBoth();
  const queries = useQueryClient();
  const viewerId = useServicesViewerId();
  const press = useCloudSavePress();
  return usePressCapturedMutation<
    EnvironmentConfigurationWriteResponse,
    HostRpcError,
    {
      readonly environmentId: string;
      readonly serverId: string;
      readonly fence: GuardedConnectorFence;
    },
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.configurationMcpServersDelete(),
    mutationFn: ({ environmentId, serverId, fence }, pressed) =>
      onPressedSignIn(pressed, DELETE_METHOD, REMOVE_FAILED, (cloud) =>
        withHostQueryErrorBoundary(DELETE_METHOD, async () => {
          cloudVerdictPreflight(DELETE_METHOD)();
          if (cloud === null) {
            throw hostClientUnavailableError(DELETE_METHOD);
          }
          try {
            const answer = await deleteConfigurationMcpServer(
              cloud,
              { environmentId, serverId },
              fence.stamp,
            );
            if (answer.outcome === "saved") await handOver(environmentId);
            return answer;
          } catch (error) {
            throw environmentCloudHostError(DELETE_METHOD, error);
          }
        }),
      ),
    onSettled: async (result, error, request) => {
      invalidateConfigurationReads(
        queries,
        request.environmentId,
        MCP_SERVER_READS,
      );
      await refreshGuardedServices({
        queries,
        environmentId: request.environmentId,
        viewerId: viewerId.current,
        fence: request.fence,
        spent: spentRenderedSnapshot(
          result !== undefined && result.outcome !== "saved",
          error,
        ),
      });
    },
  });
}

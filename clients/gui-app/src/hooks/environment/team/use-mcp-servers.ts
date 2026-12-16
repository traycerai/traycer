import { useEffect, useRef } from "react";
import type {
  QueryClient,
  UseMutationResult,
  UseQueryResult,
} from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import {
  putConfigurationMcpServer,
  createConfigurationOAuthMcpServer,
  listConfigurationMcpServers,
  connectConfigurationMcpServer,
  disconnectConfigurationMcpServer,
  deleteConfigurationMcpServer,
  setConfigurationMcpServerEnabled,
  type ConfigurationConnectorServer,
  type RenderedMcpServerFence,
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
import type {
  EnvironmentConfigurationMcpServerPutRequestV11,
  EnvironmentConfigurationMcpServerPutResponseV11,
  EnvironmentConfigurationWriteResponse,
  EnvironmentMcpServerCredentialV11,
} from "@traycer/protocol/host/environment/configuration-contracts";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import {
  ConnectorStartRefusal,
  listConfigurationConnectors,
} from "@traycer-clients/shared/environment/configuration-connectors";
import {
  connectorServicesScopeKey,
  retireUnreplacedConnectorRead,
  type ConnectorServicesFencedRead,
} from "@/hooks/environment/use-connector-services";
import { wasRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentCloudMutation,
  useEnvironmentCloudQuery,
  useEnvironmentCloudOwnRead,
  useEnvironmentHandOver,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import {
  environmentCloudHostError,
  type EnvironmentHandOver,
} from "@/lib/environment/environment-cloud-calls";
import type { HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { toastFromHostError } from "@/lib/host-error-toast";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { environmentMutationKeys } from "@/lib/query-keys";

export type EnvironmentMcpServer = ResponseOfMethod<
  HostRpcRegistry,
  "environment.configuration.mcpServers.list"
>["servers"][number];

/**
 * The configuration's MCP servers, each with its `mcp_server` item, read by
 * the app itself from authn on the viewer's sign-in.
 */
export function useConfigurationMcpServersQuery(
  poll: boolean,
): UseQueryResult<readonly ConfigurationConnectorServer[], HostRpcError> {
  const source = useConfigurationSource();
  return useEnvironmentCloudOwnRead({
    method: "environment.configuration.mcpServers.list",
    params: {
      environmentId: source.kind === "pool" ? source.environmentId : "",
    },
    read: async (cloud) =>
      (
        await listConfigurationMcpServers(
          cloud,
          source.kind === "pool" ? source.environmentId : "",
        )
      ).servers,
    enabled: source.kind === "pool",
    poll,
  });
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

type ConnectorAction =
  | {
      kind: "create";
      environmentId: string;
      entry: ConnectorCatalogueEntry;
      name: string;
      fence: GuardedConnectorFence | null;
      current: () => boolean;
    }
  | {
      kind: "connect";
      environmentId: string;
      serverId: string;
      fence: GuardedConnectorFence | null;
    }
  | {
      kind: "disconnect";
      environmentId: string;
      serverId: string;
      fence: GuardedConnectorFence | null;
    };

interface ConnectorActionResult {
  authorizationUrl: string | null;
  reason: string | null;
  serverId: string | null;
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

interface CreatedToolsServer {
  readonly catalogueId: string;
  readonly serverId: string;
}

interface McpConnectTarget {
  readonly environmentId: string;
  readonly serverId: string;
  readonly fence: RenderedMcpServerFence | null;
}

/** The tools row create just produced. Its snapshot is the only connect fence. */
async function connectCreatedServer(
  cloud: EnvironmentCloud,
  environmentId: string,
  created: CreatedToolsServer,
  current: () => boolean,
): Promise<RenderedMcpServerFence | null> {
  if (!current() || !cloud.onOriginSignIn()) return null;
  let listed;
  try {
    listed = await listConfigurationConnectors(cloud, environmentId);
  } catch (error) {
    if (toolsConnectRefusal(error) !== null) throw error;
    return null;
  }
  if (!current() || !cloud.onOriginSignIn()) return null;
  const row = listed.connectors.find(
    (item) =>
      item.catalogueId === created.catalogueId &&
      item.tools?.serverId === created.serverId,
  );
  if (row === undefined) return null;
  return {
    catalogueId: row.catalogueId,
    actionSnapshot: row.actionSnapshot,
  };
}

async function finishMcpConnect(
  cloud: EnvironmentCloud,
  target: McpConnectTarget,
  handOver: EnvironmentHandOver,
): Promise<ConnectorActionResult> {
  const connected = await connectConfigurationMcpServer(
    cloud,
    target.environmentId,
    target.serverId,
    target.fence,
  );
  if (connected.reason === null && connected.authorizationUrl === null) {
    await handOver(target.environmentId);
  }
  return {
    authorizationUrl: connected.authorizationUrl,
    reason: connected.reason,
    serverId: target.serverId,
    sent: true,
  };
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
      authorizationUrl: null,
      reason: CONNECT_REFUSED,
      serverId: null,
      sent: false,
    };
  }
  const saved =
    action.entry.signIn !== "none"
      ? await createConfigurationOAuthMcpServer(
          cloud,
          action.environmentId,
          action.name,
          action.entry.url,
          action.entry.id,
          action.fence?.stamp ?? null,
        )
      : await putConfigurationMcpServer(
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
      authorizationUrl: null,
      reason: saved.reason ?? saved.outcome,
      serverId: null,
      sent: true,
    };
  }
  const serverId = saved.serverId;
  if (serverId === null) throw hostClientUnavailableError(SAVE_METHOD);
  if (action.entry.signIn === "none") {
    await handOver(action.environmentId);
    return { authorizationUrl: null, reason: null, serverId, sent: true };
  }
  if (!pressStillCurrent(cloud, action.current)) {
    return {
      authorizationUrl: null,
      reason: CONNECT_REFUSED,
      serverId,
      sent: true,
    };
  }
  const fence =
    action.fence === null
      ? null
      : await connectCreatedServer(
          cloud,
          action.environmentId,
          { catalogueId: action.entry.id, serverId },
          action.current,
        );
  if (action.fence !== null && fence === null) {
    return {
      authorizationUrl: null,
      reason: CONNECT_REFUSED,
      serverId,
      sent: true,
    };
  }
  if (!pressStillCurrent(cloud, action.current)) {
    return {
      authorizationUrl: null,
      reason: CONNECT_REFUSED,
      serverId,
      sent: true,
    };
  }
  return finishMcpConnect(
    cloud,
    { environmentId: action.environmentId, serverId, fence },
    handOver,
  );
}

async function performConnectorAction(
  cloud: EnvironmentCloud,
  action: ConnectorAction,
  handOver: EnvironmentHandOver,
): Promise<ConnectorActionResult> {
  if (action.kind === "disconnect") {
    await disconnectConfigurationMcpServer(
      cloud,
      action.environmentId,
      action.serverId,
      action.fence?.stamp ?? null,
    );
    await handOver(action.environmentId);
    return {
      authorizationUrl: null,
      reason: null,
      serverId: action.serverId,
      sent: true,
    };
  }
  if (action.kind === "connect") {
    return finishMcpConnect(
      cloud,
      {
        environmentId: action.environmentId,
        serverId: action.serverId,
        fence: action.fence?.stamp ?? null,
      },
      handOver,
    );
  }
  return createConnectorServer(cloud, action, handOver);
}

/**
 * Whether this settle spent the rendered snapshot its write carried: the
 * request reached the server and the write did not take. A press that stopped
 * before its request left leaves that read usable.
 */
function spentRenderedSnapshot(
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
async function refreshGuardedServices(input: {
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
function useServicesViewerId(): { readonly current: string } {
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
            result = await performConnectorAction(cloud, action, handOver);
          } catch (error) {
            const reason = toolsConnectRefusal(error);
            if (action.kind === "disconnect" || reason === null)
              throw environmentCloudHostError(SAVE_METHOD, error);
            result = {
              authorizationUrl: null,
              reason,
              serverId: null,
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
      if (
        result.reason !== null ||
        result.authorizationUrl !== null ||
        action.fence === null
      ) {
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
 * The names of the MCP servers whose credential is the secret `secretId`, in
 * `environment`. Empty until known, and while `enabled` is false.
 */
export function useSecretMcpServerNames(
  environment: {
    readonly environmentId: string | null;
    readonly resolved: boolean;
  },
  secretId: string,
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
  return (servers.data ?? [])
    .filter(
      (server) =>
        server.credential.kind === "secret" &&
        server.credential.secretId === secretId,
    )
    .map((server) => server.name);
}

const NO_SERVER_NAMES: readonly string[] = [];

/** Every read a server write moves: the servers, their items, the hosts' reports. */
const MCP_SERVER_READS = [
  "environment.configuration.mcpServers.list",
  "environment.configuration.items",
] as const;

/** Never its credential. */
export interface McpServerSave {
  readonly request: Omit<
    EnvironmentConfigurationMcpServerPutRequestV11,
    "credential"
  >;
  readonly seenItemRevision: number | null;
  readonly fence: GuardedConnectorFence | null;
}

const SAVE_METHOD = "environment.configuration.mcpServers.put";
const SAVE_FAILED = "Couldn't save this server.";

/**
 * A server's declaration (`mcpServers.put`). The credential is read by
 * `readCredential` when the save is sent, so a typed value never becomes the
 * mutation's variables and reaches no mutation cache; null while it is still
 * missing, when nothing is sent.
 */
export type McpServerEnableOutcome = "saved" | "refused" | "unknown" | null;

export function useConfigurationMcpServerSave(
  readCredential: () => EnvironmentMcpServerCredentialV11 | null,
  enableAfterSave: boolean,
): UseMutationResult<
  EnvironmentConfigurationMcpServerPutResponseV11 & {
    enableOutcome: McpServerEnableOutcome;
  },
  HostRpcError,
  McpServerSave
> {
  const queries = useQueryClient();
  const viewerId = useServicesViewerId();
  const press = useCloudSavePress();
  const handOver = useEnvironmentHandOver();
  return usePressCapturedMutation<
    EnvironmentConfigurationMcpServerPutResponseV11 & {
      enableOutcome: McpServerEnableOutcome;
    },
    HostRpcError,
    McpServerSave,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.configurationMcpServersPut(),
    mutationFn: ({ request, seenItemRevision, fence }, pressed) =>
      onPressedSignIn(pressed, SAVE_METHOD, SAVE_FAILED, (cloud) =>
        withHostQueryErrorBoundary(SAVE_METHOD, async () => {
          cloudVerdictPreflight(SAVE_METHOD)();
          const credential = readCredential();
          if (cloud === null || credential === null)
            throw hostClientUnavailableError(SAVE_METHOD);
          try {
            const saved = await putConfigurationMcpServer(
              cloud,
              { ...request, credential },
              seenItemRevision,
              fence?.stamp ?? null,
            );
            if (
              !enableAfterSave ||
              saved.outcome !== "saved" ||
              request.serverId === null ||
              seenItemRevision !== null
            ) {
              await handOver(request.environmentId);
              return { ...saved, enableOutcome: null };
            }
            try {
              const enabled = await setConfigurationMcpServerEnabled(
                cloud,
                {
                  environmentId: request.environmentId,
                  serverId: request.serverId,
                  enabled: true,
                },
                fence?.stamp ?? null,
              );
              await handOver(request.environmentId);
              return {
                ...saved,
                enableOutcome:
                  enabled.outcome === "saved" ? "saved" : "refused",
              };
            } catch {
              return { ...saved, enableOutcome: "unknown" };
            }
          } catch (error) {
            throw environmentCloudHostError(SAVE_METHOD, error);
          }
        }),
      ),
    onSuccess: (_result, { request }) =>
      invalidateConfigurationReads(
        queries,
        request.environmentId,
        MCP_SERVER_READS,
      ),
    onSettled: async (result, error, { request, fence }) => {
      await refreshGuardedServices({
        queries,
        environmentId: request.environmentId,
        viewerId: viewerId.current,
        fence,
        spent: spentRenderedSnapshot(
          result !== undefined && result.outcome !== "saved",
          error,
        ),
      });
    },
    onError: (error) => {
      toastFromHostError(error, SAVE_FAILED);
    },
  });
}

/**
 * A server's removal (`delete`), its Enabled switch (`setEnabled`), and its
 * item (`putItem`: the per-provider and per-tool switches).
 */
export function useConfigurationMcpServerMutations() {
  const queries = useQueryClient();
  // A configuration write refreshes every cached projection of its server
  // list, including readers mounted under another host scope.
  const reread = (environmentId: string): void =>
    invalidateConfigurationReads(queries, environmentId, MCP_SERVER_READS);
  const remove = useEnvironmentCloudMutation({
    method: "environment.configuration.mcpServers.delete",
    mutationKey: environmentMutationKeys.configurationMcpServersDelete(),
    errorMessage: "Couldn't remove this server.",
    invalidateMethods: [],
    onSuccess: (_result, request) => reread(request.environmentId),
  });
  const putItem = useEnvironmentCloudMutation({
    method: "environment.configuration.items.put",
    mutationKey: environmentMutationKeys.configurationItemsPut(),
    errorMessage: "Couldn't save these settings.",
    invalidateMethods: [],
    onSuccess: (_result, request) => reread(request.environmentId),
  });
  const setEnabled = useEnvironmentCloudMutation({
    method: "environment.configuration.mcpServers.setEnabled",
    mutationKey: environmentMutationKeys.configurationMcpServersSetEnabled(),
    // The toast names the server and the way it was switched.
    errorMessage: null,
    invalidateMethods: [],
    onSuccess: (_result, request) => reread(request.environmentId),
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
  const queries = useQueryClient();
  const viewerId = useServicesViewerId();
  const press = useCloudSavePress();
  return usePressCapturedMutation<
    EnvironmentConfigurationWriteResponse,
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
    mutationFn: ({ environmentId, serverId, enabled, fence }, pressed) =>
      onPressedSignIn(pressed, SET_ENABLED_METHOD, SAVE_FAILED, (cloud) =>
        withHostQueryErrorBoundary(SET_ENABLED_METHOD, async () => {
          cloudVerdictPreflight(SET_ENABLED_METHOD)();
          if (cloud === null)
            throw hostClientUnavailableError(SET_ENABLED_METHOD);
          try {
            return await setConfigurationMcpServerEnabled(
              cloud,
              { environmentId, serverId, enabled },
              fence.stamp,
            );
          } catch (error) {
            throw environmentCloudHostError(SET_ENABLED_METHOD, error);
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

/** One DELETE of the selected tools row. Items stay until that request's fence passes. */
export function useFencedMcpServerRemove() {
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
      onPressedSignIn(
        pressed,
        "environment.configuration.mcpServers.delete",
        "Couldn't remove this server.",
        (cloud) =>
          withHostQueryErrorBoundary(
            "environment.configuration.mcpServers.delete",
            async () => {
              cloudVerdictPreflight(
                "environment.configuration.mcpServers.delete",
              )();
              if (cloud === null) {
                throw hostClientUnavailableError(
                  "environment.configuration.mcpServers.delete",
                );
              }
              try {
                return await deleteConfigurationMcpServer(
                  cloud,
                  { environmentId, serverId },
                  fence.stamp,
                );
              } catch (error) {
                throw environmentCloudHostError(
                  "environment.configuration.mcpServers.delete",
                  error,
                );
              }
            },
          ),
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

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
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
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
import {
  convergeAfterCommit,
  environmentReadMatches,
  invalidateConfigurationReads,
} from "@/hooks/environment/environment-host-list-key";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import { listConfigurationConnectors } from "@traycer-clients/shared/environment/configuration-connectors";
import {
  connectorServicesScopeKey,
  type ConnectorServicesFencedRead,
} from "@/hooks/environment/use-connector-services";
import {
  attemptCurrent,
  attemptRunning,
  endConnectorAttempt,
  startConnectorAttempt,
  type ConnectorAttemptToken,
} from "@/hooks/environment/connector-attempt-owner";
import { wasRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import { useAddressedEnvironment } from "@/hooks/environment/use-addressed-environment";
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
 * A rendered row's stamp and the attempt it is sent under. The attempt's
 * owner holds the rendered answer that stamp was taken from, so a refusal
 * retires that answer and never a later one that reached the cache while the
 * write was in flight.
 */
export interface GuardedConnectorFence {
  readonly stamp: RenderedMcpServerFence;
  readonly token: ConnectorAttemptToken;
  /**
   * The sign-in whose combined answer this press was fenced to, or null when
   * its row was rendered without one. Its settle refreshes that answer under
   * this viewer, not under whoever is signed in by the time it answers.
   */
  readonly viewerId: string | null;
}

/**
 * What a render hands a press: the row's stamp, the read that row was rendered
 * from, and the service the press is for. A render has no attempt - the press
 * starts one - so this is deliberately not something a write can carry.
 */
export interface RenderedConnectorFence {
  readonly stamp: RenderedMcpServerFence;
  readonly read: ConnectorServicesFencedRead | null;
  readonly environmentId: string;
}

/**
 * Starts the attempt a press sends under, armed to the answer its row was
 * rendered from. Minting it here supersedes whatever an earlier press on the
 * same service left in flight or watching, so a second press on one row never
 * runs beside the first.
 */
/**
 * The claim the Enabled switch's three requests are sent under. The switch
 * reads an item, changes the server, reads again and then writes the item, so
 * each send asks whether this press is still the row's: a later press owns the
 * item by then, and this one stops rather than deleting or rewriting its key.
 * An unfenced switch on a row no service claims keeps its own authority.
 */
/** What the saved token's own enable turned out to be, for the dialog's line. */
function enabledAfterSave(
  enabled: EnvironmentConfigurationWriteResponse,
): McpServerEnableOutcome {
  return enabled.outcome === "saved" ? "saved" : "refused";
}

function enabledOwner(fence: GuardedConnectorFence | null): () => boolean {
  if (fence === null) return () => true;
  const token = fence.token;
  return () => attemptRunning(token);
}

export function armConnectorPress(
  fence: RenderedConnectorFence,
): GuardedConnectorFence {
  return {
    stamp: fence.stamp,
    viewerId: fence.read?.answer.viewerId ?? null,
    token: startConnectorAttempt(
      {
        environmentId: fence.environmentId,
        catalogueId: fence.stamp.catalogueId,
      },
      fence.read,
    ),
  };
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
  } catch {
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

/** Every read a server write moves: the servers, their items, the hosts' reports. */
const MCP_SERVER_READS = [
  "environment.configuration.mcpServers.list",
  "environment.configuration.items",
] as const;

/**
 * Whether any request of this write reached the server. A write a later press
 * superseded before its first send reached nothing at all, and neither did a
 * send that never left. Anything else did, a switch whose server PATCH
 * committed before its item write was dropped included.
 */
function guardedWriteSent(
  reason: string | null | undefined,
  error: HostRpcError | null,
): boolean {
  if (reason === "superseded") return false;
  return error === null || !wasRequestNotSent(error);
}

/**
 * A guarded write's settle.
 *
 * The reads its own requests moved are reloaded whenever one of them reached
 * the server, whichever press owns the row by then. That obligation cannot be
 * left to the row's current owner: an admitted server PATCH can migrate a
 * legacy credential to a secret pointer and mark the item at a new revision,
 * dropping the item write undoes neither, and a successor press - an events
 * hand-off, say - need never read the server and item projections at all.
 *
 * Everything else belongs to the press that still owns the row. While it
 * does, the settle waits for the combined read to render again, so a manual
 * retry can only send a snapshot read after it, and a reload that leaves the
 * same answer in place - it failed, or answered a body this build cannot read
 * - retires it, so a spent snapshot is never sent twice. A settle whose
 * attempt a later press replaced releases its own record and does nothing
 * else: no combined reload, no retirement, no line, no retry.
 */
async function settleGuardedWrite(input: {
  readonly queries: QueryClient;
  readonly environmentId: string;
  readonly fence: GuardedConnectorFence | null;
  readonly spent: boolean;
  readonly sent: boolean;
  /** Whether this write's requests move the server and item reads. */
  readonly reloadServers: boolean;
}): Promise<void> {
  const fence = input.fence;
  const owned = fence === null || attemptCurrent(fence.token);
  if (input.reloadServers && input.sent) {
    // The projections this write's own requests moved converge after the
    // commit, whoever holds the row by now: an admitted server PATCH can
    // migrate a credential to a secret pointer and mark the item at a new
    // revision, dropping the item write undoes neither, and no successor is
    // obliged to read either projection.
    await convergeAfterCommit(input.queries, {
      predicate: (query) =>
        environmentReadMatches(
          query.queryKey,
          input.environmentId,
          MCP_SERVER_READS,
        ),
    });
    // A press that still holds its row also refreshes the rest of what a
    // configuration write moves, the reader's own role included. One a later
    // press replaced pulls no account-wide read behind it: the row is that
    // press's.
    if (owned) {
      invalidateConfigurationReads(
        input.queries,
        input.environmentId,
        MCP_SERVER_READS,
      );
    }
  }
  if (fence === null) return;
  const viewerId = fence.viewerId;
  if (viewerId !== null && (owned || input.sent)) {
    // The combined answer carries the action snapshot this write moved, and
    // nothing else advances it - a definition-only PATCH need not move the
    // configuration revision the page's own tick follows - so a write that
    // reached the server converges it too, whoever owns the row by now, under
    // the sign-in it was read on. A press that sent nothing only waits for
    // its row to render again, and a row rendered without a combined answer
    // has no answer to move.
    const combined = {
      queryKey: connectorServicesScopeKey(input.environmentId, viewerId),
    };
    if (input.sent) {
      await convergeAfterCommit(input.queries, combined);
    } else {
      await input.queries.invalidateQueries(combined);
    }
  }
  // That refresh is awaited, so the row can change hands across it. What this
  // settle may still retire is read from here, not from where it started.
  const held = attemptCurrent(fence.token);
  await endConnectorAttempt(
    fence.token,
    held && input.spent ? "refused" : "released",
  );
}

export function useConnectorAction() {
  const queries = useQueryClient();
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
          try {
            return await performConnectorAction(cloud, action, handOver);
          } catch (error) {
            throw environmentCloudHostError(SAVE_METHOD, error);
          }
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
      await settleGuardedWrite({
        reloadServers: true,
        queries,
        environmentId: action.environmentId,
        fence: action.fence,
        sent: guardedWriteSent(result?.reason, error),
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
 * the environment a Secrets page names: a team's or Personal's, never a
 * Local row's, which has no MCP servers page. Empty until known, and while
 * `enabled` is false.
 */
export function useSecretMcpServerNames(
  secretId: string,
  enabled: boolean,
): readonly string[] {
  const { environmentId, resolved } = useAddressedEnvironment();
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
                enabledOwner(fence),
              );
              await handOver(request.environmentId);
              return {
                ...saved,
                // A switch a later press superseded says nothing about which
                // way the server ended up, so the token's own result stands
                // and the switch is reported as unconfirmed.
                enableOutcome: enabledAfterSave(enabled),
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
      await settleGuardedWrite({
        reloadServers: false,
        queries,
        environmentId: request.environmentId,
        fence,
        sent: guardedWriteSent(result?.reason, error),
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
              enabledOwner(fence),
            );
          } catch (error) {
            throw environmentCloudHostError(SET_ENABLED_METHOD, error);
          }
        }),
      ),
    onSettled: async (result, error, request) => {
      await settleGuardedWrite({
        reloadServers: true,
        queries,
        environmentId: request.environmentId,
        fence: request.fence,
        sent: guardedWriteSent(result?.reason, error),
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
      await settleGuardedWrite({
        reloadServers: true,
        queries,
        environmentId: request.environmentId,
        fence: request.fence,
        sent: guardedWriteSent(result?.reason, error),
        spent: spentRenderedSnapshot(
          result !== undefined && result.outcome !== "saved",
          error,
        ),
      });
    },
  });
}

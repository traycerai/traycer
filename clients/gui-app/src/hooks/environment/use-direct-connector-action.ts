import {
  useQueryClient,
  type QueryClient,
  type QueryFilters,
} from "@tanstack/react-query";
import {
  disconnectConfigurationConnectorService,
  type DirectDisconnectCatalogue,
} from "@traycer-clients/shared/environment/configuration-connectors";
import type { ConnectorServiceActionSnapshot } from "@traycer/protocol/environment/connector-installs";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  connectorServicesScopeKey,
  retireUnreplacedConnectorRead,
  type ConnectorServicesFencedRead,
} from "@/hooks/environment/use-connector-services";
import {
  onPressedSignIn,
  useCloudSavePress,
  useHandOverAwaitingBoth,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useHostBinding } from "@/lib/host";
import { environmentMutationKeys } from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

export const DISCONNECT_FAILED = "Couldn't disconnect. Try again.";

/** A write against one connector's rendered row. */
export interface ConnectorServiceWrite {
  readonly environmentId: string;
  readonly viewCurrent: () => boolean;
  readonly actionSnapshot: ConnectorServiceActionSnapshot;
  /**
   * The rendered combined read `actionSnapshot` was taken from, captured in
   * the render that produced it. A refused write spends that answer, and only
   * that answer may be retired when the reload leaves it in place.
   */
  readonly read: ConnectorServicesFencedRead | null;
}

interface ConnectorServiceDisconnect extends ConnectorServiceWrite {
  readonly catalogueId: Exclude<DirectDisconnectCatalogue, "github">;
}

function actionStillCurrent(
  action: ConnectorServiceWrite,
  cloud: EnvironmentCloud,
  viewerId: string,
  auth: { currentAuthEra: () => { readonly identity: string | null } } | null,
): boolean {
  const state = useAuthStore.getState();
  return (
    action.viewCurrent() &&
    cloud.onOriginSignIn() &&
    auth?.currentAuthEra().identity === viewerId &&
    state.contextMetadata?.userId === viewerId &&
    authorizesCloudCapability(state.status)
  );
}

/**
 * A press that stopped before its request left: the rendered snapshot it
 * holds was never sent, so the settle leaves that read in place. The line the
 * row shows is the same either way.
 */
class UnsentDirectWriteError extends EnvironmentCloudError {
  constructor(line: string) {
    super("no_response", line);
    this.name = "UnsentDirectWriteError";
  }
}

/**
 * Channels and Triggers both key a bot's connector reads with this first
 * element. A service action has no one bot and no install filter.
 */
const BOT_CONNECTOR_SETTINGS = ["bot-connector-settings"] as const;

export async function invalidateBotConnectorSettings(
  queries: QueryClient,
): Promise<void> {
  await rereadAfterWrite(queries, { queryKey: BOT_CONNECTOR_SETTINGS });
}

/** Starts the same reads again without waiting for what they answer. */
export async function startBotConnectorReread(
  queries: QueryClient,
): Promise<void> {
  await queries.cancelQueries({ queryKey: BOT_CONNECTOR_SETTINGS });
  void queries.invalidateQueries({ queryKey: BOT_CONNECTOR_SETTINGS });
}

/** A read in flight predates the write, so it is dropped first. */
async function rereadAfterWrite(
  queries: QueryClient,
  reads: QueryFilters,
): Promise<void> {
  await queries.cancelQueries(reads);
  await queries.invalidateQueries(reads);
}

/**
 * Sends a write for the row it was pressed on, on the sign-in it was pressed
 * with, and settles once the connectors have been read again. `failedLine` is
 * what the row says when it didn't land.
 */
export function useConnectorServiceWrite<
  Write extends ConnectorServiceWrite,
  Result,
>(input: {
  readonly failedLine: string;
  readonly send: (cloud: EnvironmentCloud, write: Write) => Promise<Result>;
  /** What it changes beside the connector itself. */
  readonly moves: QueryFilters | null;
}) {
  const { failedLine, send, moves } = input;
  const queries = useQueryClient();
  const press = useCloudSavePress();

  const viewerId = useCloudChatViewerId();
  const auth = useHostBinding()?.auth ?? null;
  return usePressCapturedMutation<Result, Error, Write, PressedCloudSave>(
    () => press(null),
    {
      mutationKey: environmentMutationKeys.connectorServiceWrite(),
      mutationFn: (action, pressed) =>
        onPressedSignIn(
          pressed,
          "connector.install",
          failedLine,
          async (cloud) => {
            if (cloud === null) throw new UnsentDirectWriteError(failedLine);
            if (!actionStillCurrent(action, cloud, viewerId, auth))
              throw new UnsentDirectWriteError(failedLine);
            const result = await send(cloud, action);
            if (!actionStillCurrent(action, cloud, viewerId, auth))
              throw new EnvironmentCloudError("no_response", failedLine);
            return result;
          },
        ),
      onSuccess: async () => {
        if (moves !== null) await rereadAfterWrite(queries, moves);
      },
      onSettled: async (_result, error, action) => {
        invalidateConfigurationReads(queries, action.environmentId, [
          "environment.configuration.mcpServers.list",
          "environment.configuration.items",
        ]);
        await queries.invalidateQueries({
          queryKey: connectorServicesScopeKey(action.environmentId, viewerId),
        });
        // A request that left spends the snapshot it carried. When it failed
        // and the reload above left the rendered answer in place - it failed
        // too, or answered a body this build cannot read - a retry would send
        // that same stamp again, so the row goes back to a read instead.
        const read = action.read;
        if (
          error === null ||
          error instanceof UnsentDirectWriteError ||
          read === null
        ) {
          return;
        }
        await retireUnreplacedConnectorRead(read);
      },
    },
  );
}

export function useDirectConnectorDisconnect() {
  const handOver = useHandOverAwaitingBoth();
  return useConnectorServiceWrite<ConnectorServiceDisconnect, string | null>({
    failedLine: DISCONNECT_FAILED,
    moves: { queryKey: BOT_CONNECTOR_SETTINGS },
    send: async (cloud, action) => {
      const url = await disconnectConfigurationConnectorService(
        cloud,
        action.environmentId,
        action.catalogueId,
        action.actionSnapshot,
      );
      await handOver(action.environmentId);
      return url;
    },
  });
}

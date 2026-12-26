import { useQueryClient, type QueryClient } from "@tanstack/react-query";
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
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useHostBinding } from "@/lib/host";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

export const DISCONNECT_FAILED = "Couldn't disconnect. Try again.";

interface DirectConnectorScope {
  readonly environmentId: string;
  readonly viewCurrent: () => boolean;
}

type DirectConnectorAction = DirectConnectorScope & {
  readonly actionSnapshot: ConnectorServiceActionSnapshot;
  /**
   * The rendered combined read `actionSnapshot` was taken from, captured in
   * the render that produced it. A refused write spends that answer, and only
   * that answer may be retired when the reload leaves it in place.
   */
  readonly read: ConnectorServicesFencedRead | null;
  readonly catalogueId: Exclude<DirectDisconnectCatalogue, "github">;
};

function actionStillCurrent(
  action: DirectConnectorScope,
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
  await queries.cancelQueries({ queryKey: BOT_CONNECTOR_SETTINGS });
  await queries.invalidateQueries({ queryKey: BOT_CONNECTOR_SETTINGS });
}

/** Starts the same reads again without waiting for what they answer. */
export async function startBotConnectorReread(
  queries: QueryClient,
): Promise<void> {
  await queries.cancelQueries({ queryKey: BOT_CONNECTOR_SETTINGS });
  void queries.invalidateQueries({ queryKey: BOT_CONNECTOR_SETTINGS });
}

export function useDirectConnectorDisconnect() {
  const queries = useQueryClient();
  const press = useCloudSavePress();

  const viewerId = useCloudChatViewerId();
  const auth = useHostBinding()?.auth ?? null;
  return usePressCapturedMutation<
    string | null,
    Error,
    DirectConnectorAction,
    PressedCloudSave
  >(() => press(null), {
    mutationFn: (action, pressed) =>
      onPressedSignIn(
        pressed,
        "connector.install",
        DISCONNECT_FAILED,
        async (cloud) => {
          if (cloud === null) {
            throw new UnsentDirectWriteError(DISCONNECT_FAILED);
          }
          if (!actionStillCurrent(action, cloud, viewerId, auth))
            throw new UnsentDirectWriteError(DISCONNECT_FAILED);
          const uninstallUrl = await disconnectConfigurationConnectorService(
            cloud,
            action.environmentId,
            action.catalogueId,
            action.actionSnapshot,
          );
          if (!actionStillCurrent(action, cloud, viewerId, auth))
            throw new EnvironmentCloudError("no_response", DISCONNECT_FAILED);
          return uninstallUrl;
        },
      ),
    onSuccess: async () => {
      await invalidateBotConnectorSettings(queries);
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
  });
}

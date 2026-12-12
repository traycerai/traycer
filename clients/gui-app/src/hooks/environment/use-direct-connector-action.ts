import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  disconnectConfigurationConnectorService,
  listConfigurationConnectors,
  startConfigurationConnectorInstall,
} from "@traycer-clients/shared/environment/configuration-connectors";
import type { ConnectorServiceActionSnapshot } from "@traycer/protocol/environment/connector-installs";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  connectorServiceConnected,
  connectorServicesScopeKey,
} from "@/hooks/environment/use-connector-services";
import {
  onPressedSignIn,
  useCloudSavePress,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useHostBinding } from "@/lib/host";
import { useOpenLink } from "@/lib/links/open-link";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/** Sentry's start waits for its start union and server to land together. */
type DirectStartProvider = "slack";
type DirectDisconnectCatalogue = "slack" | "sentry" | "github";

const CONNECT_FAILED = "Couldn't connect. Try again.";
const DISCONNECT_FAILED = "Couldn't disconnect. Try again.";

interface DirectConnectorScope {
  readonly environmentId: string;
  readonly viewCurrent: () => boolean;
}

type DirectConnectorAction = DirectConnectorScope & {
  readonly actionSnapshot: ConnectorServiceActionSnapshot;
} & (
    | { readonly kind: "start"; readonly provider: DirectStartProvider }
    | {
        readonly kind: "disconnect";
        readonly catalogueId: DirectDisconnectCatalogue;
      }
  );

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

function actionFailureLine(action: DirectConnectorAction): string {
  return action.kind === "disconnect" ? DISCONNECT_FAILED : CONNECT_FAILED;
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

/**
 * A browser return counts only when that catalogue's row now reads connected
 * on the same sign-in. Opening the page alone is not a connect.
 */
export async function returnedServiceConnected(
  cloud: EnvironmentCloud,
  environmentId: string,
  catalogueId: string,
  current: () => boolean,
): Promise<boolean> {
  if (!current() || !cloud.onOriginSignIn()) return false;
  let listed;
  try {
    listed = await listConfigurationConnectors(cloud, environmentId);
  } catch {
    return false;
  }
  if (!current() || !cloud.onOriginSignIn()) return false;
  const row = listed.connectors.find(
    (item) => item.catalogueId === catalogueId,
  );
  return row !== undefined && connectorServiceConnected(row);
}

type DirectConnectorResult =
  | { readonly url: string }
  | { readonly kind: "disconnected" };

async function runDirectConnectorAction(
  cloud: EnvironmentCloud,
  action: DirectConnectorAction,
  current: () => boolean,
  openLink: (url: string, purpose: "auth", target: null) => Promise<void>,
): Promise<DirectConnectorResult> {
  const failed = actionFailureLine(action);
  if (!current()) {
    throw new EnvironmentCloudError("no_response", failed);
  }
  if (action.kind === "disconnect") {
    await disconnectConfigurationConnectorService(
      cloud,
      action.environmentId,
      action.catalogueId,
      action.actionSnapshot,
    );
    if (!current()) {
      throw new EnvironmentCloudError("no_response", failed);
    }
    return { kind: "disconnected" };
  }
  const answer = await startConfigurationConnectorInstall(
    cloud,
    action.environmentId,
    action.provider,
    action.actionSnapshot,
  );
  if (!current()) {
    throw new EnvironmentCloudError("no_response", failed);
  }
  await openLink(answer.url, "auth", null);
  return answer;
}

/** Start Slack or Sentry, or remove one service's owned parts, on the sign-in that pressed it. */
export function useDirectConnectorAction() {
  const queries = useQueryClient();
  const press = useCloudSavePress();
  const openLink = useOpenLink();
  const viewerId = useCloudChatViewerId();
  const auth = useHostBinding()?.auth ?? null;
  return usePressCapturedMutation<
    DirectConnectorResult,
    Error,
    DirectConnectorAction,
    PressedCloudSave
  >(() => press(null), {
    mutationFn: (action, pressed) =>
      onPressedSignIn(
        pressed,
        "connector.install",
        actionFailureLine(action),
        async (cloud) => {
          if (cloud === null) {
            throw new EnvironmentCloudError(
              "no_response",
              actionFailureLine(action),
            );
          }
          return runDirectConnectorAction(
            cloud,
            action,
            () => actionStillCurrent(action, cloud, viewerId, auth),
            openLink,
          );
        },
      ),
    onSuccess: async (result) => {
      if ("url" in result) return;
      await invalidateBotConnectorSettings(queries);
    },
    onSettled: async (_result, _error, action) => {
      invalidateConfigurationReads(queries, action.environmentId, [
        "environment.configuration.mcpServers.list",
        "environment.configuration.items",
      ]);
      await queries.invalidateQueries({
        queryKey: connectorServicesScopeKey(action.environmentId, viewerId),
      });
    },
  });
}

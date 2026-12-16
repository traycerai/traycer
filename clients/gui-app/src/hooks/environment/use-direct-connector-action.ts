import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  disconnectConfigurationConnectorService,
  listConfigurationConnectors,
  startConfigurationConnectorInstall,
  type DirectStartProvider,
  type DirectDisconnectCatalogue,
} from "@traycer-clients/shared/environment/configuration-connectors";
import type {
  ConnectorServiceActionSnapshot,
  EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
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
import { useOpenLink } from "@/lib/links/open-link";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * What a service still owes once the part a hand-off wrote reads connected.
 * A further direct provider is a variant beside this one, and every consumer
 * is exhaustive over the union, so adding it is a type-checked change.
 */
export type ConnectorOwedStep =
  | { readonly kind: "github-team" }
  | { readonly kind: "direct-start"; readonly provider: DirectStartProvider };

/**
 * One browser hand-off: which part of the service was written, the tools
 * server that write connected, what the service still owes, and the press's
 * own lifetime - its sign-in, its view, and for a card its committed
 * proposal. The rendered answer the write was fenced to is deliberately not
 * part of it: what follows a return fences against a freshly read row.
 */
export interface ConnectorHandoff {
  readonly catalogueId: string;
  readonly part: "tools" | "events";
  readonly serverId: string | null;
  readonly owed: ConnectorOwedStep | null;
  readonly lifetime: () => boolean;
}

const CONNECT_FAILED = "Couldn't connect. Try again.";
const DISCONNECT_FAILED = "Couldn't disconnect. Try again.";

interface DirectConnectorScope {
  readonly environmentId: string;
  readonly viewCurrent: () => boolean;
}

export type DirectConnectorAction = DirectConnectorScope & {
  readonly actionSnapshot: ConnectorServiceActionSnapshot;
  /**
   * The rendered combined read `actionSnapshot` was taken from, captured in
   * the render that produced it. A refused write spends that answer, and only
   * that answer may be retired when the reload leaves it in place.
   */
  readonly read: ConnectorServicesFencedRead | null;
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

/** The part a hand-off wrote, read back from a freshly read row. */
function handoffPartConnected(
  handoff: ConnectorHandoff,
  row: EnvironmentConnectorSummary,
): boolean {
  if (handoff.part === "events") {
    return row.events !== null && row.events.status === "connected";
  }
  return (
    row.tools !== null &&
    row.tools.status === "connected" &&
    (handoff.serverId === null || row.tools.serverId === handoff.serverId)
  );
}

/**
 * What one read on a browser return says about the part the hand-off wrote:
 * it connected, the row moved off the server that write was for, or neither
 * yet. "moved" is terminal for the hand-off - its write can no longer be the
 * one that connects this part - while "pending" is the ordinary answer before
 * the vendor page is finished and leaves the watch in place.
 */
export type HandoffReturn =
  | { readonly kind: "connected"; readonly row: EnvironmentConnectorSummary }
  | { readonly kind: "moved" }
  | { readonly kind: "pending" };

const HANDOFF_PENDING: HandoffReturn = { kind: "pending" };

/** The row's tools part now names a different server than this write connected. */
function handoffServerMoved(
  handoff: ConnectorHandoff,
  row: EnvironmentConnectorSummary,
): boolean {
  if (handoff.part !== "tools" || handoff.serverId === null) return false;
  const tools = row.tools;
  return (
    tools !== null &&
    tools.serverId !== null &&
    tools.serverId !== handoff.serverId
  );
}

/**
 * A browser return counts only when the part this hand-off wrote now reads
 * connected on the same sign-in, and for a tools part only while the row
 * still selects the server that write connected. Opening the page alone is
 * not a connect, and a service that still owes a step is not connected as a
 * whole, so the whole-service test would never pass for it.
 *
 * A connected answer carries the row it read, which is the only snapshot a
 * step owed after this return may fence against. A moved answer is reported
 * apart from an ordinary early one, so a selection that moves while the page
 * is open ends the watch instead of leaving it to be revived by a later read
 * that finds the first server connected again.
 */
export async function readHandoffReturn(
  cloud: EnvironmentCloud,
  environmentId: string,
  handoff: ConnectorHandoff,
  current: () => boolean,
): Promise<HandoffReturn> {
  if (!current() || !cloud.onOriginSignIn()) return HANDOFF_PENDING;
  let listed;
  try {
    listed = await listConfigurationConnectors(cloud, environmentId);
  } catch {
    return HANDOFF_PENDING;
  }
  if (!current() || !cloud.onOriginSignIn()) return HANDOFF_PENDING;
  const row = listed.connectors.find(
    (item) => item.catalogueId === handoff.catalogueId,
  );
  if (row === undefined) return HANDOFF_PENDING;
  if (handoffServerMoved(handoff, row)) return { kind: "moved" };
  if (!handoffPartConnected(handoff, row)) return HANDOFF_PENDING;
  return { kind: "connected", row };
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
    throw new UnsentDirectWriteError(failed);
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

/** Start or remove a service on the sign-in that pressed it. */
export function useDirectConnectorAction(
  onStartRefusal: (error: unknown, origin: EnvironmentCloud) => void,
) {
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
            throw new UnsentDirectWriteError(actionFailureLine(action));
          }
          try {
            return await runDirectConnectorAction(
              cloud,
              action,
              () => actionStillCurrent(action, cloud, viewerId, auth),
              openLink,
            );
          } catch (error) {
            if (
              action.kind === "start" &&
              !(error instanceof UnsentDirectWriteError)
            )
              onStartRefusal(error, cloud);
            throw error;
          }
        },
      ),
    onSuccess: async (result) => {
      if ("url" in result) return;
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

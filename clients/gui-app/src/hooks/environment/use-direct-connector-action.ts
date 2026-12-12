import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  disconnectConfigurationConnectorService,
  listConfigurationConnectors,
  startConfigurationConnectorInstall,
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
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import {
  attemptCurrent,
  endConnectorAttempt,
  type ConnectorAttemptSubject,
  type ConnectorAttemptToken,
} from "@/hooks/environment/connector-attempt-owner";
import {
  onPressedSignIn,
  useCloudSavePress,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import {
  convergeAfterCommit,
  environmentReadMatches,
  invalidateConfigurationReads,
} from "@/hooks/environment/environment-host-list-key";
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

export type DirectConnectorAction = DirectConnectorScope & {
  readonly actionSnapshot: ConnectorServiceActionSnapshot;
  /**
   * The attempt this write belongs to. The owner holds the rendered answer
   * `actionSnapshot` was taken from, so the settle ends the attempt and lets
   * the owner decide what happens to that answer rather than carrying it.
   */
  readonly token: ConnectorAttemptToken;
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

/** The part an attempt wrote, read back from a freshly read row. */
function attemptPartConnected(
  subject: ConnectorAttemptSubject,
  row: EnvironmentConnectorSummary,
): boolean {
  if (subject.part === "events") {
    return row.events !== null && row.events.status === "connected";
  }
  return (
    row.tools !== null &&
    row.tools.status === "connected" &&
    (subject.serverId === null || row.tools.serverId === subject.serverId)
  );
}

/**
 * What one read on a browser return says about the part the attempt wrote: it
 * connected, the row it was for is not this attempt's to connect any more, or
 * neither yet. "moved" is terminal - the attempt's write can no longer be the
 * one that connects this part - while "pending" is the ordinary answer before
 * the vendor page is finished and leaves the watch in place.
 */
export type HandoffReturn =
  | { readonly kind: "connected"; readonly row: EnvironmentConnectorSummary }
  | { readonly kind: "moved" }
  | { readonly kind: "pending" };

const HANDOFF_PENDING: HandoffReturn = { kind: "pending" };
const HANDOFF_MOVED: HandoffReturn = { kind: "moved" };

/**
 * Whether this read is the list's own answer that the attempt's write is not
 * the one that connects its part: the row selects another tools server, it
 * selects none at all, or it offers no tools part. Each is authoritative, so
 * reading any of them as an ordinary early return is what leaves a watch alive
 * to be revived by a later read that finds the first server connected again.
 */
function attemptRowMoved(
  subject: ConnectorAttemptSubject,
  row: EnvironmentConnectorSummary,
): boolean {
  if (subject.part !== "tools" || subject.serverId === null) return false;
  const tools = row.tools;
  return tools === null || tools.serverId !== subject.serverId;
}

/**
 * A browser return counts only when the part this attempt wrote now reads
 * connected on the same sign-in, and for a tools part only while the row
 * still selects the server that write connected. Opening the page alone is
 * not a connect, and a service that still owes a step is not connected as a
 * whole, so the whole-service test would never pass for it.
 *
 * A connected answer carries the row it read, which is the only snapshot a
 * step owed after this return may fence against. A read that cannot be used -
 * the lifetime ended, the list was unreadable - is pending, so the watch
 * waits for one that can.
 */
export async function readAttemptReturn(
  cloud: EnvironmentCloud,
  subject: ConnectorAttemptSubject,
  current: () => boolean,
): Promise<HandoffReturn> {
  if (!current() || !cloud.onOriginSignIn()) return HANDOFF_PENDING;
  let listed;
  try {
    listed = await listConfigurationConnectors(cloud, subject.environmentId);
  } catch {
    return HANDOFF_PENDING;
  }
  if (!current() || !cloud.onOriginSignIn()) return HANDOFF_PENDING;
  const row = listed.connectors.find(
    (item) => item.catalogueId === subject.catalogueId,
  );
  // A service the list no longer offers ends the attempt like a moved row:
  // the part this write was for is not there to be connected.
  if (row === undefined) return HANDOFF_MOVED;
  if (attemptRowMoved(subject, row)) return HANDOFF_MOVED;
  if (!attemptPartConnected(subject, row)) return HANDOFF_PENDING;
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
            throw new UnsentDirectWriteError(actionFailureLine(action));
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
    onSettled: async (_result, error, action) => {
      const reached = !(error instanceof UnsentDirectWriteError);
      const owned = attemptCurrent(action.token);
      const combined = {
        queryKey: connectorServicesScopeKey(action.environmentId, viewerId),
      };
      if (reached) {
        // The reads this write moved converge after the commit, whoever holds
        // the row by now. A press a later one replaced pulls no account-wide
        // read behind them.
        await convergeAfterCommit(queries, {
          predicate: (query) =>
            environmentReadMatches(query.queryKey, action.environmentId, [
              "environment.configuration.mcpServers.list",
              "environment.configuration.items",
            ]),
        });
        await convergeAfterCommit(queries, combined);
        if (owned) {
          invalidateConfigurationReads(queries, action.environmentId, [
            "environment.configuration.mcpServers.list",
            "environment.configuration.items",
          ]);
        }
      } else if (owned) {
        await queries.invalidateQueries(combined);
      }
      // A request that left spends the snapshot it carried; a press that
      // stopped before its request left spends nothing, and one whose row a
      // later press took has nothing of that row's to spend. The owner
      // disarms the attempt either way, and retires the answer a spent one
      // was fenced to when the reload above left it in place.
      await endConnectorAttempt(
        action.token,
        error !== null && reached && attemptCurrent(action.token)
          ? "refused"
          : "released",
      );
    },
  });
}

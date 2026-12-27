import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  changeTeamsConnection,
  readTeamsConnection,
} from "@traycer-clients/shared/environment/configuration-teams-connection";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  TeamsConnection,
  TeamsConnectionAction,
} from "@traycer/protocol/environment/connector-teams-app";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import {
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentCloud,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { clearTeamsAdding } from "@/stores/task-bots/teams-adding-store";

const TEAMS_CHANGE_FAILED = "Couldn't change Teams. Try again.";
/** How often a page that shows somebody else's open answer asks for it. */
const ANSWER_POLL_MS = 60_000;

/** Under the connector list's key, so whatever reads that list again reads this too. */
export function teamsConnectionKey(
  environmentId: string | null,
  viewerId: string,
) {
  return [
    ...connectorServicesScopeKey(environmentId ?? "", viewerId),
    "teams-connection",
  ] as const;
}

/** Somebody outside Traycer decides what comes next. */
function awaitsAnswer(connection: TeamsConnection | undefined): boolean {
  switch (connection?.state) {
    case "asked":
    case "sign_in":
      return true;
    case "connected":
      return connection.fullAsked !== null || connection.signIn !== null;
    case undefined:
    case "unavailable":
    case "not_connected":
      return false;
  }
}

/**
 * An environment's connection for bots' own Teams apps. `unavailable`:
 * Traycer's Teams app maker is not set up on this server.
 */
export function useTeamsConnectionQuery(
  environmentId: string | null,
): UseQueryResult<TeamsConnection> {
  const source = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  return useQuery(
    // `source` is the sign-in of the viewer the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: teamsConnectionKey(environmentId, viewerId),
      meta: signInReadMeta(viewerId, null),
      retry: false,
      enabled:
        source !== null &&
        environmentId !== null &&
        viewerId.length > 0 &&
        authorized,
      refetchOnWindowFocus: (query) =>
        awaitsAnswer(query.state.data) ? "always" : false,
      refetchInterval: (query) =>
        awaitsAnswer(query.state.data) ? ANSWER_POLL_MS : false,
      queryFn: () => {
        if (source === null || environmentId === null)
          throw new EnvironmentCloudError("no_response", "No sign-in");
        return readTeamsConnection(source(), environmentId);
      },
    }),
  );
}

interface TeamsConnectionChange {
  readonly environmentId: string;
  readonly change: TeamsConnectionAction;
}

/**
 * Makes a link for a Global administrator, or ends what waits. `mayWrite` is
 * asked again just before the request leaves.
 */
export function useTeamsConnectionChange(
  mayWrite: () => boolean,
): UseMutationResult<TeamsConnection, Error, TeamsConnectionChange> {
  const queries = useQueryClient();
  const press = useCloudSavePress();
  const viewerId = useCloudChatViewerId();
  return usePressCapturedMutation<
    TeamsConnection,
    Error,
    TeamsConnectionChange,
    PressedCloudSave
  >(() => press(null), {
    mutationFn: ({ environmentId, change }, pressed) =>
      onPressedSignIn(
        pressed,
        "connector.install",
        TEAMS_CHANGE_FAILED,
        async (cloud) => {
          if (cloud === null || !mayWrite())
            throw new EnvironmentCloudError("no_response", TEAMS_CHANGE_FAILED);
          return changeTeamsConnection(cloud, environmentId, change);
        },
      ),
    onSuccess: async (connection, { environmentId, change }) => {
      if (change.action === "cancel") clearTeamsAdding(environmentId);
      const key = teamsConnectionKey(environmentId, viewerId);
      // A read sent before the change would put the old answer back.
      await queries.cancelQueries({ queryKey: key });
      queries.setQueryData(key, connection);
    },
    // A change whose answer was lost may still have landed. The failure is
    // shown without waiting for these rereads.
    onSettled: (_connection, _error, { environmentId }) => {
      void queries.invalidateQueries({
        queryKey: connectorServicesScopeKey(environmentId, viewerId),
      });
      void invalidateBotConnectorSettings(queries);
    },
  });
}

import type { CommandStart } from "@traycer/protocol/environment/custom-connector-form-body";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { isResponseTimeoutMessage } from "@traycer-clients/shared/host-transport/transport-config";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { useHandOverFromClient } from "@/hooks/environment/use-environment-cloud";
import { mapProvidersListToMcpDiscover } from "@/hooks/providers/native-response-map";
import type { HostRpcRegistry } from "@/lib/host";
import {
  nativeMcpDiscoverParams,
  nativeMcpListParams,
} from "@/lib/query-keys/providers-native-query-keys";
import { commandStart, isServer } from "./connector-reach";
import { providersUsing, useMcpProviders } from "./mcp-servers-model";
import { connectorFailurePrefix } from "./use-connector-failure-prefix";

/** `from` names the computer whose own answer `start` is, where it is another. */
export interface CommandAnswer {
  readonly start: CommandStart | null;
  readonly from: string;
}

const NOT_CHECKED: CommandAnswer = { start: { kind: "not-checked" }, from: "" };

/**
 * Answers how a saved command starts, or null for one that can't be started.
 * `readServer` reads the connector as it was saved, null once it is another. It
 * is read again after the answer, which names the program but not what it runs.
 * Nothing more is asked once `isCancelled`, or after `deadline`.
 */
export type StartCommand = (
  environmentId: string,
  readServer: () => Promise<ConfigurationConnectorServer | null>,
  isCancelled: () => boolean,
  deadline: number,
) => Promise<CommandAnswer>;

async function until(
  deadline: number,
  answer: Promise<CommandAnswer>,
): Promise<CommandAnswer> {
  const limit = Promise.withResolvers<CommandAnswer>();
  const timer = window.setTimeout(
    () => limit.resolve(NOT_CHECKED),
    deadline - Date.now(),
  );
  try {
    return await Promise.race([answer, limit.promise]);
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Asks for the server's tools. The computer waits longer for them than the app
 * waits for one answer, so a question that ran out of time is asked again and
 * joins the start that is under way.
 */
async function discover(
  client: HostClient<HostRpcRegistry>,
  server: Omit<Parameters<typeof nativeMcpDiscoverParams>[0], "forceRefresh">,
  isOver: () => boolean,
): Promise<ProviderMcpServer | null> {
  let forceRefresh = true;
  while (!isOver()) {
    try {
      const response = await client.request(
        "providers.list",
        nativeMcpDiscoverParams({ ...server, forceRefresh }),
      );
      return mapProvidersListToMcpDiscover({ response }).server;
    } catch (error) {
      if (!(error instanceof Error) || !isResponseTimeoutMessage(error.message))
        throw error;
      forceRefresh = false;
    }
  }
  return null;
}

export function useCommandStart(): StartCommand {
  const { client } = useTeamViewingHost();
  const { known } = useMcpProviders();
  const handOver = useHandOverFromClient();
  const start: StartCommand = async (
    environmentId,
    readServer,
    isCancelled,
    deadline,
  ) => {
    const isOver = () => isCancelled() || Date.now() >= deadline;
    const server = await readServer();
    if (server === null || server.item === null || isOver()) return NOT_CHECKED;
    // Antigravity's list answers for its own accounts only.
    const providerId = providersUsing(server, known).find(
      (id) => id !== "antigravity",
    );
    if (client === null || providerId === undefined) return NOT_CHECKED;
    const list = { providerId, scope: "global", workspaceRoot: null } as const;
    if (!(await handOver(client, environmentId)) || isOver())
      return NOT_CHECKED;
    // A computer answers only about a server its last list named.
    await client.request("providers.list", nativeMcpListParams(list));
    const from = connectorFailurePrefix(client.getActiveHost());
    const answered = await discover(
      client,
      { ...list, serverName: server.item.key },
      isOver,
    );
    if (answered === null || isOver()) return NOT_CHECKED;
    const now = await readServer();
    // Another one under this name, such as an earlier version of it, says nothing.
    return now?.item?.revision === server.item.revision &&
      isServer(answered, server) &&
      !isOver()
      ? { start: commandStart(answered), from }
      : NOT_CHECKED;
  };
  return (environmentId, readServer, isCancelled, deadline) =>
    until(
      deadline,
      start(environmentId, readServer, isCancelled, deadline).catch(
        () => NOT_CHECKED,
      ),
    );
}

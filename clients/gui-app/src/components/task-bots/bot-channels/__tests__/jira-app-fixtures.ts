/** A bot of the fake connector server in Jira, by its own name or not. */
import type { ConnectorMentionChoice } from "@traycer/protocol/environment/connector-mentions";
import { JIRA_APP_KEY, JiraAppWorld } from "@/__tests__/browser/jira-app-world";
import {
  GITLAB_DESCRIPTOR,
  binding,
  createServer,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

/** The bot `BOT` names, in the world's own list. */
export const NAME = "Triage";
/** The installation of today's shared connection. */
export const SHARED_INSTALL = "J1";

export function worldAt(state: string): JiraAppWorld {
  const world = new JiraAppWorld();
  world.move(NAME, state);
  return world;
}

export function serverFor(world: JiraAppWorld): Server {
  return createServer({
    channels: [],
    jiraApp: (request) => world.answer(request),
  });
}

/** Has the triggers and the mentions reads list Jira, through `installKey`. */
export function listJira(
  server: Server,
  installKey: string,
  choice: Pick<ConnectorMentionChoice, "state" | "scopes">,
): void {
  server.state.descriptors = [
    {
      ...GITLAB_DESCRIPTOR,
      provider: "jira",
      installs: [{ installKey, accountDisplayName: "Acme" }],
    },
  ];
  server.state.mentions = [{ provider: "jira", ...choice }];
}

/** Today's Jira connection, which the bot answers through. */
export function sharedConnection(server: Server, answering: boolean): void {
  listJira(server, SHARED_INSTALL, {
    state: answering ? "everywhere" : "removed",
    scopes: [],
  });
}

/** A trigger of the bot, on its own app in Jira unless `over` says other. */
export function jiraTrigger(
  id: string,
  scopeKey: string,
  kinds: readonly string[],
  over: Partial<{
    paused: boolean;
    installKey: string;
    receiverChatId: string;
  }>,
) {
  return {
    ...binding(
      id,
      scopeKey,
      kinds.map((kind) => ({ kind, parameters: {} })),
    ),
    provider: "jira" as const,
    installKey: JIRA_APP_KEY,
    ...over,
  };
}

import { ConnectorListWorld, ENVIRONMENT_ID } from "./connector-list-world";
import { ConnectorPageRunner } from "./connector-page-runner";
import {
  NO_KEPT_ATTEMPTS,
  withConnectorReturns,
} from "./connector-return-runner";

/**
 * The desktop runner a real Connect of GitLab runs on: nothing is connected
 * yet, and the bot's computer is `hostId`.
 */
export function gitlabConnectRunner(hostId: string): ConnectorPageRunner {
  const world = new ConnectorListWorld();
  return withConnectorReturns(
    new ConnectorPageRunner({
      localHost: {
        hostId,
        websocketUrl: "ws://127.0.0.1:9/task-panel-bot-row",
        version: "2.0.0",
        pid: 1,
        systemHostName: "fixture.local",
        displayName: "Sam's Mac",
        availability: "available",
      },
      environments: [
        {
          environmentId: ENVIRONMENT_ID,
          ownerKind: "user",
          ownerId: "bot-row-owner",
          roomId: "room-a",
          label: "Personal",
          effectiveRole: "owner",
          kind: "personal",
          hostCount: 1,
          providerHandle: null,
        },
      ],
      onRequest: (request) => world.respond(request),
      answerBots: () => Promise.resolve({ kind: "unavailable" }),
    }),
    NO_KEPT_ATTEMPTS,
  ).runner;
}

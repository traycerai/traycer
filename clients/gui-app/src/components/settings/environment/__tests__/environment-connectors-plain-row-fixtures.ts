import { emptyConnectorUsage } from "@/__tests__/empty-connector-usage";
import { within } from "@testing-library/react";
import { expect } from "vitest";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  TOOLS_ACTION_SNAPSHOT,
} from "./environment-connectors-support";
import {
  SLACK_OWNERSHIP_GENERATION,
  SLACK_INSTALL_KEY,
  catalogueEntryById,
  connectedOAuthAuthnServer,
  mountEnvPage,
  serverDeclaration,
  slackServiceRow,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  offeredBy,
  waitForOffer,
} from "./connector-list-test-support";
import { TEAM_TEST_VIEWER } from "./team-configuration-test-support";
import type { BotConnectorSettingsClient } from "@/hooks/bot-connectors/bot-connector-settings-client";

export const SLACK_DISCONNECT_PATH = `${CONNECTOR_SERVICES_PATH}/slack/disconnect`;

/** A server signed in with a pasted token: no browser sign-in to end. */
export function pastedTokenServer(
  declaration: EnvironmentMcpServerDeclaration,
) {
  return {
    ...startedOAuthAuthnServer(declaration),
    status: "CONNECTED",
    authType: "PAT" as const,
    credentials: {
      pat: { present: true, secretId: null },
      customHeaders: { present: false, secretId: null },
      oauth: { present: false },
    },
  };
}

/** A service whose tools server is `serverId`, with its read stamp. */
export function connectedToolsService(catalogueId: string, serverId: string) {
  return {
    catalogueId,
    tools: { status: "connected", serverId },
    events: null,
    actionSnapshot: {
      tools: { serverId, updatedAt: "2026-12-12T08:30:00.000Z" },
      install: null,
    },
  };
}

export const PAGERDUTY_DISCONNECT_PATH = `${CONNECTOR_SERVICES_PATH}/pagerduty/disconnect`;

export const DISCORD_DISCONNECT_PATH = `${CONNECTOR_SERVICES_PATH}/discord/disconnect`;

export const EVENTS_INSTALL_KEY = "55555555-5555-4555-8555-555555555555";

/** A service with events connected through one install of its own. */
export function connectedEvents(
  provider: "pagerduty" | "discord" | "teams",
): Pick<EnvironmentConnectorSummary, "events" | "actionSnapshot"> {
  return {
    events: {
      status: "connected",
      installs: [
        {
          id: EVENTS_INSTALL_KEY,
          environmentId: "env-a",
          provider,
          vendorAccountId: "vendor-1",
          vendorAccountLabel: null,
          botAddress: null,
          status: "connected",
          statusReason: null,
        },
      ],
    },
    actionSnapshot: {
      tools: null,
      install: {
        installKey: EVENTS_INSTALL_KEY,
        ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
        credentialRevision: 1,
      },
    },
  };
}

/** A catalogue service with nothing connected and no server. */
export function disconnectedService(
  catalogueId: string,
): EnvironmentConnectorSummary {
  return {
    catalogueId,
    tools: { status: "disconnected", serverId: null },
    events: null,
    actionSnapshot: EMPTY_ACTION_SNAPSHOT,
  };
}

/** PagerDuty with connected events and a pasted token, until the whole service is disconnected. */
export function mountPastedPagerDuty(options: {
  readonly serverName: string;
  /** Whether the row names the tools server, or only its action stamp does. */
  readonly toolsNamed: boolean;
  readonly answered: Promise<void>;
}) {
  const entry = catalogueEntryById("pagerduty");
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    options.serverName,
    entry.url,
    { key: options.serverName, revision: 1, toolToggles: {}, offFor: [] },
  );
  const stamped = connectedToolsService("pagerduty", SELECTED_TOOLS_SERVER_ID);
  const { events, actionSnapshot } = connectedEvents("pagerduty");
  const service = {
    catalogueId: "pagerduty",
    tools: options.toolsNamed ? stamped.tools : null,
    events,
    actionSnapshot: {
      tools: stamped.actionSnapshot.tools,
      install: actionSnapshot.install,
    },
  };
  let disconnected = false;
  const harness = mountEnvPage({
    servers: () => (disconnected ? [] : [declaration]),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: disconnected ? [] : [pastedTokenServer(declaration)],
    }),
    services: () => ({
      connectors: [disconnected ? disconnectedService("pagerduty") : service],
    }),
  });
  harness.cloudResponses.set(`POST ${PAGERDUTY_DISCONNECT_PATH}`, async () => {
    await options.answered;
    disconnected = true;
    return { status: 200, text: JSON.stringify({ status: "disconnected" }) };
  });
  return { harness, service };
}

/** Slack's tools and events, or Notion's tools alone, signed in through the browser. */
export function mountBrowserSignIn(
  id: "slack" | "notion",
  answered: Promise<void>,
) {
  const entry = catalogueEntryById(id);
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    id,
    entry.url,
    { key: id, revision: 1, toolToggles: {}, offFor: [] },
  );
  const connectedService =
    id === "slack"
      ? {
          ...slackServiceRow(SELECTED_TOOLS_SERVER_ID, true),
          tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
        }
      : connectedToolsService(id, SELECTED_TOOLS_SERVER_ID);
  let disconnected = false;
  const harness = mountEnvPage({
    servers: () => [declaration],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: [
        disconnected
          ? startedOAuthAuthnServer(declaration)
          : connectedOAuthAuthnServer(declaration),
      ],
    }),
    services: () => ({
      connectors: [
        disconnected
          ? {
              ...connectedService,
              tools: {
                status: "disconnected",
                serverId: SELECTED_TOOLS_SERVER_ID,
              },
              events:
                id === "slack"
                  ? { status: "disconnected", installs: [] }
                  : null,
              actionSnapshot: TOOLS_ACTION_SNAPSHOT,
            }
          : connectedService,
      ],
    }),
  });
  const route =
    id === "slack"
      ? SLACK_DISCONNECT_PATH
      : `${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}/disconnect`;
  harness.cloudResponses.set(`POST ${route}`, async () => {
    await answered;
    disconnected = true;
    return {
      status: 200,
      text: JSON.stringify(
        id === "slack"
          ? { status: "disconnected" }
          : { server: startedOAuthAuthnServer(declaration) },
      ),
    };
  });
  return harness;
}

/** Discord, which has events and no tools server. */
export function mountDiscord(answered: Promise<void>) {
  let disconnected = false;
  const harness = mountEnvPage({
    servers: () => [],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [] }),
    services: () => ({
      connectors: [
        {
          catalogueId: "discord",
          tools: null,
          ...(disconnected
            ? {
                events: { status: "disconnected", installs: [] },
                actionSnapshot: EMPTY_ACTION_SNAPSHOT,
              }
            : connectedEvents("discord")),
        },
      ],
    }),
  });
  harness.cloudResponses.set(`POST ${DISCORD_DISCONNECT_PATH}`, async () => {
    await answered;
    disconnected = true;
    return { status: 200, text: JSON.stringify({ status: "disconnected" }) };
  });
  return harness;
}

export function buttonIn(row: string, name: string): HTMLElement {
  return within(connectorNamed(row)).getByRole("button", { name });
}

/** The row's "⋯". */
export function moreOf(row: string): HTMLElement {
  return buttonIn(row, `More for ${row}`);
}

/** The "⋯" entry names the team the row disconnects. */
export function disconnectEntry(_row: string): string {
  return "Disconnect for Acme";
}

export async function offersDisconnect(row: string): Promise<void> {
  await waitForOffer(() =>
    expect(offeredBy(connectorNamed(row))).toContain(disconnectEntry(row)),
  );
}

export const BUILD_BOT = {
  taskId: "build-task",
  botOwnerKey: "build-owner",
  botChatId: "build-chat",
  title: "Build bot",
};
export const RELEASE_BOT = {
  taskId: "release-task",
  botOwnerKey: "release-owner",
  botChatId: "release-chat",
  title: "Release bot",
};

/** `bots` on the one install of `provider` that the fixtures here connect. */
export function usageOf(
  provider: "discord" | "pagerduty" | "github" | "sentry",
  bots: readonly ConnectorUsageBot[],
): ConnectorUsageResponse {
  return {
    environmentId: "env-a",
    installs: [
      {
        provider,
        installKey:
          provider === "sentry" ? SLACK_INSTALL_KEY : EVENTS_INSTALL_KEY,
        ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
        complete: true,
        total: bots.length,
        bots: [...bots],
      },
    ],
  };
}

/** Answers `usage.list` with what `read` says now; null fails the read. */
export function usageClient(
  read: () => ConnectorUsageResponse | null,
): BotConnectorSettingsClient {
  const signIn = { identity: TEAM_TEST_VIEWER, session: 1, credential: 1 };
  return {
    signIn: () => signIn,
    subscribe: () => () => undefined,
    send: (request) => {
      // No Discord server, so that its row has nothing to say.
      if (request.op === "discord.servers")
        return Promise.resolve({
          kind: "ok",
          answer: { op: "discord.servers", discord: null },
        });
      if (request.op !== "usage.list")
        return Promise.resolve({ kind: "not_found" });
      if (request.part === "github")
        return emptyConnectorUsage(request.environmentId);
      const usage = read();
      return Promise.resolve(
        usage === null
          ? { kind: "unavailable" }
          : { kind: "ok", answer: { op: "usage.list", usage } },
      );
    },
  };
}

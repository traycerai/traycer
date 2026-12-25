import type { ReactNode } from "react";
import { render, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorUnnamedBotResponse } from "@traycer/protocol/environment/connector-bot-settings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import {
  EMPTY_ACTION_SNAPSHOT,
  SELECTED_TOOLS_SERVER_ID,
  githubRow,
} from "./environment-connectors-support";
import {
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
  catalogueEntryById,
  connectedOAuthAuthnServer,
  serverDeclaration,
  settled,
} from "./environment-connectors-plain-row-support";
import { negotiateMethods } from "./mcp-skills-test-support";
import {
  TEAM_TEST_VIEWER,
  mountSignedInTeamPage,
  personalPoolSource,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import { connectorNamed, standingOf } from "./connector-list-test-support";

export type Viewer = "personal" | "team" | "team viewer";

export interface LinearState {
  readonly status: "connected" | "awaiting_approval" | "disconnected";
  readonly reason: string | null;
  readonly wait: { readonly expiresAt: string; readonly mine: boolean } | null;
  readonly tools: boolean;
}

export const LATER = "2099-01-01T00:00:00.000Z";

export const CONNECTED: LinearState = {
  status: "connected",
  reason: null,
  wait: null,
  tools: true,
};

export const ADMIN_NEEDED: LinearState = {
  status: "awaiting_approval",
  reason: "linear_admin_needed",
  wait: null,
  tools: false,
};

export type LinearBot = Extract<
  ConnectorUsageResponse["installs"][number],
  { readonly complete: true }
>["bots"][number];

export function linearBot(id: string, title: string): LinearBot {
  return {
    taskId: `task-${id}`,
    botOwnerKey: `owner-${id}`,
    botChatId: `chat-${id}`,
    title,
  };
}

export const INSTALL = {
  installKey: SLACK_INSTALL_KEY,
  ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
  credentialRevision: 1,
};

/** What the server answers with, which a test moves as the real one would. */
export interface LinearWorld {
  /** Null once Linear is connected no longer. */
  state: LinearState | null;
  bots: readonly LinearBot[];
  /** Null is a read that fails. */
  unnamed: ConnectorUnnamedBotResponse | null | "unanswered";
}

function linearService(
  environmentId: string,
  state: LinearState | null,
): EnvironmentConnectorSummary {
  if (state === null)
    return {
      catalogueId: "linear",
      tools: { status: "disconnected", serverId: null },
      events: { status: "disconnected", installs: [] },
      actionSnapshot: EMPTY_ACTION_SNAPSHOT,
    };
  const { status, reason, wait, tools } = state;
  return {
    catalogueId: "linear",
    linear: { workspaceUrlKey: "acme", adminWait: wait },
    tools: tools
      ? { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID }
      : { status: "disconnected", serverId: null },
    events: {
      status,
      installs: [
        {
          id: SLACK_INSTALL_KEY,
          environmentId,
          provider: "linear",
          vendorAccountId: "workspace-1",
          vendorAccountLabel: "Acme",
          botAddress: null,
          status,
          statusReason: reason,
        },
      ],
    },
    actionSnapshot: {
      tools: tools
        ? {
            serverId: SELECTED_TOOLS_SERVER_ID,
            updatedAt: new Date(10).toISOString(),
          }
        : null,
      install: INSTALL,
    },
  };
}

class LinearBotsClient implements BotConnectorSettingsClient {
  private readonly environmentId: string;
  private readonly world: LinearWorld;
  private readonly signInValue: BotConnectorSignIn = {
    identity: TEAM_TEST_VIEWER,
    session: 1,
    credential: 1,
  };

  constructor(environmentId: string, world: LinearWorld) {
    this.environmentId = environmentId;
    this.world = world;
  }

  signIn(): BotConnectorSignIn {
    return this.signInValue;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    const { bots, unnamed } = this.world;
    if (request.op === "unnamed-bot.get") {
      if (unnamed === "unanswered")
        return Promise.withResolvers<never>().promise;
      return Promise.resolve(
        unnamed === null
          ? { kind: "not_found" }
          : { kind: "ok", answer: { op: "unnamed-bot.get", unnamed } },
      );
    }
    if (request.op !== "usage.list")
      return Promise.resolve({ kind: "not_found" });
    const usage: ConnectorUsageResponse = {
      environmentId: this.environmentId,
      installs: [
        {
          provider: "linear",
          installKey: SLACK_INSTALL_KEY,
          ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
          complete: true,
          total: bots.length,
          bots: [...bots],
        },
      ],
    };
    return Promise.resolve({ kind: "ok", answer: { op: "usage.list", usage } });
  }
}

export interface LinearPage {
  readonly harness: TeamPageHarness;
  readonly world: LinearWorld;
  readonly environmentPath: string;
  readonly page: ReactNode;
}

/** The Connectors page over Linear alone, not yet drawn. */
export function prepareLinearPage(
  viewer: Viewer,
  start: LinearWorld,
): LinearPage {
  const world = { ...start };
  const environmentId = viewer === "personal" ? "env-personal" : "env-a";
  const environmentPath = `/api/v3/environments/${environmentId}`;
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    "linear",
    catalogueEntryById("linear").url,
    { key: "linear", revision: 1, toolToggles: {}, offFor: [] },
  );
  const declared = () => (world.state?.tools === true ? [declaration] : []);
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(
    viewer === "personal"
      ? personalPoolSource()
      : poolSource(viewer === "team" ? "editor" : "viewer"),
    {
      ...handlers({ servers: declared, hostServers: [] }),
      "environment.configuration.revision": () => ({ revision: "1" }),
    },
  );
  harness.cloudResponses.set(`GET ${environmentPath}/mcp-servers`, () => ({
    status: 200,
    text: JSON.stringify({
      servers: declared().map((server) => connectedOAuthAuthnServer(server)),
    }),
  }));
  harness.cloudResponses.set(
    `GET ${environmentPath}/connector-services`,
    () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          linearService(environmentId, world.state),
          githubRow([], false),
        ],
      }),
    }),
  );
  return {
    harness,
    world,
    environmentPath,
    page: (
      <BotConnectorSettingsClientContext
        value={new LinearBotsClient(environmentId, world)}
      >
        <EnvironmentMcpServersPage />
      </BotConnectorSettingsClientContext>
    ),
  };
}

/** Draws the page and waits for Linear's row to say `line`. */
export async function mountLinearRow(
  viewer: Viewer,
  start: LinearWorld,
  line: string,
): Promise<LinearPage> {
  const mounted = prepareLinearPage(viewer, start);
  render(mounted.page, { wrapper: mounted.harness.Wrapper });
  await rowSays(line);
  await settled(mounted.harness);
  return mounted;
}

export async function rowSays(line: string): Promise<void> {
  await waitFor(() => expect(standingOf(connectorNamed("Linear"))).toBe(line));
}

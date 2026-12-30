import {
  FIRST_AT,
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
  catalogueEntryById,
  mountEnvPage,
  serverDeclaration,
  settled,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import { emptyConnectorUsage } from "@/__tests__/empty-connector-usage";
import type { ReactNode } from "react";
import { withRouter } from "@/__tests__/connector-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import type { Query } from "@tanstack/react-query";
import { expect, vi } from "vitest";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { JiraAppWorld } from "@/__tests__/browser/jira-app-world";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  SELECTED_TOOLS_SERVER_ID,
} from "./environment-connectors-support";
import { mountConnectorReturns } from "./connector-return-runtime-test-support";
import {
  connectorNamed,
  rowButton,
  standingOf,
} from "./connector-list-test-support";
import {
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";

// New bot asks for a task to work in, here always the same one.
vi.mock("@/hooks/home/use-history-query", async () => {
  const { historyTask } =
    await import("@/components/epics/__tests__/history-item-fixture");
  const result = {
    data: {
      items: [
        historyTask("task-release", "Ship the release", {
          permissionRole: "owner",
        }),
      ],
    },
    hasNextPage: false,
    isFetchingNextPage: false,
    isPending: false,
    cloudPagePending: false,
    error: null,
    fetchNextPage: vi.fn<() => void>(),
    refetch: () => Promise.resolve(undefined),
  };
  return {
    useHistoryQuery: () => result,
  };
});

vi.mock("@/components/task-bots/use-usage-bot-status", () => ({
  useHeldTaskStatus: () => "ready",
}));

vi.mock("../held-task-session", () => ({
  HeldTaskSession: (props: { readonly children: ReactNode }) => props.children,
}));

export const ROW = "Atlassian (Jira, Confluence)";

/** The bots' server over `world`, for whoever the app is signed in as. */
class JiraClient implements BotConnectorSettingsClient {
  readonly requests: BotConnectorSettingsRequest[] = [];

  /** Fails each read of the environment's bots. */
  botsFail = false;

  /** Holds each read of the environment's bots until this settles. */
  botsAfter: Promise<void> | null = null;

  /** Those on the shared connection's triggers; null fails that read. */
  onShared: readonly ConnectorUsageBot[] | null = null;

  /** The shared connection's bots that its read only counts. */
  onSharedUnnamed: number | undefined = undefined;

  jiraUsage: Pick<ConnectorUsageResponse, "jiraDisconnectTriggers"> | null =
    null;

  constructor(
    readonly world: JiraAppWorld,
    readonly usageAfter: Promise<void> | undefined,
  ) {}

  subscribe(): () => void {
    return () => undefined;
  }

  signIn(): BotConnectorSignIn | null {
    const identity = useAuthStore.getState().contextMetadata?.userId;
    return identity === undefined
      ? null
      : { identity, session: 1, credential: 0 };
  }

  send(
    request: BotConnectorSettingsRequest,
    _origin: BotConnectorSignIn,
  ): Promise<BotConnectorSettingsResult> {
    this.requests.push(request);
    if (request.op === "usage.list" && this.usageAfter !== undefined)
      return this.usageAfter.then(() => ({
        kind: "ok",
        answer: {
          op: "usage.list",
          usage: { environmentId: request.environmentId, installs: [] },
        },
      }));
    if (this.botsFail && request.op === "jira-apps.list")
      return Promise.resolve({ kind: "unavailable" });
    if (request.op === "usage.list" && request.part === "github")
      return emptyConnectorUsage(request.environmentId);
    if (this.jiraUsage !== null && request.op === "usage.list")
      return Promise.resolve({
        kind: "ok",
        answer: {
          op: "usage.list",
          usage: {
            environmentId: request.environmentId,
            installs: [],
            ...this.jiraUsage,
          },
        },
      });
    if (this.onShared !== null && request.op === "usage.list")
      return Promise.resolve({
        kind: "ok",
        answer: {
          op: "usage.list",
          usage: {
            ...sharedUsage(request.environmentId, this.onShared),
            ...(this.onSharedUnnamed !== undefined && {
              unnamedBots: { jira: this.onSharedUnnamed },
            }),
          },
        },
      });
    const answer =
      this.world.answer(request) ??
      Promise.resolve<BotConnectorSettingsResult>({ kind: "not_found" });
    return this.botsAfter !== null && request.op === "jira-apps.list"
      ? this.botsAfter.then(() => answer)
      : answer;
  }
}

/** What the usage read says of the shared Jira connection. */
function sharedUsage(
  environmentId: string,
  bots: readonly ConnectorUsageBot[],
): ConnectorUsageResponse {
  return {
    environmentId,
    installs: [
      {
        provider: "jira",
        installKey: SLACK_INSTALL_KEY,
        ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
        complete: true,
        bots: [...bots],
        total: bots.length,
      },
    ],
  };
}

type Tools = "none" | "connected" | "disconnected";

/** `ended` was disconnected on purpose; `broken` holds why it stopped. */
type Shared = "none" | "working" | "awaiting_approval" | "broken" | "ended";

const SHARED_STATUS = {
  working: "connected",
  awaiting_approval: "awaiting_approval",
  broken: "disconnected",
  ended: "disconnected",
} as const;

function sharedEvents(shared: Exclude<Shared, "none">) {
  const status = SHARED_STATUS[shared];
  return {
    status,
    installs: [
      {
        id: SLACK_INSTALL_KEY,
        environmentId: "env-a",
        provider: "jira",
        vendorAccountId: "site-1",
        vendorAccountLabel: "Acme",
        botAddress: null,
        status,
        statusReason: shared === "broken" ? "revoked" : null,
      },
    ],
  };
}

interface Atlassian {
  /** Null on a server that can't put bots in Jira. */
  readonly jiraBots: {
    readonly count: number;
    readonly siteUrls: string[];
  } | null;
  /** The tools server, when the row has one. */
  readonly tools: Tools;
  /** Today's connection, which bots share. */
  readonly shared: Shared;
}

export function atlassianRow(row: Atlassian): EnvironmentConnectorSummary {
  const stamp = { serverId: SELECTED_TOOLS_SERVER_ID, updatedAt: FIRST_AT };
  return {
    catalogueId: "atlassian",
    tools:
      row.tools === "none"
        ? null
        : { status: row.tools, serverId: SELECTED_TOOLS_SERVER_ID },
    events:
      row.shared === "none"
        ? { status: "disconnected", installs: [] }
        : sharedEvents(row.shared),
    actionSnapshot: {
      ...EMPTY_ACTION_SNAPSHOT,
      tools: row.tools === "none" ? null : stamp,
      install:
        row.shared !== "none"
          ? {
              installKey: SLACK_INSTALL_KEY,
              ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
              credentialRevision: 1,
            }
          : null,
    },
    ...(row.jiraBots === null ? {} : { jiraBots: row.jiraBots }),
  };
}

export async function mountAtlassian(options: {
  readonly row: Atlassian;
  readonly world: JiraAppWorld;
  readonly role: "editor" | "viewer";
  /** Makes the Jira app list answer unavailable before its first read. */
  readonly botsFail?: boolean;
  readonly usageAfter?: Promise<void> | undefined;
  /** The shared Jira connection's bots, before the first usage read. */
  readonly sharedBots?: readonly ConnectorUsageBot[];
  /** How many more bots that read counts without naming them. */
  readonly sharedUnnamed?: number;
}): Promise<{
  readonly harness: TeamPageHarness;
  readonly client: JiraClient;
  readonly prepares: () => readonly { readonly body: unknown }[];
}> {
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    "atlassian",
    catalogueEntryById("atlassian").url,
    null,
  );
  const listed = options.row.tools === "none" ? [] : [declaration];
  const harness = mountEnvPage({
    servers: () => listed,
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: listed.map((server) => ({
        ...startedOAuthAuthnServer(server),
        updatedAt: Date.parse(FIRST_AT),
      })),
    }),
    services: () => ({ connectors: [atlassianRow(options.row)] }),
  });
  // A server that takes the events approval in the same trip as the tools'.
  const { wire } = await mountConnectorReturns(harness, {
    capabilities: () => ({
      status: 200,
      text: JSON.stringify({
        version: 1,
        providers: ["mcp", "jira"],
        fixedMcpCatalogueIds: [],
        continuesToEvents: true,
      }),
    }),
  });
  harness.queryClient.setQueryDefaults(["bot-connector-settings"], {
    retryDelay: 0,
  });
  harness.queryClient.setQueryDefaults(
    connectorServicesEnvironmentKey("env-a"),
    { retryDelay: 0 },
  );
  const client = new JiraClient(options.world, options.usageAfter);
  client.botsFail = options.botsFail ?? false;
  client.onShared = options.sharedBots ?? null;
  client.onSharedUnnamed = options.sharedUnnamed;
  const source: ConfigurationSource = poolSource(options.role);
  render(
    <BotConnectorSettingsClientContext value={client}>
      <ConfigurationSourceContext.Provider value={source}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>
    </BotConnectorSettingsClientContext>,
    { wrapper: withRouter(harness) },
  );
  await waitFor(() => expect(() => connectorNamed(ROW)).not.toThrow(), {
    interval: 5,
  });
  if (options.usageAfter === undefined) await settled(harness);
  return { harness, client, prepares: wire.prepares };
}

export async function prepared(
  prepares: () => readonly { readonly body: unknown }[],
): Promise<unknown> {
  await waitFor(() => expect(prepares()).toHaveLength(1));
  return prepares()[0].body;
}

export const PICKER = "Which bot should be in Jira?";
export const SERVICES_ROUTE = `GET ${CONNECTOR_SERVICES_PATH}`;
export const TOOLS_ALONE = "No bot, just let chats use Jira and Confluence";
export const NO_BOTS = { count: 0, siteUrls: [] };

export function isServerList({ queryKey }: Pick<Query, "queryKey">): boolean {
  return queryKey.includes("environment.configuration.mcpServers.list");
}

export function pressTile(): void {
  const tile = rowButton(connectorNamed(ROW), "Connect");
  if (tile === undefined) throw new Error("no tile");
  act(() => tile.click());
}

/** Atlassian's row while it says `line`. */
export async function waitingRow(line: string): Promise<HTMLElement> {
  await waitFor(() => expect(standingOf(connectorNamed(ROW))).toContain(line));
  return connectorNamed(ROW);
}

export function openPart(): string | null | undefined {
  return screen.queryByRole("tab", { selected: true })?.textContent;
}

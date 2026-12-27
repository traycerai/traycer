import type { ReactNode } from "react";
import { withRouter } from "@/__tests__/connector-router";
import { setupConnectorUser } from "@/__tests__/connector-user";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { notifyManager, type Query } from "@tanstack/react-query";
import { describe, expect, it, onTestFinished, vi } from "vitest";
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
import { historyTask } from "@/components/epics/__tests__/history-item-fixture";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
} from "./environment-connectors-support";
import { mountConnectorReturns } from "./connector-return-runtime-test-support";
import {
  FIRST_AT,
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
  catalogueEntryById,
  disconnectRoute,
  holdNext,
  mountEnvPage,
  press,
  rereadServices,
  serverDeclaration,
  settled,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  isTile,
  menuOf,
  offeredBy,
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
vi.mock("@/hooks/home/use-history-query", () => ({
  useHistoryQuery: () => ({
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
  }),
}));

vi.mock("@/components/task-bots/use-usage-bot-status", () => ({
  useHeldTaskStatus: () => "ready",
}));

vi.mock("../held-task-session", () => ({
  HeldTaskSession: (props: { readonly children: ReactNode }) => props.children,
}));

const SITE = "https://acme.atlassian.net";
const SECOND_SITE = "https://acme-labs.atlassian.net";
const PICKER = "Which bot should be in Jira?";
const ROW = "Atlassian (Jira, Confluence)";
const SERVICES_ROUTE = `GET ${CONNECTOR_SERVICES_PATH}`;
const TOOLS_ALONE = "No bot, just let chats use Jira and Confluence";

/** The bots' server over `world`, for whoever the app is signed in as. */
class JiraClient implements BotConnectorSettingsClient {
  readonly requests: BotConnectorSettingsRequest[] = [];

  /** Fails each read of the environment's bots. */
  botsFail = false;

  /** Holds each read of the environment's bots until this settles. */
  botsAfter: Promise<void> | null = null;

  /** Those on the shared connection's triggers; null fails that read. */
  onShared: readonly ConnectorUsageBot[] | null = null;

  jiraUsage: Pick<ConnectorUsageResponse, "jiraDisconnectTriggers"> | null =
    null;

  constructor(readonly world: JiraAppWorld) {}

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
    if (this.botsFail && request.op === "jira-apps.list")
      return Promise.resolve({ kind: "unavailable" });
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
          usage: sharedUsage(request.environmentId, this.onShared),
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

function atlassianRow(row: Atlassian): EnvironmentConnectorSummary {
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

function isServerList({ queryKey }: Pick<Query, "queryKey">): boolean {
  return queryKey.includes("environment.configuration.mcpServers.list");
}

async function mountAtlassian(options: {
  readonly row: Atlassian;
  readonly world: JiraAppWorld;
  readonly role: "editor" | "viewer";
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
  const client = new JiraClient(options.world);
  const source: ConfigurationSource = poolSource(options.role);
  render(
    <BotConnectorSettingsClientContext value={client}>
      <ConfigurationSourceContext.Provider value={source}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>
    </BotConnectorSettingsClientContext>,
    { wrapper: withRouter(harness) },
  );
  await waitFor(() => expect(() => connectorNamed(ROW)).not.toThrow());
  await settled(harness);
  return { harness, client, prepares: wire.prepares };
}

const NO_BOTS = { count: 0, siteUrls: [] };

/** Two bots already in Jira, one in each of `sites`. */
function worldWithBots(sites: readonly [string, string]): JiraAppWorld {
  const world = new JiraAppWorld();
  world.bots.forEach((bot, index) => {
    world.move(bot.title, "connected");
    if (bot.jiraApp.state !== "connected") throw new Error("not connected");
    bot.jiraApp = {
      ...bot.jiraApp,
      siteUrl: sites[index],
      manageUrl: `https://admin.atlassian.com/s/cloud-${String(index)}`,
    };
  });
  return world;
}

function pressTile(): void {
  const tile = rowButton(connectorNamed(ROW), "Connect");
  if (tile === undefined) throw new Error("no tile");
  act(() => tile.click());
}

async function prepared(
  prepares: () => readonly { readonly body: unknown }[],
): Promise<unknown> {
  await waitFor(() => expect(prepares()).toHaveLength(1));
  return prepares()[0].body;
}

describe("Atlassian where no bot can be in Jira under its own name", () => {
  it("connects from the tile as it does today, asking no question", async () => {
    const page = await mountAtlassian({
      row: { jiraBots: null, tools: "disconnected", shared: "none" },
      world: new JiraAppWorld(),
      role: "editor",
    });

    pressTile();

    expect(await prepared(page.prepares)).toHaveProperty(
      "selection.continueTo",
      "events",
    );
    expect(screen.queryByRole("dialog", { name: PICKER })).toBeNull();
  });

  it("leaves a connected row without Add a bot", async () => {
    await mountAtlassian({
      row: { jiraBots: null, tools: "none", shared: "working" },
      world: new JiraAppWorld(),
      role: "editor",
    });

    expect(offeredBy(connectorNamed(ROW))).not.toContain("Add a bot");
    expect(standingOf(connectorNamed(ROW))).toContain("Connected");
  });
});

describe("Atlassian with no bot in Jira yet", () => {
  it("asks which bot, adds it in the same window and closes once it is connected", async () => {
    const world = new JiraAppWorld();
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "disconnected", shared: "none" },
      world,
      role: "editor",
    });
    const user = setupConnectorUser();
    expect(isTile(connectorNamed(ROW))).toBe(true);
    pressTile();

    await screen.findByRole("dialog", { name: PICKER });
    await user.click(
      await screen.findByRole("button", { name: "Add Reviewer to Jira" }),
    );
    const adding = await screen.findByRole("dialog", {
      name: "Add Reviewer to Jira",
    });
    await within(adding).findByText(
      "Press Get app and Install on Atlassian's page",
    );
    world.move("Reviewer", "connected");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      page.client.requests.filter(({ op }) => op === "jira-app.connect"),
    ).toHaveLength(1);
    expect(page.prepares()).toEqual([]);
  });

  it("shows where a bot on its way stands, and continues it", async () => {
    const world = new JiraAppWorld();
    world.move("Reviewer", "install");
    world.move("Triage", "confirm");
    world.bots.push({
      ...world.bots[0],
      botChatId: "chat-2",
      title: "Scout",
      jiraApp: { state: "unavailable" },
    });
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "disconnected", shared: "none" },
      world,
      role: "editor",
    });
    const user = setupConnectorUser();
    pressTile();

    const picker = await screen.findByRole("dialog", { name: PICKER });
    const reviewer = await within(picker).findByRole("button", {
      name: "Continue adding Reviewer to Jira",
    });
    expect(
      within(picker)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "New bot",
      expect.stringContaining("ReviewerWaiting for a Jira adminContinue"),
      expect.stringContaining("TriageInstalled in acme.atlassian.netContinue"),
      TOOLS_ALONE,
    ]);
    await user.click(reviewer);

    await screen.findByRole("dialog", { name: "Add Reviewer to Jira" });
    await settled(page.harness);
    expect(
      page.client.requests.filter(({ op }) => op === "jira-app.connect"),
    ).toEqual([]);
  });

  it("makes a new bot from the picker when there is none to add", async () => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "disconnected", shared: "none" },
      world,
      role: "editor",
    });
    const user = setupConnectorUser();
    const tile = rowButton(connectorNamed(ROW), "Connect");
    pressTile();
    const picker = await screen.findByRole("dialog", { name: PICKER });
    const newBot = await within(picker).findByRole("button", {
      name: "New bot",
    });
    expect(
      within(picker).queryByText("There is no bot you can add."),
    ).toBeNull();

    await user.click(newBot);

    const taskChooser = await screen.findByRole("dialog", {
      name: "New bot for Jira",
    });
    expect(within(taskChooser).getByText("Choose a task")).toBeTruthy();
    // The window over it would hide the picker from a query by role.
    expect(picker.isConnected).toBe(false);
    await user.click(screen.getByRole("button", { name: "Ship the release" }));
    expect(screen.getByDisplayValue("Add yourself to Jira.")).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(tile);
    expect(
      page.client.requests.filter(({ op }) => op === "jira-app.connect"),
    ).toEqual([]);
  });

  it("keeps the picker's bots when reading them again fails", async () => {
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "none", shared: "none" },
      world: new JiraAppWorld(),
      role: "editor",
    });
    pressTile();
    await screen.findByRole("button", { name: "Add Reviewer to Jira" });
    const queryKey = botConnectorQueryKeys.jiraAppBotsPrefix;
    page.harness.queryClient.setQueryDefaults(queryKey, { retryDelay: 0 });
    page.client.botsFail = true;

    await act(() => page.harness.queryClient.invalidateQueries({ queryKey }));

    await screen.findByText("Couldn't load your bots.");
    expect(
      screen.getByRole("button", { name: "Add Reviewer to Jira" }),
    ).not.toBeNull();
  });

  it("keeps the window of a bot being added while the page can't reread", async () => {
    const world = new JiraAppWorld();
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "disconnected", shared: "none" },
      world,
      role: "editor",
    });
    const user = setupConnectorUser();
    pressTile();
    await user.click(
      await screen.findByRole("button", { name: "Add Reviewer to Jira" }),
    );
    const adding = await screen.findByRole("dialog", {
      name: "Add Reviewer to Jira",
    });
    await settled(page.harness);
    const { queryClient } = page.harness;
    queryClient.setDefaultOptions({
      ...queryClient.getDefaultOptions(),
      queries: { ...queryClient.getDefaultOptions().queries, retryDelay: 0 },
    });
    page.harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () => ({
      status: 500,
      text: JSON.stringify({ code: "server_error" }),
    }));

    await act(() => queryClient.invalidateQueries());
    await settled(page.harness);

    expect(() => connectorNamed(ROW)).toThrow();
    expect(adding.isConnected).toBe(true);
    world.move("Reviewer", "connected");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("starts today's sign-in for the tools alone, the events with it", async () => {
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "disconnected", shared: "none" },
      world: new JiraAppWorld(),
      role: "editor",
    });
    const user = setupConnectorUser();
    pressTile();

    await user.click(await screen.findByRole("button", { name: TOOLS_ALONE }));

    expect(await prepared(page.prepares)).toHaveProperty(
      "selection.continueTo",
      "events",
    );
    expect(screen.queryByRole("dialog", { name: PICKER })).toBeNull();
  });

  it("keeps a connected row and offers Add a bot on it", async () => {
    await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "none", shared: "working" },
      world: new JiraAppWorld(),
      role: "editor",
    });
    const user = setupConnectorUser();
    expect(standingOf(connectorNamed(ROW))).toContain("Connected");

    await user.click(screen.getByRole("button", { name: "Add a bot" }));

    await screen.findByRole("dialog", { name: PICKER });
    expect(
      await screen.findByRole("button", { name: "Add Triage to Jira" }),
    ).not.toBeNull();
    // Nothing is left for today's sign-in to bring.
    expect(screen.queryByRole("button", { name: TOOLS_ALONE })).toBeNull();
  });

  it("goes straight to a new bot when nothing else is left to choose", async () => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    const user = setupConnectorUser();
    const add = screen.getByRole("button", { name: "Add a bot" });

    await user.click(add);

    const newBot = await screen.findByRole("dialog", {
      name: "New bot for Jira",
    });
    // It takes presses a moment after it is drawn, and no press opened it.
    await waitFor(() => expect(newBot.style.pointerEvents).toBe("auto"));
    expect(screen.queryByText(PICKER)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Ship the release" }));
    expect(
      screen.getByDisplayValue("Add yourself to Jira, in Acme."),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(add);
  });

  it("asks with the bot that was made since the list was last read", async () => {
    const world = new JiraAppWorld();
    const made = world.bots.splice(0);
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    page.harness.queryClient.setQueryDefaults(
      botConnectorQueryKeys.jiraAppBotsPrefix,
      { gcTime: Infinity },
    );
    const user = setupConnectorUser();
    await user.click(screen.getByRole("button", { name: "Add a bot" }));
    await screen.findByRole("dialog", { name: "New bot for Jira" });
    await user.keyboard("{Escape}");
    world.bots.push(...made);
    const read = Promise.withResolvers<void>();
    page.client.botsAfter = read.promise;

    await user.click(screen.getByRole("button", { name: "Add a bot" }));

    // The empty list from before is still known, and is not trusted.
    const picker = await screen.findByRole("dialog", { name: PICKER });
    await within(picker).findByRole("button", { name: "New bot" });
    await act(() => {
      read.resolve();
      return read.promise;
    });
    await within(picker).findByRole("button", { name: "Add Reviewer to Jira" });
    expect(screen.getByRole("dialog")).toBe(picker);
  });

  it("asks when a read under way makes the tools an answer", async () => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    const read = Promise.withResolvers<void>();
    page.harness.cloudResponses.set(SERVICES_ROUTE, async () => {
      await read.promise;
      return {
        status: 200,
        text: JSON.stringify({
          connectors: [
            atlassianRow({
              jiraBots: NO_BOTS,
              tools: "disconnected",
              shared: "working",
            }),
          ],
        }),
      };
    });
    const reread = rereadServices(page.harness);
    const user = setupConnectorUser();

    await user.click(screen.getByRole("button", { name: "Add a bot" }));

    const picker = await screen.findByRole("dialog", { name: PICKER });
    await within(picker).findByRole("button", { name: "New bot" });
    read.resolve();
    await reread;
    await within(picker).findByRole("button", { name: TOOLS_ALONE });
    expect(screen.getByRole("dialog")).toBe(picker);
  });

  it("asks while the servers are read again, then goes straight on", async () => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    const bots = Promise.withResolvers<void>();
    page.client.botsAfter = bots.promise;
    const user = setupConnectorUser();
    await user.click(screen.getByRole("button", { name: "Add a bot" }));
    const picker = await screen.findByRole("dialog", { name: PICKER });
    const servers = holdNext(page.harness, `GET ${MCP_SERVERS_PATH}`);
    const reread = page.harness.queryClient.invalidateQueries({
      predicate: isServerList,
    });
    await servers.asked();

    await act(() => {
      bots.resolve();
      return bots.promise;
    });

    await within(picker).findByRole("button", { name: "New bot" });
    expect(screen.getByRole("dialog")).toBe(picker);
    await act(() => {
      servers.release(null);
      return reread;
    });
    await screen.findByRole("dialog", { name: "New bot for Jira" });
  });

  it("asks when the servers' answer lands behind another read's", async () => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    const { queryClient } = page.harness;
    const bots = Promise.withResolvers<void>();
    page.client.botsAfter = bots.promise;
    const user = setupConnectorUser();
    await user.click(screen.getByRole("button", { name: "Add a bot" }));
    const picker = await screen.findByRole("dialog", { name: PICKER });
    const servers = holdNext(page.harness, `GET ${MCP_SERVERS_PATH}`);
    const reread = queryClient.invalidateQueries({ predicate: isServerList });
    await servers.asked();
    await act(() => {
      bots.resolve();
      return bots.promise;
    });

    // Its notice is on its way when the read ends, before the page has drawn.
    queryClient.setQueryData(["other-read"], 1);
    servers.release({ status: 200, text: JSON.stringify({ servers: [] }) });
    await reread;
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    await settled(page.harness);

    expect(screen.getByRole("dialog")).toBe(picker);
  });

  it("asks when the servers' read ends before the page heard of it", async () => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    const { queryClient } = page.harness;
    const bots = Promise.withResolvers<void>();
    page.client.botsAfter = bots.promise;
    const user = setupConnectorUser();
    await user.click(screen.getByRole("button", { name: "Add a bot" }));
    const picker = await screen.findByRole("dialog", { name: PICKER });
    const botsRead = queryClient.getQueryCache().find({
      queryKey: botConnectorQueryKeys.jiraAppBotsPrefix,
      exact: false,
      fetchStatus: "fetching",
    })?.promise;
    expect(botsRead).toBeDefined();
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    page.harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, async () => {
      asked.resolve();
      await answer.promise;
      return { status: 200, text: JSON.stringify({ servers: [] }) };
    });

    // No turn in between, or the page would hear that the read has started.
    const reread = queryClient.invalidateQueries({ predicate: isServerList });
    await asked.promise;
    bots.resolve();
    await botsRead;
    answer.resolve();
    await reread;
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    await settled(page.harness);

    expect(screen.getByRole("dialog")).toBe(picker);
  });

  it.each([
    ["the connectors", SERVICES_ROUTE],
    ["the servers", `GET ${MCP_SERVERS_PATH}`],
  ])("asks when %s couldn't be read again", async (_read, route) => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    const { queryClient } = page.harness;
    queryClient.setDefaultOptions({
      ...queryClient.getDefaultOptions(),
      queries: { ...queryClient.getDefaultOptions().queries, retryDelay: 0 },
    });
    const bots = Promise.withResolvers<void>();
    page.client.botsAfter = bots.promise;
    const user = setupConnectorUser();
    await user.click(screen.getByRole("button", { name: "Add a bot" }));
    const picker = await screen.findByRole("dialog", { name: PICKER });
    page.harness.cloudResponses.set(route, () => ({
      status: 500,
      text: JSON.stringify({ code: "server_error" }),
    }));
    await act(() =>
      queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey[0] !== "bot-connector-settings",
      }),
    );

    await act(() => {
      bots.resolve();
      return bots.promise;
    });

    await within(picker).findByRole("button", { name: "New bot" });
    expect(screen.getByRole("dialog")).toBe(picker);
  });

  it("offers no Add a bot to someone who can't edit", async () => {
    await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "none", shared: "working" },
      world: new JiraAppWorld(),
      role: "viewer",
    });

    expect(screen.queryByRole("button", { name: "Add a bot" })).toBeNull();
  });

  it.each(["awaiting_approval", "broken"] as const)(
    "shows Setup not finished with Add a bot and Reconnect when shared Jira is %s",
    async (shared) => {
      const page = await mountAtlassian({
        row: { jiraBots: NO_BOTS, tools: "none", shared },
        world: new JiraAppWorld(),
        role: "editor",
      });
      const row = connectorNamed(ROW);

      expect(isTile(row)).toBe(false);
      expect(standingOf(row)).toBe("Setup not finished");
      expect(offeredBy(row)).toEqual(
        expect.arrayContaining(["Add a bot", "Reconnect"]),
      );

      await press(ROW, "Reconnect");

      expect(await prepared(page.prepares)).toHaveProperty(
        "selection.part",
        "events",
      );
    },
  );

  it("reads no per-bot status when opening the picker with waiting bots", async () => {
    const world = new JiraAppWorld();
    world.move("Reviewer", "install");
    world.move("Triage", "confirm");
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "none", shared: "none" },
      world,
      role: "editor",
    });

    pressTile();
    await screen.findByRole("button", {
      name: "Continue adding Reviewer to Jira",
    });
    await settled(page.harness);

    expect(
      page.client.requests.filter(({ op }) => op === "jira-apps.list"),
    ).toHaveLength(1);
    expect(
      page.client.requests.filter(({ op }) => op === "jira-app.get"),
    ).toEqual([]);
  });

  it("reads only the bot list when reopening the picker after staleTime", async () => {
    const realNow = Date.now.bind(Date);
    let offset = 0;
    const clock = vi
      .spyOn(Date, "now")
      .mockImplementation(() => realNow() + offset);
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "none", shared: "none" },
      world: new JiraAppWorld(),
      role: "editor",
    });
    const { queryClient } = page.harness;
    const defaults = queryClient.getDefaultOptions();
    queryClient.setDefaultOptions({
      ...defaults,
      queries: {
        ...defaults.queries,
        staleTime: 60_000,
        gcTime: 5 * 60_000,
      },
    });
    onTestFinished(() => {
      clock.mockRestore();
      queryClient.clear();
    });
    const user = setupConnectorUser();

    pressTile();
    await screen.findByRole("button", { name: "Add Reviewer to Jira" });
    await settled(page.harness);
    expect(
      page.client.requests.filter(({ op }) => op === "jira-apps.list"),
    ).toHaveLength(1);
    expect(
      page.client.requests.filter(({ op }) => op === "jira-app.get"),
    ).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    offset += 61_000;
    pressTile();
    await screen.findByRole("button", { name: "Add Reviewer to Jira" });
    await settled(page.harness);

    expect(
      page.client.requests.filter(({ op }) => op === "jira-apps.list"),
    ).toHaveLength(2);
    expect(
      page.client.requests.filter(({ op }) => op === "jira-app.get"),
    ).toEqual([]);
  });

  it("keeps the window open with Close when Connect answers unavailable", async () => {
    const world = new JiraAppWorld();
    world.connectAnswers = "unavailable";
    await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "none", shared: "none" },
      world,
      role: "editor",
    });
    const user = setupConnectorUser();
    pressTile();

    await user.click(
      await screen.findByRole("button", { name: "Add Reviewer to Jira" }),
    );
    const adding = await screen.findByRole("dialog", {
      name: "Add Reviewer to Jira",
    });
    await within(adding).findByText(
      "Reload the page to see where this bot is.",
    );
    const close = within(adding)
      .getAllByRole("button", { name: "Close" })
      .find((button) => button.dataset.slot === "button");
    if (close === undefined) throw new Error("no footer Close button");
    await user.click(close);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("Atlassian with bots in Jira", () => {
  it("says the site and the number, with what Jira's menu holds", async () => {
    await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "disconnected",
        shared: "none",
      },
      world: worldWithBots([SITE, SITE]),
      role: "editor",
    });

    expect(standingOf(connectorNamed(ROW))).toBe("Jira connected · acme");
    await waitFor(() => {
      expect(menuOf(connectorNamed(ROW))).toContain("Open Jira's apps");
    });
    expect(menuOf(connectorNamed(ROW))).toEqual([
      "Open Jira",
      "Open Jira's apps",
      "Connect tools",
      expect.stringMatching(/^Disconnect for /u),
    ]);
  });

  it("counts the bots with their own name on the row's button", async () => {
    await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "none",
        shared: "none",
      },
      world: worldWithBots([SITE, SITE]),
      role: "editor",
    });
    const user = setupConnectorUser();

    await user.click(await screen.findByRole("button", { name: "2 bots" }));

    expect(screen.getByRole("button", { name: "Edit Triage" })).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Edit Reviewer" }));
    // Its app is set up on Channels, not on Triggers.
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      initialTab: "channels",
    });
  });

  it("counts a bot once that is in Jira both ways, beside those in it one way", async () => {
    const world = worldWithBots([SITE, SITE]);
    const page = await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "none",
        shared: "working",
      },
      world,
      role: "editor",
    });
    const { taskId, botOwnerKey, botChatId, title } = world.bots[0];
    page.client.onShared = [
      { taskId, botOwnerKey, botChatId, title },
      {
        taskId: "task-1",
        botOwnerKey: "owner-9",
        botChatId: "chat-9",
        title: "On call",
      },
    ];

    await act(() => page.harness.queryClient.invalidateQueries());

    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "3 bots" }),
    );
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(3);
  });

  it("leaves out a bot that isn't connected to Jira yet", async () => {
    const world = worldWithBots([SITE, SITE]);
    world.move(world.bots[1].title, "install");
    await mountAtlassian({
      row: {
        jiraBots: { count: 1, siteUrls: [SITE] },
        tools: "none",
        shared: "none",
      },
      world,
      role: "editor",
    });

    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "1 bot" }),
    );

    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(1);
  });

  it("counts nothing while the bots in Jira are still being read", async () => {
    const world = worldWithBots([SITE, SITE]);
    const page = await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "none",
        shared: "working",
      },
      world,
      role: "editor",
    });
    page.client.onShared = [
      {
        taskId: "task-1",
        botOwnerKey: "owner-9",
        botChatId: "chat-9",
        title: "On call",
      },
    ];
    await act(() => page.harness.queryClient.invalidateQueries());
    await screen.findByRole("button", { name: "3 bots" });
    const read = Promise.withResolvers<void>();
    page.client.botsAfter = read.promise;

    act(() => {
      void page.harness.queryClient.resetQueries({
        queryKey: botConnectorQueryKeys.jiraAppBotsPrefix,
      });
    });

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /\d bots?$/ })).toBeNull(),
    );
    read.resolve();
    await screen.findByRole("button", { name: "3 bots" });
  });

  it("says the number is unknown while the shared connection's can't be read", async () => {
    await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "none",
        shared: "working",
      },
      world: worldWithBots([SITE, SITE]),
      role: "editor",
    });

    await waitFor(() =>
      expect(within(connectorNamed(ROW)).getByText("Unknown")).not.toBeNull(),
    );
    expect(screen.queryByRole("button", { name: /\d bots?$/ })).toBeNull();
  });

  it("names each site where there are two", async () => {
    await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE, SECOND_SITE] },
        tools: "none",
        shared: "none",
      },
      world: worldWithBots([SITE, SECOND_SITE]),
      role: "editor",
    });

    await waitFor(() => {
      expect(menuOf(connectorNamed(ROW))).toEqual(
        expect.arrayContaining([
          "Open acme",
          "Open acme-labs",
          "Open Jira's apps · acme",
          "Open Jira's apps · acme-labs",
        ]),
      );
    });
  });

  it.each(["awaiting_approval", "broken"] as const)(
    "says setup isn't finished while the shared connection is %s",
    async (shared) => {
      const page = await mountAtlassian({
        row: {
          jiraBots: { count: 2, siteUrls: [SITE] },
          tools: "disconnected",
          shared,
        },
        world: worldWithBots([SITE, SITE]),
        role: "editor",
      });

      expect(standingOf(connectorNamed(ROW))).toBe("Setup not finished");
      expect(menuOf(connectorNamed(ROW))).not.toContain("Connect tools");
      await press(ROW, "Reconnect");

      expect(await prepared(page.prepares)).toHaveProperty(
        "selection.continueTo",
        "events",
      );
    },
  );

  it.each(["working", "ended"] as const)(
    "stays connected with a shared connection that is %s",
    async (shared) => {
      await mountAtlassian({
        row: {
          jiraBots: { count: 2, siteUrls: [SITE] },
          tools: "none",
          shared,
        },
        world: worldWithBots([SITE, SITE]),
        role: "editor",
      });

      expect(standingOf(connectorNamed(ROW))).toBe("Jira connected · acme");
    },
  );

  it("signs in for the tools alone from Connect tools", async () => {
    const page = await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "disconnected",
        shared: "none",
      },
      world: worldWithBots([SITE, SITE]),
      role: "editor",
    });

    await press(ROW, "Connect tools");

    const body = await prepared(page.prepares);
    expect(body).toHaveProperty("selection.part", "tools");
    expect(body).not.toHaveProperty("selection.continueTo");
  });

  it.each([
    { scenario: "a failed usage read", usage: null, clause: "" },
    { scenario: "an older server", usage: {}, clause: "" },
    {
      scenario: "no triggers",
      usage: { jiraDisconnectTriggers: 0 },
      clause: "",
    },
    {
      scenario: "one trigger",
      usage: { jiraDisconnectTriggers: 1 },
      clause: ", and 1 trigger stops",
    },
    {
      scenario: "several triggers",
      usage: { jiraDisconnectTriggers: 3 },
      clause: ", and 3 triggers stop",
    },
  ])(
    "names the cost and disconnects once with $scenario",
    async ({ usage, clause }) => {
      const page = await mountAtlassian({
        row: {
          jiraBots: { count: 2, siteUrls: [SITE] },
          tools: "none",
          shared: "none",
        },
        world: worldWithBots([SITE, SITE]),
        role: "editor",
      });
      page.client.jiraUsage = usage;
      await act(() => page.harness.queryClient.invalidateQueries());
      const user = setupConnectorUser();
      page.harness.cloudResponses.set(disconnectRoute("atlassian"), () => ({
        status: 200,
        text: JSON.stringify({ status: "disconnected" }),
      }));
      await waitFor(() => {
        expect(menuOf(connectorNamed(ROW))).toContain("Open Jira's apps");
      });
      const disconnect = menuOf(connectorNamed(ROW)).find((label) =>
        label.startsWith("Disconnect"),
      );
      if (disconnect === undefined) throw new Error("no Disconnect");

      await press(ROW, disconnect);
      const asked = await screen.findByRole("dialog", {
        name: /^Disconnect Jira/u,
      });
      expect(asked.textContent).toContain(
        `Reviewer and Triage stop answering in Jira now${clause}. Their names stay in Jira's @ list until a Jira admin uninstalls them.`,
      );
      await user.dblClick(
        within(asked).getByRole("button", { name: "Disconnect" }),
      );

      await settled(page.harness);
      expect(
        page.harness.cloudRequests.filter(
          (request) =>
            request.method === "POST" && request.url.includes("disconnect"),
        ),
      ).toHaveLength(1);
    },
  );

  it("disables Add a bot while Atlassian is disconnecting", async () => {
    const page = await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "none",
        shared: "none",
      },
      world: worldWithBots([SITE, SITE]),
      role: "editor",
    });
    const user = setupConnectorUser();
    const gate = Promise.withResolvers<void>();
    let reached = false;
    page.harness.cloudResponses.set(disconnectRoute("atlassian"), async () => {
      reached = true;
      await gate.promise;
      return {
        status: 200,
        text: JSON.stringify({ status: "disconnected" }),
      };
    });
    await waitFor(() => {
      expect(menuOf(connectorNamed(ROW))).toContain("Open Jira's apps");
    });
    const disconnect = menuOf(connectorNamed(ROW)).find((label) =>
      label.startsWith("Disconnect"),
    );
    if (disconnect === undefined) throw new Error("no Disconnect");

    await press(ROW, disconnect);
    const asked = await screen.findByRole("dialog", {
      name: /^Disconnect Jira/u,
    });
    await user.click(within(asked).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(reached).toBe(true));

    expect(rowButton(connectorNamed(ROW), "Add a bot")).toHaveProperty(
      "disabled",
      true,
    );

    gate.resolve();
    await settled(page.harness);
  });
});

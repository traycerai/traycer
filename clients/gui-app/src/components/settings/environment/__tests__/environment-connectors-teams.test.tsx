import { cloneElement, isValidElement, type ComponentProps } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  teamsConnectionResponseSchema,
  type TeamsConnection,
  type TeamsRequest,
} from "@traycer/protocol/environment/connector-teams-app";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { ConfigurationSourceContext } from "../configuration-source";
import type { AddToBotProps } from "../add-to-bot";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
} from "./environment-connectors-support";
import {
  mountEnvPage,
  disconnectRoute,
  press,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  mountConnectorReturns,
  wireJson,
  type ConnectorReturnWire,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";
import {
  poolSource,
  TEAM_TEST_VIEWER,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  chooseTrouble,
  connectorNamed,
  connectorsNamed,
  expectTile,
  isTile,
  listedConnectors,
  menuOf,
  offeredBy,
  rowButton,
  standingOf,
} from "./connector-list-test-support";

const PICKS = vi.hoisted(() => [
  {
    taskId: "task-r",
    botOwnerKey: "owner",
    botChatId: "chat-r",
    title: "Reviewer",
  },
]);

vi.mock("../add-to-bot", () => ({
  AddToBot: function FakePicker(props: AddToBotProps) {
    return (
      <>
        {isValidElement<ComponentProps<"button">>(props.trigger)
          ? cloneElement(props.trigger, {
              onClick: () => props.onOpenChange(true),
            })
          : null}
        {props.open
          ? PICKS.map((bot) => (
              <button
                key={bot.botChatId}
                type="button"
                onClick={(event) => {
                  props.onOpenChange(false);
                  props.onPick(bot, event.currentTarget);
                }}
              >
                {`Pick ${bot.title}`}
              </button>
            ))
          : null}
      </>
    );
  },
}));

const CONNECTION_PATH =
  "/api/v3/environments/env-a/connector-installs/teams/connection";
const LINK = "https://app.example.test/approve";
const ASK_FULL_MESSAGE = `Can you approve Traycer for Microsoft Teams? Our bots can then join the teams we pick. It needs a Global administrator: ${LINK}`;
const BOTS: ConnectorUsageBot[] = ["Reviewer", "Support", "Docs"].map(
  (title) => ({
    taskId: `task-${title}`,
    botOwnerKey: "owner",
    botChatId: `chat-${title}`,
    title,
  }),
);
const NOT_CONNECTED: TeamsConnection = {
  state: "not_connected",
  askName: null,
};
const NO_SHARED_APP: EnvironmentConnectorSummary = {
  catalogueId: "teams",
  tools: null,
  events: { status: "disconnected", installs: [] },
  actionSnapshot: EMPTY_ACTION_SNAPSHOT,
};
const SHARED_APP: EnvironmentConnectorSummary = {
  catalogueId: "teams",
  tools: null,
  events: {
    status: "connected",
    installs: [
      {
        id: "ee0a1111-2222-4333-8444-555566667777",
        environmentId: "env-a",
        provider: "teams",
        vendorAccountId: "tenant-1",
        vendorAccountLabel: "Acme",
        botAddress: null,
        status: "connected",
        statusReason: null,
      },
    ],
  },
  actionSnapshot: {
    tools: null,
    install: {
      installKey: "ee0a1111-2222-4333-8444-555566667777",
      ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
      credentialRevision: 7,
    },
  },
  teamsAddUrl: "https://teams.microsoft.com/l/app/x",
};

function request(ask: TeamsRequest["ask"]): TeamsRequest {
  return { ask, link: LINK };
}

function connected(
  over: Partial<Extract<TeamsConnection, { state: "connected" }>>,
): TeamsConnection {
  return {
    state: "connected",
    access: "full",
    organization: "Acme Corp",
    fullAsked: null,
    signIn: null,
    ...over,
  };
}

const ASKED: TeamsConnection = {
  state: "asked",
  answer: "waiting",
  request: request("full"),
};

function connectionAnswer(
  connection: TeamsConnection,
): EnvironmentTransportAnswer {
  return wireJson(
    200,
    teamsConnectionResponseSchema.parse({ teams: connection }),
  );
}

class UsageClient implements BotConnectorSettingsClient {
  private readonly signInValue: BotConnectorSignIn = {
    identity: TEAM_TEST_VIEWER,
    session: 1,
    credential: 1,
  };

  constructor(private readonly bots: ConnectorUsageBot[]) {}

  signIn(): BotConnectorSignIn {
    return this.signInValue;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  send(call: BotConnectorSettingsRequest): Promise<BotConnectorSettingsResult> {
    if (call.op !== "usage.list") return Promise.resolve({ kind: "not_found" });
    return Promise.resolve({
      kind: "ok",
      answer: {
        op: "usage.list",
        usage: {
          environmentId: "env-a",
          installs: [
            {
              provider: "teams",
              installKey: "own-apps",
              complete: true,
              total: this.bots.length,
              bots: this.bots,
            },
          ],
        },
      },
    });
  }
}

/** Every bot settings request the page queued, in order. */
let openedSettings: unknown[];
let stopWatching: () => void;
let copied: string[];

beforeEach(() => {
  openedSettings = [];
  stopWatching = useBotSettingsDialogStore.subscribe(({ pendingUsage }) => {
    if (pendingUsage !== null)
      openedSettings.push({
        bot: pendingUsage.bot.title,
        tab: pendingUsage.initialTab,
      });
  });
  copied = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: (text: string) => {
        copied.push(text);
        return Promise.resolve();
      },
    },
  });
});

afterEach(() => {
  stopWatching();
  useBotSettingsDialogStore.setState({ pendingUsage: null, target: null });
  localStorage.clear();
});

interface PageOptions {
  /** `null`: the server has no apps of bots' own, so the read is a 404. */
  readonly connection: TeamsConnection | null;
  readonly service: EnvironmentConnectorSummary;
  readonly bots: ConnectorUsageBot[];
  readonly viewer: "editor" | "viewer" | "personal";
  readonly returns: Partial<ConnectorReturnWireOptions>;
  /** The settings page, or the chat's Connect card for Teams. */
  readonly surface: "settings" | "chat";
}

const PAGE: PageOptions = {
  connection: NOT_CONNECTED,
  service: NO_SHARED_APP,
  bots: [],
  viewer: "editor",
  returns: {},
  surface: "settings",
};

function source(viewer: PageOptions["viewer"]) {
  if (viewer !== "personal") return poolSource(viewer);
  const owned = poolSource("owner");
  if (owned.kind !== "pool") throw new Error("poolSource reads the pool");
  return { ...owned, configuration: "personal" as const };
}

async function mount(over: Partial<PageOptions>) {
  const options = { ...PAGE, ...over };
  const held = { connection: options.connection };
  const harness = mountEnvPage({
    servers: () => [],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [] }),
    services: () => ({ connectors: [options.service] }),
  });
  harness.cloudResponses.set(`GET ${CONNECTION_PATH}`, () =>
    held.connection === null
      ? wireJson(404, { code: "not_found" })
      : connectionAnswer(held.connection),
  );
  const { wire, runtime } = await mountConnectorReturns(harness, {
    capabilities: () =>
      wireJson(200, {
        version: 1,
        providers: ["teams"],
        fixedMcpCatalogueIds: [],
        teamsOwnApps: true,
      }),
    ...options.returns,
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <BotConnectorSettingsClientContext
          value={new UsageClient(options.bots)}
        >
          <ConfigurationSourceContext.Provider value={source(options.viewer)}>
            <EnvironmentMcpServersPage
              visit={
                options.surface === "chat"
                  ? {
                      environmentId: "env-a",
                      catalogueId: "teams",
                      onReturn: () => undefined,
                    }
                  : undefined
              }
            />
          </ConfigurationSourceContext.Provider>
        </BotConnectorSettingsClientContext>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  render(<RouterProvider router={router} />, { wrapper: harness.Wrapper });
  return { harness, wire, runtime, held };
}

interface Page {
  readonly harness: TeamPageHarness;
  readonly wire: ConnectorReturnWire;
  readonly held: { connection: TeamsConnection | null };
}

/** The page once Teams is listed and every read has ended. */
async function ready(over: Partial<PageOptions>): Promise<Page> {
  const page = await mount(over);
  await waitFor(() => connectorNamed("Teams"));
  await settled(page.harness);
  return page;
}

const row = (): HTMLElement => connectorNamed("Teams");

/** Every POST that changed the connection, by body. */
function changes({ harness }: Page): unknown[] {
  return harness.cloudRequests
    .filter(
      (call) =>
        call.method === "POST" &&
        new URL(call.url).pathname === CONNECTION_PATH,
    )
    .map((call) => call.body);
}

/** Answers each change by moving the connection to `next`. */
function onChange(page: Page, next: TeamsConnection): void {
  page.harness.cloudResponses.set(`POST ${CONNECTION_PATH}`, () => {
    page.held.connection = next;
    return connectionAnswer(next);
  });
}

async function approvalsStarted(page: Page): Promise<unknown[]> {
  await waitFor(() => expect(page.wire.starts()).toHaveLength(1));
  return page.wire.prepares().map(({ provider, body }) => ({
    provider,
    selection: body.selection,
  }));
}

const tripFor = (approval: string) => [
  {
    provider: "teams",
    selection: { teamsApproval: approval },
  },
];

describe("Teams that isn't connected", () => {
  it("is a tile, and a press starts the own-apps trip alone", async () => {
    const page = await ready({});
    expectTile("Teams");

    await press("Teams", "Connect");

    expect(await approvalsStarted(page)).toMatchObject(tripFor("full"));
  });

  it("offers Copy request while the trip waits, which asks for full access and copies the message", async () => {
    const page = await ready({});
    onChange(page, ASKED);
    await press("Teams", "Connect");
    await waitFor(() => expect(standingOf(row())).toBe("Waiting for Teams"));

    const trouble = await screen.findByRole("button", {
      name: "Having trouble?",
    });
    fireEvent.keyDown(trouble, { key: "Enter" });
    const items = (await screen.findAllByRole("menuitem")).map(
      (item) => item.textContent,
    );
    expect(items.slice(items.indexOf("Copy link"))).toEqual([
      "Copy link",
      "Copy request",
      "Enter return code",
    ]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    await chooseTrouble("Teams", "Copy request");

    await waitFor(() => expect(copied).toEqual([ASK_FULL_MESSAGE]));
    expect(changes(page)).toEqual([{ action: "ask_full" }]);
  });
});

describe("Teams that somebody was asked about", () => {
  it("says so and copies the request with its link", async () => {
    await ready({ connection: ASKED });

    expect(standingOf(row())).toBe("Waiting for a Global admin");
    fireEvent.click(
      within(row()).getByRole("button", { name: "Copy request" }),
    );

    await waitFor(() => expect(copied).toEqual([ASK_FULL_MESSAGE]));
  });

  it("opens the picked bot's Channels only once the trip for less access waits for the browser", async () => {
    const start = Promise.withResolvers<null>();
    const page = await ready({
      connection: ASKED,
      returns: { start: () => start.promise },
    });

    fireEvent.click(
      within(row()).getByRole("button", { name: "Ask for less access" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Pick Reviewer" }));

    expect(await approvalsStarted(page)).toMatchObject(tripFor("submit"));
    expect(openedSettings).toEqual([]);
    await act(async () => {
      start.resolve(null);
      await start.promise;
    });
    await waitFor(() =>
      expect(openedSettings).toEqual([{ bot: "Reviewer", tab: "channels" }]),
    );
  });

  it("cancels once for two quick presses, and is a tile again", async () => {
    const page = await ready({ connection: ASKED });
    onChange(page, NOT_CONNECTED);
    const cancel = within(row()).getByRole("button", {
      name: "Cancel request",
    });

    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(cancel);
        fireEvent.click(cancel);
        await Promise.resolve();
      });
    });
    await waitFor(() => expect(isTile(row())).toBe(true));
    await settled(page.harness);

    expect(changes(page)).toEqual([{ action: "cancel" }]);
  });

  it("shows why a change was refused, until the next press", async () => {
    const page = await ready({ connection: ASKED });
    page.harness.cloudResponses.set(`POST ${CONNECTION_PATH}`, () =>
      wireJson(500, { code: "internal" }),
    );
    const refusal = "Couldn't cancel the request. Try again.";

    await press("Teams", "Cancel request");
    await screen.findByText(refusal);
    onChange(page, NOT_CONNECTED);
    await press("Teams", "Cancel request");

    expect(screen.queryByText(refusal)).toBeNull();
    await waitFor(() => expect(isTile(row())).toBe(true));
  });
});

describe("Teams with a sign-in missing", () => {
  it.each([
    ["approved", "Sign in"],
    ["ended", "Sign in again"],
  ] as const)("offers the viewer's own (%s) as %s", async (reason, label) => {
    const page = await ready({
      connection: { state: "sign_in", reason, name: null, request: null },
    });

    await press("Teams", label);

    expect(await approvalsStarted(page)).toMatchObject(tripFor("sign_in"));
  });

  it("offers somebody else's as a request to copy", async () => {
    await ready({
      connection: {
        state: "sign_in",
        reason: "ended",
        name: "Priya",
        request: request("sign_in"),
      },
    });

    expect(offeredBy(row())).toEqual(["Copy request", "Cancel request"]);
  });
});

describe("Teams that is connected", () => {
  const connectedRow = async (over: Partial<PageOptions>) =>
    ready({ connection: connected({}), ...over });

  it("offers a first bot on the row, and opens the picked one's Channels", async () => {
    await connectedRow({});

    expect(standingOf(row())).toBe("Connected · Acme Corp · No bots yet");
    fireEvent.click(rowButtonNamed("Add a bot to Teams"));
    fireEvent.click(screen.getByRole("button", { name: "Pick Reviewer" }));

    expect(openedSettings).toEqual([{ bot: "Reviewer", tab: "channels" }]);
  });

  it("counts its bots, lists them, and adds another from the menu", async () => {
    await connectedRow({ bots: BOTS });

    fireEvent.click(within(row()).getByRole("button", { name: "3 bots" }));
    for (const { title } of BOTS)
      expect(within(row()).getByText(title)).toBeTruthy();
    expect(rowButton(row(), "Add a bot to Teams")).toBeUndefined();
    await press("Teams", "Add a bot to Teams");
    fireEvent.click(
      await screen.findByRole("button", { name: "Pick Reviewer" }),
    );

    expect(openedSettings).toEqual([{ bot: "Reviewer", tab: "channels" }]);
  });

  it("asks for full access, and then offers to cancel that", async () => {
    const page = await connectedRow({
      connection: connected({ access: "each" }),
      bots: BOTS,
    });
    onChange(
      page,
      connected({
        access: "each",
        fullAsked: { answer: "waiting", request: request("full") },
      }),
    );
    expect(menuOf(row())).toContain("Ask for full access");

    await press("Teams", "Ask for full access");

    await waitFor(() =>
      expect(standingOf(row())).toBe(
        "Connected · Acme Corp · Full access asked for",
      ),
    );
    expect(changes(page)).toEqual([{ action: "ask_full" }]);
    expect(rowButton(row(), "Copy request")).toBeDefined();
    expect(menuOf(row())).toContain("Cancel request");
    expect(menuOf(row())).not.toContain("Ask for full access");
  });

  it.each([
    ["editor", "Disconnect for Acme"],
    ["personal", "Disconnect"],
  ] as const)(
    "names the menu item for %s, and the bots in the window",
    async (viewer, label) => {
      const page = await connectedRow({ bots: BOTS, viewer });
      page.harness.cloudResponses.set(disconnectRoute("teams"), () =>
        wireJson(200, { status: "disconnected" }),
      );

      expect(menuOf(row())).toContain(label);
      await press("Teams", label);
      const question = within(
        screen.getByRole("dialog", { name: "Disconnect Teams?" }),
      );
      expect(
        question.getByText(
          "Reviewer, Support and Docs leave Teams. Added again, they start with no teams.",
        ),
      ).toBeTruthy();
      const confirm = question.getByRole("button", { name: "Disconnect" });
      await holdingNotifications(async () => {
        await act(async () => {
          fireEvent.click(confirm);
          fireEvent.click(confirm);
          await Promise.resolve();
        });
      });
      await settled(page.harness);

      const sent = page.harness.cloudRequests.filter(
        (call) =>
          `${call.method} ${new URL(call.url).pathname}` ===
          disconnectRoute("teams"),
      );
      expect(sent.map((call) => call.body)).toEqual([
        { actionSnapshot: EMPTY_ACTION_SNAPSHOT },
      ]);
    },
  );

  it("shows someone who can't change connectors the line and the bots alone", async () => {
    await connectedRow({ bots: BOTS, viewer: "viewer" });

    expect(standingOf(row())).toBe("Connected · Acme Corp");
    expect(offeredBy(row())).toEqual([]);
    fireEvent.click(within(row()).getByRole("button", { name: "3 bots" }));
    expect(within(row()).getByText("Support")).toBeTruthy();
  });

  it("is found by its organization", async () => {
    await connectedRow({});

    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search connectors" }),
      { target: { value: "acme corp" } },
    );

    expect(listedConnectors()).toEqual({ rows: ["Teams"], tiles: [] });
  });
});

function rowButtonNamed(name: string): HTMLElement {
  return within(row()).getByRole("button", { name });
}

describe("a connection that can't be read", () => {
  /** The page once the connection's read failed. Answers how often it was read. */
  async function unread(alsoFailing: readonly string[]): Promise<() => number> {
    const page = await mount({});
    let reads = 0;
    page.harness.cloudResponses.set(`GET ${CONNECTION_PATH}`, () => {
      reads += 1;
      return wireJson(500, { code: "internal" });
    });
    for (const path of alsoFailing)
      page.harness.cloudResponses.set(`GET ${path}`, () =>
        wireJson(500, { code: "internal" }),
      );
    await act(() => page.harness.queryClient.resetQueries());
    await screen.findByRole("button", { name: "Retry" });
    await settled(page.harness);
    return () => reads;
  }

  it("leaves Teams out, says so, and reads again on Retry", async () => {
    const reads = await unread([]);
    expect(connectorsNamed("Teams")).toEqual([]);
    const before = reads();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(reads()).toBe(before + 1));
  });

  it("says so once where the services can't be read either", async () => {
    await unread([CONNECTOR_SERVICES_PATH]);

    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
    expect(connectorsNamed("Teams")).toEqual([]);
  });
});

describe("the shared app with no connection for own apps", () => {
  it("says setup is unfinished and reconnects with the own-apps trip", async () => {
    const page = await ready({ service: SHARED_APP });

    expect(standingOf(row())).toBe("Setup not finished");
    expect(offeredBy(row())).not.toContain("Add to a team");

    await press("Teams", "Reconnect");

    expect(await approvalsStarted(page)).toMatchObject(tripFor("full"));
  });
});

describe("the chat's Connect card for Teams", () => {
  const awaitingApproval: EnvironmentConnectorSummary = {
    ...SHARED_APP,
    events: {
      status: "awaiting_approval",
      installs: (SHARED_APP.events?.installs ?? []).map((install) => ({
        ...install,
        status: "awaiting_approval",
      })),
    },
  };

  /** The card once it can continue and every read has ended. */
  async function card(connection: TeamsConnection | null): Promise<Page> {
    const page = await mount({
      connection,
      service: awaitingApproval,
      surface: "chat",
    });
    await screen.findByRole("button", { name: "Continue in browser" });
    await settled(page.harness);
    return page;
  }

  it("says who it waits for, copies the request, and can still continue", async () => {
    await card(ASKED);

    expect(screen.getByText("Waiting for a Global admin")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Continue in browser" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy request" }));

    await waitFor(() => expect(copied).toEqual([ASK_FULL_MESSAGE]));
  });

  it("says nothing about an admin where the server has no apps of bots' own", async () => {
    const page = await card(null);

    expect(
      page.harness.cloudRequests.map((call) => new URL(call.url).pathname),
    ).toContain(CONNECTION_PATH);
    expect(screen.queryByText(/admin/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy request" })).toBeNull();
  });
});

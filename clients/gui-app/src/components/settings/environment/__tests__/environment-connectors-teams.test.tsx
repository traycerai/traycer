import { emptyConnectorUsage } from "@/__tests__/empty-connector-usage";
import { setupConnectorUser } from "@/__tests__/connector-user";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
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
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { ConfigurationSourceContext } from "../configuration-source";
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
  wireRefusal,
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

// The New bot window's tasks and the one it holds; its first message is real.
vi.mock("@/hooks/home/use-history-query", async () => {
  const { historyTask } =
    await import("@/components/epics/__tests__/history-item-fixture");
  const task = historyTask("task-release", "Ship the release", {
    permissionRole: "owner",
  });
  return {
    useHistoryQuery: () => ({
      data: { items: [task] },
      hasNextPage: false,
      isFetchingNextPage: false,
      isPending: false,
      cloudPagePending: false,
      error: null,
      fetchNextPage: vi.fn<() => void>(),
      refetch: () => Promise.resolve(undefined),
    }),
  };
});
vi.mock("@/components/task-bots/use-usage-bot-status", () => ({
  useHeldTaskStatus: () => "ready",
}));
vi.mock("../held-task-session", () => ({
  HeldTaskSession: (props: { readonly children: ReactNode }) => props.children,
}));

// The bot's settings need its task; which bot opens, and on which tab, doesn't.
vi.mock("../bot-over-settings", () => ({ BotOverSettings: () => null }));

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

const AWAITING_APPROVAL: EnvironmentConnectorSummary = {
  ...SHARED_APP,
  events: {
    status: "awaiting_approval",
    installs: (SHARED_APP.events?.installs ?? []).map((install) => ({
      ...install,
      status: "awaiting_approval",
    })),
  },
};
const OTHER_ORGANIZATION = "Sign in with the organization that's connected";
/** The person signed in with another organization than the one connected. */
const refusedTrip: Partial<ConnectorReturnWireOptions> = {
  prepare: () => wireRefusal(409, "connector_account_mismatch", null),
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

type Usage = ConnectorUsageResponse["installs"];

/** What the server holds, which a test can change while the page is open. */
interface Held {
  connection: TeamsConnection | null;
  service: EnvironmentConnectorSummary;
  /** Holds the next answers about the bots back, after the page is open. */
  usageHold: Promise<void>;
}

/** The server counts bots' own apps once they can be connected. */
function usageOf(held: Held, { bots, more, sharedBots }: PageOptions): Usage {
  const own: Usage =
    held.connection?.state === "connected"
      ? [
          {
            provider: "teams",
            installKey: "own-apps",
            complete: true,
            total: bots.length,
            bots,
            ...(more === null ? {} : { more }),
          },
        ]
      : [];
  const shared: Usage =
    sharedBots === null
      ? []
      : [
          {
            provider: "teams",
            installKey: "shared-install",
            complete: true,
            total: sharedBots.length,
            bots: sharedBots,
          },
        ];
  return [...own, ...shared];
}

class UsageClient implements BotConnectorSettingsClient {
  private readonly signInValue: BotConnectorSignIn = {
    identity: TEAM_TEST_VIEWER,
    session: 1,
    credential: 1,
  };

  constructor(private readonly installs: () => Promise<Usage>) {}

  signIn(): BotConnectorSignIn {
    return this.signInValue;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  async send(
    call: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (call.op === "bots.list")
      return {
        kind: "ok",
        answer: {
          op: "bots.list",
          bots: PICKS.map((bot) => ({ ...bot, taskTitle: "Ship it" })),
        },
      };
    if (call.op !== "usage.list") return { kind: "not_found" };
    if (call.part === "github") return emptyConnectorUsage(call.environmentId);
    return {
      kind: "ok",
      answer: {
        op: "usage.list",
        usage: { environmentId: "env-a", installs: await this.installs() },
      },
    };
  }
}

/** Every bot settings request the page queued, in order. */
let openedSettings: unknown[];
let stopWatching: () => void;
let copied: string[];

beforeEach(() => {
  openedSettings = [];
  stopWatching = useBotSettingsDialogStore.subscribe(({ target }, before) => {
    if (target !== null && target.opening !== before.target?.opening)
      openedSettings.push({
        bot:
          [...PICKS, ...BOTS].find((bot) => bot.botChatId === target.botChatId)
            ?.title ?? target.botChatId,
        tab: target.initialTab,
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
  /** Bots the answer counts without naming. `null`: the server counts none. */
  readonly more: number | null;
  /** `null`: there is no shared app. */
  readonly sharedBots: ConnectorUsageBot[] | null;
  /** Holds the answer about the bots back. */
  readonly usageReady: Promise<void>;
  readonly viewer: "editor" | "viewer" | "personal";
  readonly returns: Partial<ConnectorReturnWireOptions>;
  /** The settings page, or the chat's Connect card for Teams. */
  readonly surface: "settings" | "chat";
  readonly onReturn: (connected: boolean) => void;
}

const PAGE: PageOptions = {
  connection: NOT_CONNECTED,
  service: NO_SHARED_APP,
  bots: [],
  more: 0,
  sharedBots: null,
  usageReady: Promise.resolve(),
  viewer: "editor",
  returns: {},
  surface: "settings",
  onReturn: () => undefined,
};

function source(viewer: PageOptions["viewer"]) {
  if (viewer !== "personal") return poolSource(viewer);
  const owned = poolSource("owner");
  if (owned.kind !== "pool") throw new Error("poolSource reads the pool");
  return { ...owned, configuration: "personal" as const };
}

async function mount(over: Partial<PageOptions>) {
  const options = { ...PAGE, ...over };
  const { connection, service } = options;
  const held: Held = { connection, service, usageHold: Promise.resolve() };
  const harness = mountEnvPage({
    servers: () => [],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [] }),
    services: () => ({ connectors: [held.service] }),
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
  // The app's own freshness: coming back to the window alone reads no services.
  const { queryClient } = harness;
  queryClient.setDefaultOptions({
    queries: {
      ...queryClient.getDefaultOptions().queries,
      staleTime: 60_000,
      retryDelay: 0,
    },
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <BotConnectorSettingsClientContext
          value={
            new UsageClient(async () => {
              await options.usageReady;
              await held.usageHold;
              return usageOf(held, options);
            })
          }
        >
          <ConfigurationSourceContext.Provider value={source(options.viewer)}>
            <EnvironmentMcpServersPage
              visit={
                options.surface === "chat"
                  ? {
                      environmentId: "env-a",
                      catalogueId: "teams",
                      claimStart: () => false,
                      onReturn: options.onReturn,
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
  readonly held: Held;
}

/** The page once Teams is listed and every read has ended. */
async function ready(over: Partial<PageOptions>): Promise<Page> {
  const page = await mount(over);
  await waitFor(() => connectorNamed("Teams"));
  await settled(page.harness);
  return page;
}

const row = (): HTMLElement => connectorNamed("Teams");

/** Presses `button`, which opens the environment's bots, and picks one. */
async function pickReviewer(button: HTMLElement): Promise<void> {
  await setupConnectorUser().click(button);
  await setupConnectorUser().click(
    await screen.findByRole("menuitem", { name: /Reviewer/ }),
  );
}

/** The bot each environment is adding to Teams, as it is kept. */
function beingAdded(): unknown {
  const kept = localStorage.getItem(persistKey(STORE_KEYS.teamsAdding));
  return kept === null
    ? null
    : z
        .object({ state: z.object({ adding: z.unknown() }) })
        .parse(JSON.parse(kept)).state.adding;
}

const REVIEWER_ADDING = { "env-a": JSON.stringify(["task-r", "chat-r"]) };

/** How often the page read the services. */
function servicesReads({ harness }: Page): number {
  return harness.cloudRequests.filter(
    ({ method, url }) =>
      method === "GET" && new URL(url).pathname === CONNECTOR_SERVICES_PATH,
  ).length;
}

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
    await waitFor(() =>
      expect(standingOf(row())).toBe("Finish connecting in your browser"),
    );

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

    await pickReviewer(
      within(row()).getByRole("button", { name: "Ask for less access" }),
    );

    expect(beingAdded()).toEqual(REVIEWER_ADDING);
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

  it("adds no bot while a connected row misses a sign-in", async () => {
    await ready({
      connection: connected({
        signIn: { reason: "ended", name: "Priya", request: request("sign_in") },
      }),
      bots: BOTS,
    });

    expect(rowButton(row(), "Add a bot")).toBeUndefined();
    expect(rowButton(row(), "Copy request")).toBeDefined();
  });

  it.each<readonly [string, TeamsConnection, string]>([
    [
      "asked",
      { state: "asked", answer: "waiting", request: null },
      "Waiting for approval",
    ],
    [
      "sign_in",
      { state: "sign_in", reason: "approved", name: "Priya", request: null },
      "Approved · Priya still has to sign in",
    ],
  ])(
    "shows %s without Copy request or Cancel when the viewer can't change connectors",
    async (_label, connection, line) => {
      await ready({ connection, viewer: "viewer" });

      expect(standingOf(row())).toBe(line);
      expect(offeredBy(row())).toEqual([]);
    },
  );
});

/** The question Disconnect asks first. */
function disconnectQuestion() {
  return within(screen.getByRole("dialog", { name: "Disconnect Teams?" }));
}

describe("Teams that is connected", () => {
  const connectedRow = async (over: Partial<PageOptions>) =>
    ready({ connection: connected({}), ...over });

  it("offers a first bot on the row, and opens the picked one's Channels", async () => {
    await connectedRow({});

    expect(standingOf(row())).toBe("Connected · Acme Corp · No bots yet");
    await pickReviewer(rowButtonNamed("Add a bot"));

    expect(openedSettings).toEqual([{ bot: "Reviewer", tab: "channels" }]);
    expect(beingAdded()).toEqual(REVIEWER_ADDING);
  });

  it("offers New bot beside the environment's bots, with a first message about Teams", async () => {
    await connectedRow({});

    await setupConnectorUser().click(rowButtonNamed("Add a bot"));
    expect(
      await screen.findByRole("menuitem", { name: /Reviewer/ }),
    ).toBeTruthy();
    await setupConnectorUser().click(
      screen.getByRole("menuitem", { name: "New bot" }),
    );
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "Ship the release" }),
    );

    const firstMessage = await screen.findByRole<HTMLTextAreaElement>(
      "textbox",
      { name: "First message" },
    );
    expect(firstMessage.value).toBe(
      "Add yourself to Microsoft Teams, in Acme Corp.",
    );
    expect(firstMessage.selectionStart).toBe(0);
    expect(firstMessage.selectionEnd).toBe(firstMessage.value.length);
  });

  it("still adds a bot while full access is asked for", async () => {
    await connectedRow({
      connection: connected({
        access: "each",
        fullAsked: { answer: "waiting", request: request("full") },
      }),
      bots: BOTS,
    });

    await pickReviewer(rowButtonNamed("Add a bot"));

    expect(openedSettings).toEqual([{ bot: "Reviewer", tab: "channels" }]);
    expect(beingAdded()).toEqual(REVIEWER_ADDING);
  });

  it("counts its bots, lists them, and adds another under the list", async () => {
    await connectedRow({ bots: BOTS });
    expect(rowButton(row(), "Add a bot")).toBeDefined();

    await setupConnectorUser().click(rowButtonNamed("3 bots"));
    for (const { title } of BOTS)
      expect(
        within(row()).getByRole("button", { name: `Edit ${title}` }),
      ).toBeTruthy();
    await pickReviewer(rowButtonNamed("Add a bot"));

    expect(openedSettings).toEqual([{ bot: "Reviewer", tab: "channels" }]);
    expect(beingAdded()).toEqual(REVIEWER_ADDING);
  });

  it("keeps its bots listed while who uses it is read again", async () => {
    const page = await connectedRow({ bots: BOTS });
    await setupConnectorUser().click(rowButtonNamed("3 bots"));
    const again = Promise.withResolvers<void>();
    page.held.usageHold = again.promise;

    act(() => {
      void page.harness.queryClient.invalidateQueries();
    });

    expect(
      within(row()).getByRole("button", { name: "Edit Reviewer" }),
    ).toBeTruthy();
    await act(async () => {
      again.resolve();
      await again.promise;
    });
    await settled(page.harness);
    expect(
      within(row()).getByRole("button", { name: "Edit Reviewer" }),
    ).toBeTruthy();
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
      const question = disconnectQuestion();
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

  it("counts bots it can't name, with no way to open one", async () => {
    await connectedRow({ bots: [], more: 2 });

    await setupConnectorUser().click(rowButtonNamed("2 bots"));

    expect(within(row()).getAllByText("2 bots")).toHaveLength(2);
    expect(within(row()).queryByRole("button", { name: /^Edit / })).toBeNull();
    expect(rowButton(row(), "Add a bot")).toBeDefined();
  });

  it("counts the bots the server doesn't name, in the list and in the question", async () => {
    await connectedRow({ bots: BOTS.slice(0, 2), more: 2 });

    expect(standingOf(row())).toBe("Connected · Acme Corp");
    await setupConnectorUser().click(rowButtonNamed("4 bots"));
    expect(screen.getByText("2 more bots")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(2);
    await press("Teams", "Disconnect for Acme");

    expect(
      disconnectQuestion().getByText(
        "Reviewer, Support and 2 more bots leave Teams. Added again, they start with no teams.",
      ),
    ).toBeTruthy();
  });

  it("claims no empty connection where the server doesn't count every bot", async () => {
    await connectedRow({ more: null });

    expect(standingOf(row())).toBe("Connected · Acme Corp");
  });

  it("names the bots in the question once they are read", async () => {
    const usage = Promise.withResolvers<void>();
    const page = await mount({
      connection: connected({}),
      bots: BOTS,
      usageReady: usage.promise,
    });
    await press("Teams", "Disconnect for Acme");
    const question = disconnectQuestion();
    expect(question.getByText(/^Its bots leave Teams\./)).toBeTruthy();

    await act(async () => {
      usage.resolve();
      await usage.promise;
    });
    await settled(page.harness);

    expect(
      question.getByText(/^Reviewer, Support and Docs leave Teams\./),
    ).toBeTruthy();
  });

  it("says why signing in again failed", async () => {
    await connectedRow({
      connection: connected({
        signIn: { reason: "ended", name: null, request: null },
      }),
      returns: refusedTrip,
    });

    await press("Teams", "Sign in again");

    await waitFor(() => expect(standingOf(row())).toBe(OTHER_ORGANIZATION));
  });

  it("shows someone who can't change connectors the line and the bots alone", async () => {
    await connectedRow({ bots: BOTS, viewer: "viewer" });

    expect(standingOf(row())).toBe("Connected · Acme Corp");
    expect(offeredBy(row())).toEqual([]);
    expect(rowButton(row(), "3 bots")).toBeDefined();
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
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search connectors" }),
      { target: { value: "Teams" } },
    );
    expect(screen.queryByText("No matches")).toBeNull();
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
  it("keeps the shared Teams row without a Retry notice when only the Teams read is refused", async () => {
    const page = await mount({ service: SHARED_APP });
    page.harness.cloudResponses.set(`GET ${CONNECTION_PATH}`, () =>
      wireJson(404, { code: "environment_not_found" }),
    );
    await act(() => page.harness.queryClient.resetQueries());
    await waitFor(() => expect(standingOf(row())).toBe("Connected · Acme"));
    await settled(page.harness);
    expect(offeredBy(row())).toEqual(["Add to a team", "Disconnect for Acme"]);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("is connected, and reconnects with the own-apps trip", async () => {
    const page = await ready({ service: SHARED_APP });

    expect(standingOf(row())).toBe("Connected · Acme");
    expect(offeredBy(row())).toEqual(["Reconnect", "Disconnect for Acme"]);

    await press("Teams", "Reconnect");

    expect(await approvalsStarted(page)).toMatchObject(tripFor("full"));
  });

  it("says why reconnecting failed", async () => {
    await ready({ service: SHARED_APP, returns: refusedTrip });

    await press("Teams", "Reconnect");

    await waitFor(() => expect(standingOf(row())).toBe(OTHER_ORGANIZATION));
  });

  it("shows someone who can't change connectors the line alone", async () => {
    await ready({ service: SHARED_APP, viewer: "viewer" });

    expect(standingOf(row())).toBe("Connected · Acme");
    expect(offeredBy(row())).toEqual([]);
  });

  it("keeps its bots and Disconnect while the new connection is asked for", async () => {
    await ready({
      connection: ASKED,
      service: AWAITING_APPROVAL,
      sharedBots: BOTS,
    });

    expect(standingOf(row())).toBe("Waiting for a Global admin");
    expect(offeredBy(row())).toEqual([
      "Copy request",
      "Cancel request",
      "Disconnect for Acme",
    ]);
    expect(rowButton(row(), "Ask for less access")).toBeDefined();
    await setupConnectorUser().click(rowButtonNamed("3 bots"));
    expect(screen.getByRole("button", { name: "Edit Support" })).toBeTruthy();
    // The new connection isn't there yet to add a bot to.
    expect(rowButton(row(), "Add a bot")).toBeUndefined();
    await press("Teams", "Disconnect for Acme");

    expect(
      disconnectQuestion().getByText("Bots in Acme stop working with Teams."),
    ).toBeTruthy();
  });

  it("keeps Disconnect even when the shared app has no bots yet", async () => {
    await ready({
      connection: ASKED,
      service: AWAITING_APPROVAL,
      sharedBots: [],
    });

    expect(offeredBy(row())).toEqual([
      "Copy request",
      "Cancel request",
      "Disconnect for Acme",
    ]);
    expect(rowButton(row(), "Ask for less access")).toBeDefined();
  });

  it("offers no Disconnect where only the new connection is asked for", async () => {
    await ready({ connection: ASKED, service: AWAITING_APPROVAL });

    expect(offeredBy(row())).toEqual(["Copy request", "Cancel request"]);
    expect(rowButton(row(), "Ask for less access")).toBeDefined();
  });
});

describe("an administrator's approval while the page is open", () => {
  /** The approval lands, and the person comes back to the window. */
  async function approve({ held, harness }: Page): Promise<void> {
    held.connection = connected({});
    held.service = SHARED_APP;
    await act(async () => {
      window.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    await settled(harness);
  }

  it("reads the services and the bots again", async () => {
    const page = await ready({ connection: ASKED, service: AWAITING_APPROVAL });

    await approve(page);

    await waitFor(() =>
      expect(standingOf(row())).toBe("Connected · Acme Corp · No bots yet"),
    );
  });

  it("reads the services again once full access is approved", async () => {
    const page = await ready({
      connection: connected({
        access: "each",
        fullAsked: { answer: "waiting", request: request("full") },
      }),
      service: SHARED_APP,
    });
    const before = servicesReads(page);

    await approve(page);

    await waitFor(() =>
      expect(standingOf(row())).toBe("Connected · Acme Corp · No bots yet"),
    );
    expect(servicesReads(page)).toBe(before + 1);
  });

  it.each<readonly [string, TeamsConnection, string]>([
    ["the first approval", ASKED, "Waiting for a Global admin"],
    [
      "a sign-in that ended",
      connected({
        signIn: { reason: "ended", name: "Priya", request: request("sign_in") },
      }),
      "Connected · Acme Corp · Priya's sign-in ended",
    ],
  ])(
    "ends the chat's Connect card after %s",
    async (_label, connection, line) => {
      const onReturn = vi.fn<(connected: boolean) => void>();
      const page = await mount({
        connection,
        service: AWAITING_APPROVAL,
        surface: "chat",
        onReturn,
      });
      await waitFor(() =>
        expect(
          document.querySelector('[data-connector-status="Teams"]')
            ?.textContent,
        ).toBe(line),
      );
      await settled(page.harness);

      await approve(page);

      await waitFor(() => expect(onReturn.mock.calls).toEqual([[true]]));
    },
  );
});

describe("the chat's Connect card for Teams", () => {
  /** The card once it can continue and every read has ended. */
  async function card(connection: TeamsConnection | null): Promise<Page> {
    const page = await mount({
      connection,
      service: AWAITING_APPROVAL,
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

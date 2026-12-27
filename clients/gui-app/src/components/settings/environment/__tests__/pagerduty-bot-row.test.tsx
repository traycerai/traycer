import { setupConnectorUser } from "@/__tests__/connector-user";
import "../../../../../__tests__/test-browser-apis";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { PagerDutyTestReport } from "@traycer-clients/shared/environment/pagerduty-test";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  ConnectorBindingDetails,
  ConnectorReceivedEvent,
  ConnectorScopeCounts,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  CONNECTOR_ACCESS_ENDED,
  type EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { formatMessageTime } from "@/lib/relative-time";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { connectorNamed, standingOf } from "./connector-list-test-support";
import { CONNECTOR_SERVICES_PATH } from "./environment-connectors-support";
import {
  EVENTS_INSTALL_KEY,
  connectedEvents,
} from "./environment-connectors-plain-row-fixtures";
import {
  SLACK_OWNERSHIP_GENERATION,
  mountServiceRows,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  TEAM_TEST_VIEWER,
  resetTeamPageHarness,
} from "./team-configuration-test-support";

const opening = vi.hoisted((): { chat: unknown; readonly drafted: Mock } => ({
  chat: null,
  drafted: vi.fn(),
}));

vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  navigateToTabIntent: () => true,
}));
vi.mock("@/components/task-bots/task-panel/when-task-chat-ready", () => ({
  whenTaskChatReady: (
    _taskId: string,
    _chatId: string,
    run: (handle: unknown, chat: unknown) => void,
  ) =>
    run(
      {
        hostId: "host-a",
        store: { getState: () => ({ chatRecordStarters: {} }) },
      },
      opening.chat,
    ),
}));
vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openTaskChat: () => true,
    openBotWithDraft: opening.drafted,
  }),
);

const BOT: ConnectorUsageBot = {
  taskId: "task-a",
  botOwnerKey: "owner-a",
  botChatId: "chat-a",
  title: "Build bot",
};
const BOT_KEY = {
  taskId: BOT.taskId,
  botOwnerKey: BOT.botOwnerKey,
  botChatId: BOT.botChatId,
};
const LINE = "All services · Incident triggered · High and low urgency";
const AT = "2026-01-05T10:00:00.000Z";
const LAST_EVENT = { at: AT, deliveryId: "delivery-a" };
const WEBHOOK = `${CONNECTOR_SERVICES_PATH}/pagerduty/webhook`;

function listening(bot: Partial<ConnectorUsageBot>): ConnectorUsageBot {
  return {
    ...BOT,
    triggers: [{ bindingId: "binding-a", line: LINE }],
    ...bot,
  };
}

function clock(at: string): string {
  return formatMessageTime(Date.parse(at), Date.now());
}

function service({
  provider,
  accessEnded,
}: Pick<Cloud, "provider" | "accessEnded">): EnvironmentConnectorSummary {
  const connected = connectedEvents("pagerduty");
  const status = accessEnded ? "disconnected" : "connected";
  return {
    catalogueId: provider,
    tools: null,
    events: {
      status,
      installs: (connected.events?.installs ?? []).map((install) => ({
        ...install,
        ...(accessEnded && { status, statusReason: CONNECTOR_ACCESS_ENDED }),
        provider,
        vendorAccountLabel: "acme",
      })),
    },
    actionSnapshot: connected.actionSnapshot,
  };
}

interface Cloud {
  readonly provider: "pagerduty" | "sentry";
  /** Whether Sentry is connected as well. */
  readonly sentryToo: boolean;
  readonly role: "editor" | "viewer";
  bots: ConnectorUsageBot[];
  /** By the `before` asked with; the first page is under "". */
  readonly pages: Readonly<
    Record<
      string,
      { readonly received: ConnectorReceivedEvent[]; next: string | null }
    >
  >;
  readonly week: Pick<ConnectorScopeCounts, "byLevel" | "orMore">;
  readonly refuseCreate: boolean;
  /** The trigger is stored, but the create answer is lost. */
  readonly loseCreateAnswer: boolean;
  /** A matching binding made by someone else, with a different id. */
  externalBinding: ConnectorBindingDetails | null;
  /** The triggers that a Resume is refused for. */
  refuseResume: readonly string[];
  readonly accessEnded: boolean;
  readonly computer: ConnectorUsageBot["computer"] | null;
  /** What a read of the bots waits for. */
  held: Promise<void>;
  /** What adding a trigger waits for. */
  readonly addHeld: Promise<void>;
}

const CLOUD: Cloud = {
  provider: "pagerduty",
  sentryToo: false,
  role: "editor",
  bots: [],
  pages: {},
  week: { byLevel: { high: 4, low: 27 } },
  refuseCreate: false,
  loseCreateAnswer: false,
  externalBinding: null,
  refuseResume: [],
  accessEnded: false,
  computer: null,
  held: Promise.resolve(),
  addHeld: Promise.resolve(),
};

function botClient(cloud: Cloud) {
  const requests: BotConnectorSettingsRequest[] = [];
  const signIn = { identity: TEAM_TEST_VIEWER, session: 1, credential: 1 };
  let added: ConnectorBindingDetails | null = null;
  const paused = new Map(
    cloud.bots
      .filter((bot) => bot.paused)
      .flatMap((bot) => bot.triggers ?? [])
      .map(({ bindingId }): [string, ConnectorBindingDetails] => [
        bindingId,
        {
          ...BOT_KEY,
          id: bindingId,
          provider: "pagerduty",
          installKey: EVENTS_INSTALL_KEY,
          scopeKey: "all",
          triggers: [{ kind: "incident.triggered", parameters: {} }],
          createdByUserId: "user-a",
          createdAt: AT,
          updatedAt: AT,
          paused: true,
          origin: "manual",
        },
      ]),
  );
  const ok = (
    answer: Extract<BotConnectorSettingsResult, { kind: "ok" }>["answer"],
  ): Promise<BotConnectorSettingsResult> =>
    Promise.resolve({ kind: "ok", answer });
  const createBinding = async (
    request: Extract<BotConnectorSettingsRequest, { op: "bindings.create" }>,
  ): Promise<BotConnectorSettingsResult> => {
    await cloud.addHeld;
    if (cloud.refuseCreate) return { kind: "forbidden" };
    added = { ...request.binding, paused: false, origin: "manual" };
    cloud.bots = [
      ...cloud.bots,
      {
        ...BOT,
        ...(cloud.computer === null ? {} : { computer: cloud.computer }),
        lastEvent: null,
        triggers: [
          { bindingId: request.binding.id, line: LINE, answers: null },
        ],
      },
    ];
    return cloud.loseCreateAnswer
      ? { kind: "unavailable" }
      : ok({ op: "bindings.create", binding: added });
  };
  const client: BotConnectorSettingsClient = {
    signIn: () => signIn,
    subscribe: () => () => undefined,
    send: async (request) => {
      requests.push(request);
      switch (request.op) {
        case "usage.list":
          await cloud.held;
          return ok({
            op: "usage.list",
            usage: {
              environmentId: "env-a",
              installs: [
                {
                  provider: cloud.provider,
                  installKey: EVENTS_INSTALL_KEY,
                  ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
                  complete: true,
                  total: cloud.bots.length,
                  bots: cloud.bots,
                },
                ...(cloud.sentryToo
                  ? [
                      {
                        provider: "sentry" as const,
                        installKey: EVENTS_INSTALL_KEY,
                        ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
                        complete: true as const,
                        total: 0,
                        bots: [],
                      },
                    ]
                  : []),
              ],
            },
          });
        case "bots.list":
          return ok({
            op: "bots.list",
            bots: [{ ...BOT, taskTitle: "Checkout" }],
          });
        case "options.list":
          return ok({
            op: "options.list",
            page: {
              options: [
                { key: "service:PCHECK", label: "checkout-api" },
                { key: "service:PPAY", label: "payments" },
              ],
              nextCursor: null,
            },
          });
        case "bindings.create":
          return createBinding(request);
        case "bindings.list":
          return ok({
            op: "bindings.list",
            bindings: [
              ...(added === null ? [] : [added]),
              ...(cloud.externalBinding === null
                ? []
                : [cloud.externalBinding]),
              ...paused.values(),
            ],
            supportsPause: true,
          });
        case "bindings.state": {
          const { bindingId } = request.write;
          const binding = paused.get(bindingId);
          if (cloud.refuseResume.includes(bindingId) || binding === undefined)
            return { kind: "forbidden" };
          paused.delete(bindingId);
          // As the server has it: beside one that runs, no paused one is named.
          cloud.bots = cloud.bots.map(({ paused: _paused, ...bot }) => ({
            ...bot,
            triggers: bot.triggers?.filter(
              (line) => !paused.has(line.bindingId),
            ),
          }));
          return ok({
            op: "bindings.state",
            binding: { ...binding, paused: request.write.paused },
          });
        }
        case "bindings.remove":
          added = null;
          cloud.bots = cloud.bots.filter(({ title }) => title !== BOT.title);
          return ok({ op: "bindings.remove" });
        case "counts.list":
          return ok({
            op: "counts.list",
            counts: [
              { scopeKey: "all", week: null, open: null, ...cloud.week },
            ],
          });
        case "received.list": {
          const page = cloud.pages[request.query.before ?? ""];
          return ok({ op: "received.list", page });
        }
        default:
          return { kind: "not_found" };
      }
    },
  };
  const sent = (op: BotConnectorSettingsRequest["op"]) =>
    requests.filter((request) => request.op === op);
  return { client, sent };
}

/** The Connectors page with one connected service and the bots that use it. */
async function draw(
  given: Partial<Cloud>,
  webhook: (() => PagerDutyTestReport) | null,
) {
  const cloud: Cloud = { ...CLOUD, ...given };
  const server = botClient(cloud);
  const harness = mountServiceRows(cloud.role, () => [
    service(cloud),
    ...(cloud.sentryToo
      ? [service({ provider: "sentry", accessEnded: false })]
      : []),
  ]);
  if (webhook !== null)
    harness.cloudResponses.set(`GET ${WEBHOOK}`, () => answered(webhook()));
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <harness.Wrapper>
          <BotConnectorSettingsClientContext value={server.client}>
            <EnvironmentMcpServersPage />
          </BotConnectorSettingsClientContext>
        </harness.Wrapper>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  render(<RouterProvider router={router} />);
  return { cloud, harness, server };
}

function answered(report: PagerDutyTestReport): EnvironmentTransportAnswer {
  return { status: 200, text: JSON.stringify(report) };
}

/** Opens the list of a row's bots and returns the one bot's line. */
async function openBot(connector: string): Promise<HTMLElement> {
  await setupConnectorUser().click(
    await screen.findByRole("button", { name: /^1 bot$/u }),
  );
  const title = await within(connectorNamed(connector)).findByText(BOT.title);
  const item = title.closest("li");
  if (item === null) throw new Error("The bot has no line.");
  return item;
}

/** Opens "Add a bot" and returns the one bot in it. */
async function botToPick(row: "option" | "menuitem"): Promise<HTMLElement> {
  await setupConnectorUser().click(
    await screen.findByRole("button", { name: "Add a bot" }),
  );
  return screen.findByRole(row, { name: /Build bot/u });
}

/** Picks the one bot in PagerDuty's "Add a bot". */
async function addToBot(): Promise<void> {
  await setupConnectorUser().click(await botToPick("option"));
  const options = await screen.findAllByRole("option");
  expect(options.at(-1)?.textContent).toBe("All services");
  await setupConnectorUser().click(
    await screen.findByRole("option", { name: "checkout-api" }),
  );
}

afterEach(() => {
  cleanup();
  closeBotSettings();
  resetTeamPageHarness();
  useSelectionAuthorityStore.getState().reset();
  useAuthStore.setState({ profile: null });
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
  opening.drafted.mockClear();
  vi.restoreAllMocks();
});

describe("where a PagerDuty bot's answers go", () => {
  it.each([
    {
      when: "the bot wrote where",
      provider: "pagerduty" as const,
      answers: { answers: "a note on the incident" },
      says: ["Answers: a note on the incident"],
    },
    {
      when: "it wrote nothing",
      provider: "pagerduty" as const,
      answers: { answers: null },
      says: ["Answers: in its chat"],
    },
    {
      when: "an older server leaves it out",
      provider: "pagerduty" as const,
      answers: {},
      says: [],
    },
    {
      when: "the service is Sentry",
      provider: "sentry" as const,
      answers: { answers: "a note on the incident" },
      says: [],
    },
  ])("is said right when $when", async ({ provider, answers, says }) => {
    await draw(
      {
        provider,
        bots: [
          listening({
            triggers: [{ bindingId: "binding-a", line: LINE, ...answers }],
          }),
        ],
      },
      null,
    );

    const bot = await openBot(provider === "sentry" ? "Sentry" : "PagerDuty");

    expect(
      within(bot)
        .queryAllByText(/^Answers:/u)
        .map((line) => line.textContent),
    ).toEqual(says);
  });
});

describe("what a bot received from PagerDuty", () => {
  const now = Date.now();
  const event = (
    over: Partial<ConnectorReceivedEvent>,
  ): ConnectorReceivedEvent => ({
    deliveryId: "delivery-a",
    at: new Date(now).toISOString(),
    title: "Checkout is failing",
    level: "high",
    place: "checkout-api",
    chatId: "thread-1",
    ...over,
  });
  const pages = {
    "": { received: [event({})], next: "cursor-2" },
    "cursor-2": {
      received: [
        event({
          deliveryId: "delivery-b",
          at: new Date(now - 24 * 60 * 60_000).toISOString(),
          title: "Queue is stuck",
          level: null,
          place: null,
          chatId: undefined,
        }),
      ],
      next: null,
    },
  };

  async function openReceived(shown: Cloud["pages"]) {
    const drawn = await draw(
      { bots: [listening({ lastEvent: LAST_EVENT })], pages: shown },
      null,
    );
    const bot = await openBot("PagerDuty");
    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: `Last incident ${clock(AT)}` }),
    );
    const list = await screen.findByRole("dialog", {
      name: "What Build bot received",
    });
    await within(list).findAllByText("Checkout is failing");
    return { ...drawn, list };
  }

  it("lists a page at a time, with older ones until there are none", async () => {
    const { server, list } = await openReceived(pages);
    const rows = () =>
      within(list)
        .getAllByRole("listitem")
        .map((row) => row.textContent);
    // An older server doesn't say what happened.
    const first = `${clock(new Date(now).toISOString())}Checkout is failingHigh · checkout-api`;
    expect(rows()).toEqual([first]);

    await setupConnectorUser().click(
      within(list).getByRole("button", { name: "Show older" }),
    );

    await within(list).findByText("Queue is stuck");
    expect(rows()).toEqual([first, "YesterdayQueue is stuck"]);
    expect(
      within(list).queryByRole("button", { name: "Show older" }),
    ).toBeNull();
    // A row whose chat this person can't open is no button.
    expect(
      within(list).getByText("Queue is stuck").closest("button"),
    ).toBeNull();
    const query = {
      ...BOT_KEY,
      environmentId: "env-a",
      provider: "pagerduty",
      installKey: EVENTS_INSTALL_KEY,
    };
    expect(server.sent("received.list")).toEqual([
      { op: "received.list", query },
      { op: "received.list", query: { ...query, before: "cursor-2" } },
    ]);
  });

  it("says what happened to an incident in each of its rows, in the words of a trigger", async () => {
    const kinds = [
      "incident.resolved",
      "incident.escalated",
      "incident.acknowledged",
      "incident.reopened",
      "incident.triggered",
    ];
    const { list } = await openReceived({
      "": {
        received: kinds.map((kind, index) =>
          event({ deliveryId: `delivery-${index}`, kind }),
        ),
        next: null,
      },
    });

    expect(
      within(list)
        .getAllByText(/ · checkout-api$/u)
        .map((line) => line.textContent),
    ).toEqual([
      "Resolved · High · checkout-api",
      "Escalated · High · checkout-api",
      "Acknowledged · High · checkout-api",
      "Reopened · High · checkout-api",
      "Triggered · High · checkout-api",
    ]);
  });

  it("says of missed incidents how many were still open when the bot was told, and of one alone what it was", async () => {
    const several = { title: "2 incidents", level: null, place: null };
    const { list } = await openReceived({
      "": {
        received: [
          event({ deliveryId: "delivery-1", missed: { count: 1, open: 1 } }),
          event({
            ...several,
            deliveryId: "delivery-2",
            missed: { count: 2, open: 1 },
          }),
          event({
            ...several,
            deliveryId: "delivery-3",
            missed: { count: 2, open: 0 },
          }),
          event({
            ...several,
            deliveryId: "delivery-4",
            missed: { count: 2, open: 2 },
          }),
        ],
        next: null,
      },
    });

    expect(
      within(list)
        .getAllByText(/^Missed/u)
        .map((line) => line.textContent),
    ).toEqual([
      "Missed · High · checkout-api",
      "Missed · 1 was still open",
      "Missed · all resolved",
      "Missed · 2 were still open",
    ]);
  });

  it("keeps paging when cleared incidents leave an empty page with a next cursor", async () => {
    const clearedPages = {
      "": { received: [], next: "cursor-cleared" },
      "cursor-cleared": pages[""],
      "cursor-2": pages["cursor-2"],
    };
    const drawn = await draw(
      { bots: [listening({ lastEvent: LAST_EVENT })], pages: clearedPages },
      null,
    );
    const bot = await openBot("PagerDuty");
    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: `Last incident ${clock(AT)}` }),
    );
    const list = await screen.findByRole("dialog", {
      name: "What Build bot received",
    });

    await within(list).findByText("Checkout is failing");
    expect(within(list).queryByText("No incidents")).toBeNull();
    expect(
      within(list).getByRole("button", { name: "Show older" }),
    ).toBeTruthy();
    expect(drawn.server.sent("received.list")).toHaveLength(2);
  });

  it("opens the chat at the event a pressed row stands for", async () => {
    opening.chat = chatProjection("thread-1", {
      chatKind: "bot",
      userId: BOT.botOwnerKey,
      appearance: undefined,
    });
    const { list } = await openReceived(pages);

    await setupConnectorUser().click(
      within(list).getByRole("button", { name: /Checkout is failing/u }),
    );

    const jumps = useChatTranscriptJumpStore.getState().requestsByChatId;
    expect(jumps[chatTranscriptJumpKey("host-a", "thread-1")]?.target).toEqual({
      kind: "message",
      messageId: "delivery-a",
    });
  });
});

describe("a PagerDuty bot whose computer is off", () => {
  it("says since when, in place of the way to what it received", async () => {
    await draw(
      {
        bots: [
          listening({
            lastEvent: { ...LAST_EVENT, chatId: "thread-1" },
            computer: { name: "Sam's Mac", offSince: AT },
          }),
        ],
      },
      null,
    );

    const bot = await openBot("PagerDuty");

    expect(standingOf(connectorNamed("PagerDuty"))).toBe("Connected · acme");
    expect(
      within(bot).getByText(`Sam's Mac is off since ${clock(AT)}`),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Last incident/u })).toBeNull();
  });

  it.each([
    {
      computers: ["Sam's Mac"],
      says: "Connected · Sam's Mac is off, 1 bot can't answer",
    },
    {
      computers: ["Sam's Mac", "Build box"],
      says: "Connected · 2 computers are off, 2 bots can't answer",
    },
  ])("is named on the closed row: $says", async ({ computers, says }) => {
    const bots = computers.map((computer, index) =>
      listening({
        botChatId: `chat-${index}`,
        computer: { name: computer, offSince: AT },
      }),
    );
    const { cloud, harness } = await draw({ bots }, null);

    await waitFor(() =>
      expect(standingOf(connectorNamed("PagerDuty"))).toBe(says),
    );
    expect(
      screen.getByText(says).closest(".text-warning-foreground"),
    ).not.toBeNull();

    cloud.bots = bots.map((bot) => ({
      ...bot,
      computer: { name: "Sam's Mac", offSince: null },
    }));
    await act(() => harness.queryClient.invalidateQueries());

    await waitFor(() =>
      expect(standingOf(connectorNamed("PagerDuty"))).toBe("Connected · acme"),
    );
  });
});

describe("a paused PagerDuty bot", () => {
  const lines = ["binding-a", "binding-b"].map((bindingId) => ({
    bindingId,
    line: LINE,
    answers: null,
  }));
  const PAUSED = listening({
    paused: true,
    canEdit: true,
    triggers: lines,
    lastEvent: LAST_EVENT,
    computer: { name: "Sam's Mac", offSince: AT },
  });
  const buttons = (bot: HTMLElement): (string | null)[] =>
    within(bot)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));

  it("stays in the list, and says that it is paused in place of how incidents reach it", async () => {
    await draw({ bots: [PAUSED] }, null);

    const bot = await openBot("PagerDuty");

    expect(within(bot).getByText("Paused")).toBeTruthy();
    expect(within(bot).getAllByText(LINE)).toHaveLength(2);
    expect(buttons(bot)).toEqual(["Resume Build bot", "Edit Build bot"]);
    expect(
      within(bot).queryByText(/Last incident|is off since|^Answers:/u),
    ).toBeNull();
    // Nor does the row say of a paused bot that its computer keeps it silent.
    expect(standingOf(connectorNamed("PagerDuty"))).toBe("Connected · acme");
  });

  it("goes on where it stands, with all its triggers, before the list is read again", async () => {
    const { cloud, server } = await draw(
      { bots: [{ ...PAUSED, computer: undefined }] },
      null,
    );
    const bot = await openBot("PagerDuty");
    const read = Promise.withResolvers<void>();
    cloud.held = read.promise;

    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: "Resume Build bot" }),
    );

    expect(
      await within(bot).findByRole("button", {
        name: `Last incident ${clock(AT)}`,
      }),
    ).toBeTruthy();
    expect(within(bot).queryByText("Paused")).toBeNull();
    expect(within(bot).queryByRole("button", { name: /Resume/u })).toBeNull();
    expect(document.activeElement).toBe(
      within(bot).getByRole("button", { name: "Edit Build bot" }),
    );
    expect(
      server
        .sent("bindings.state")
        .map((request) => "write" in request && request.write),
    ).toMatchObject(
      lines.map(({ bindingId }) => ({ ...BOT_KEY, bindingId, paused: false })),
    );

    read.resolve();
    await waitFor(() =>
      expect(server.sent("usage.list").length).toBeGreaterThan(1),
    );
    expect(within(bot).queryByText("Paused")).toBeNull();
  });

  it("says a refused Resume failed, and takes the next press", async () => {
    const { cloud } = await draw(
      { bots: [PAUSED], refuseResume: ["binding-a", "binding-b"] },
      null,
    );
    const bot = await openBot("PagerDuty");
    const resume = within(bot).getByRole("button", {
      name: "Resume Build bot",
    });

    await setupConnectorUser().click(resume);

    expect(
      await within(bot).findByText("Couldn't resume. Try again."),
    ).toBeTruthy();
    expect(within(bot).queryByText("Paused")).toBeNull();

    cloud.refuseResume = [];
    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: "Resume Build bot" }),
    );

    await waitFor(() =>
      expect(within(bot).queryByRole("button", { name: /Resume/u })).toBeNull(),
    );
    expect(within(bot).queryByText("Couldn't resume. Try again.")).toBeNull();
  });

  it("says that one of its triggers stayed paused, for as long as it does", async () => {
    const { cloud, harness, server } = await draw(
      {
        bots: [{ ...PAUSED, computer: undefined }],
        refuseResume: ["binding-b"],
      },
      null,
    );
    const bot = await openBot("PagerDuty");
    const reads = server.sent("usage.list").length;

    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: "Resume Build bot" }),
    );

    expect(
      await within(bot).findByText("Couldn't resume 1 trigger"),
    ).toBeTruthy();
    // The next read names the running trigger alone.
    await waitFor(() => expect(within(bot).getAllByText(LINE)).toHaveLength(1));
    expect(server.sent("usage.list").length).toBeGreaterThan(reads);
    expect(within(bot).getByText("Couldn't resume 1 trigger")).toBeTruthy();
    expect(buttons(bot)).toEqual(["Edit Build bot"]);
    expect(document.activeElement).toBe(
      within(bot).getByRole("button", { name: "Edit Build bot" }),
    );

    // It went on elsewhere, such as in the bot's own list of triggers.
    cloud.bots = [{ ...PAUSED, paused: undefined, computer: undefined }];
    await act(() => harness.queryClient.invalidateQueries());

    expect(
      await within(bot).findByRole("button", {
        name: `Last incident ${clock(AT)}`,
      }),
    ).toBeTruthy();
    expect(within(bot).queryByText(/Couldn't resume/u)).toBeNull();
  });

  it.each([
    {
      who: "a person who may not change it",
      given: { bots: [{ ...PAUSED, canEdit: false }] },
      left: [],
    },
    {
      who: "anyone while PagerDuty isn't connected",
      given: { bots: [PAUSED], accessEnded: true },
      left: ["Edit Build bot"],
    },
  ])("offers no Resume to $who", async ({ given, left }) => {
    await draw(given, null);

    const bot = await openBot("PagerDuty");

    expect(within(bot).getByText("Paused")).toBeTruthy();
    expect(
      within(bot)
        .queryAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(left);
  });

  it("has its tick in Add a bot", async () => {
    await draw({ bots: [PAUSED] }, null);
    await openBot("PagerDuty");

    const bot = await botToPick("option");

    expect(within(bot).getByRole("img", { name: "Added" })).toBeTruthy();
    expect(bot.getAttribute("aria-disabled")).toBe("true");
  });

  it("is named among the bots a Disconnect stops", async () => {
    await draw({ bots: [PAUSED] }, null);
    await screen.findByRole("button", { name: "1 bot" });

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "More for PagerDuty" }),
    );
    await setupConnectorUser().click(
      await screen.findByRole("menuitem", { name: "Disconnect for Acme" }),
    );

    expect(
      within(await screen.findByRole("dialog")).getByText(BOT.title),
    ).toBeTruthy();
  });
});

describe("PagerDuty's test, before a bot's first incident", () => {
  const report = (over: Partial<PagerDutyTestReport>): PagerDutyTestReport => ({
    installKey: "webhook-install",
    ownershipGeneration: "webhook-generation",
    state: "on",
    testAskedAt: null,
    testArrivedAt: null,
    ...over,
  });
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const quiet = [listening({ lastEvent: null })];

  async function drawTest(
    given: Partial<Cloud>,
    webhook: () => PagerDutyTestReport,
  ) {
    const drawn = await draw({ bots: quiet, ...given }, webhook);
    const bot = await openBot("PagerDuty");
    await waitFor(() =>
      expect(
        drawn.harness.cloudRequests.some(({ url }) => url.endsWith("/webhook")),
      ).toBe(true),
    );
    await settled(drawn.harness);
    return { ...drawn, bot };
  }

  it("says when it arrived", async () => {
    const { bot } = await drawTest({}, () => report({ testArrivedAt: AT }));

    expect(
      within(bot).getByText(`PagerDuty test arrived ${clock(AT)}`),
    ).toBeTruthy();
  });

  it.each(["off", "paused", "deleted"])(
    "says nothing of it while the webhook is %s",
    async (state) => {
      const { bot } = await drawTest({}, () =>
        report({ state, testAskedAt: ago(120_000), testArrivedAt: AT }),
      );

      expect(within(bot).queryByText(/PagerDuty test/u)).toBeNull();
    },
  );

  it("says nothing while the first one may still be on its way", async () => {
    const { bot } = await drawTest({}, () =>
      report({ testAskedAt: ago(1_000) }),
    );

    expect(within(bot).queryByText(/PagerDuty test/u)).toBeNull();
  });

  it("says nothing of a late one any more once the report leaves it out", async () => {
    let current = report({ testAskedAt: ago(61_000) });
    const { bot, harness } = await drawTest({}, () => current);
    expect(within(bot).getByText("PagerDuty test didn't arrive")).toBeTruthy();

    // An incident arrived, for whichever bot.
    current = report({ testAskedAt: null });
    await act(() =>
      harness.queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey.includes("pagerduty-test"),
      }),
    );

    await waitFor(() =>
      expect(within(bot).queryByText(/PagerDuty test/u)).toBeNull(),
    );
    expect(within(bot).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers no other try to a person who can't edit", async () => {
    const { bot } = await drawTest({ role: "viewer" }, () =>
      report({ testAskedAt: ago(61_000) }),
    );

    expect(within(bot).getByText("PagerDuty test didn't arrive")).toBeTruthy();
    expect(within(bot).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("asks once for another, for the connection the row showed", async () => {
    let current = report({ testAskedAt: ago(61_000) });
    const { bot, harness } = await drawTest({}, () => current);
    const answer = Promise.withResolvers<EnvironmentTransportAnswer>();
    harness.cloudResponses.set(
      `POST ${WEBHOOK}/ask-test`,
      () => answer.promise,
    );
    const again = within(bot).getByRole("button", { name: "Try again" });

    await setupConnectorUser().click(again);
    await waitFor(() => expect(again.hasAttribute("disabled")).toBe(true));
    await setupConnectorUser().click(again);
    current = report({ testAskedAt: ago(0) });
    await act(async () => {
      answer.resolve(answered(current));
      await answer.promise;
    });
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    await settled(harness);

    // Sent, and still waiting for PagerDuty.
    expect(again.hasAttribute("disabled")).toBe(true);
    const posts = harness.cloudRequests.filter(
      ({ method }) => method === "POST",
    );
    expect(posts.map(({ body }) => body)).toEqual([
      {
        installKey: "webhook-install",
        ownershipGeneration: "webhook-generation",
      },
    ]);

    const arrivedAt = ago(0);
    current = { ...current, testArrivedAt: arrivedAt };
    // Its own next read, which leaves the list of bots open.
    await act(() =>
      harness.queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey.includes("pagerduty-test"),
      }),
    );

    expect(
      await within(bot).findByText(
        `PagerDuty test arrived ${clock(arrivedAt)}`,
      ),
    ).toBeTruthy();
  });

  it("says when asking for another failed, and clears that once a later ask works", async () => {
    let current = report({ testAskedAt: ago(61_000) });
    const { bot, harness } = await drawTest({}, () => current);
    harness.cloudResponses.set(`POST ${WEBHOOK}/ask-test`, () => ({
      status: 503,
      text: JSON.stringify({ code: "connector_unavailable" }),
    }));

    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: "Try again" }),
    );

    expect(
      await within(bot).findByText("Couldn't ask PagerDuty for its test."),
    ).toBeTruthy();
    await settled(harness);
    expect(within(bot).queryByText("PagerDuty test didn't arrive")).toBeNull();
    const again = within(bot).getByRole("button", { name: "Try again" });
    expect(again.hasAttribute("disabled")).toBe(false);

    harness.cloudResponses.set(`POST ${WEBHOOK}/ask-test`, () => {
      current = report({ testAskedAt: ago(0) });
      return answered(current);
    });
    await setupConnectorUser().click(again);

    await waitFor(() =>
      expect(
        within(bot).queryByText("Couldn't ask PagerDuty for its test."),
      ).toBeNull(),
    );
    expect(within(bot).getByText("PagerDuty test didn't arrive")).toBeTruthy();
    expect(again.hasAttribute("disabled")).toBe(true);
  });
});

describe("adding PagerDuty to a bot", () => {
  it("asks for a service after the bot and keeps All services last", async () => {
    await draw({}, null);
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "Add a bot" }),
    );
    await setupConnectorUser().click(
      await screen.findByRole("option", { name: /Build bot/u }),
    );
    const picker = await screen.findByRole("listbox");
    const options = within(picker).getAllByRole("option");

    expect(options.map((option) => option.textContent)).toEqual([
      "checkout-api",
      "payments",
      "All services",
    ]);
    expect(
      options.every((option) => option.getAttribute("aria-checked") !== "true"),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Back" }),
    );

    expect(
      await screen.findByRole("option", { name: /Build bot/u }),
    ).toBeTruthy();
    expect(screen.queryByText("Which service?")).toBeNull();
  });

  it("adds the chosen service, shows its week, and offers to try it", async () => {
    opening.chat = chatProjection(BOT.botChatId, {
      chatKind: "bot",
      userId: BOT.botOwnerKey,
      appearance: undefined,
    });
    const { server } = await draw({}, null);

    await addToBot();

    const row = (await screen.findByText("Added")).closest(
      "li[data-connector]",
    );
    const tint = row?.querySelector(".connector-row-connected");
    if (!tint) throw new Error("The row isn't lit up.");
    // jsdom has no `AnimationEvent`, so React listens for the prefixed name.
    fireEvent(tint, new Event("webkitAnimationEnd", { bubbles: true }));
    expect(tint.className).toBe("");
    expect(
      await screen.findByText("Last 7 days: 31 incidents, 4 high"),
    ).toBeTruthy();
    expect(server.sent("counts.list")[0]).toMatchObject({
      query: { scopeKeys: ["all"], serviceIds: ["PCHECK"] },
    });
    expect(screen.queryByText(/^Answers:/u)).toBeNull();
    // Added with no form: the bot stays closed.
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(screen.getByRole("button", { name: "Edit Build bot" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    const created = server.sent("bindings.create");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      binding: {
        ...BOT_KEY,
        provider: "pagerduty",
        installKey: EVENTS_INSTALL_KEY,
        scopeKey: "all",
        triggers: [
          {
            kind: "incident.triggered",
            parameters: { serviceIds: ["PCHECK"] },
          },
        ],
      },
    });

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Try an incident" }),
    );

    expect(opening.drafted.mock.calls).toEqual([
      [
        BOT.taskId,
        expect.objectContaining({ id: BOT.botChatId }),
        "host-a",
        "Show me a recent incident you could work on.",
      ],
    ]);
  });

  it("opens the bot on the trigger just added from Edit, and is done with it", async () => {
    const { server } = await draw({}, null);
    await addToBot();
    await screen.findByText("Added");
    const [created] = server.sent("bindings.create");
    if (created.op !== "bindings.create") throw new Error("Nothing added.");

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Edit Build bot" }),
    );

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      botChatId: BOT.botChatId,
      initialTab: "triggers",
      triggersOn: { kind: "trigger", bindingId: created.binding.id },
    });
    expect(screen.queryByText("Added")).toBeNull();
  });

  it("takes the trigger away again on Undo", async () => {
    const { server } = await draw({}, null);
    await addToBot();
    await screen.findByText("Added");
    const [created] = server.sent("bindings.create");
    if (created.op !== "bindings.create") throw new Error("Nothing added.");

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Undo" }),
    );

    await waitFor(() => expect(screen.queryByText(BOT.title)).toBeNull());
    expect(server.sent("bindings.remove")).toEqual([
      {
        op: "bindings.remove",
        query: { ...BOT_KEY, bindingId: created.binding.id },
      },
    ]);
    expect(screen.getByRole("button", { name: "Add a bot" })).toBeTruthy();
  });

  it("keeps the list open through Undo until the bots are read again", async () => {
    const { cloud, server } = await draw(
      { bots: [listening({ botChatId: "chat-b", title: "Deploy bot" })] },
      null,
    );
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "1 bot" }),
    );
    await addToBot();
    await screen.findByText("Added");
    const row = connectorNamed("PagerDuty");
    const reads = server.sent("usage.list").length;
    const read = Promise.withResolvers<void>();
    cloud.held = read.promise;

    await setupConnectorUser().click(
      within(row).getByRole("button", { name: "Undo" }),
    );

    await waitFor(() =>
      expect(server.sent("usage.list").length).toBeGreaterThan(reads),
    );
    // As last read, with the way to press the row's button still there.
    expect(within(row).getByText("Deploy bot")).toBeTruthy();
    expect(
      within(row)
        .getByRole("button", { name: "2 bots" })
        .getAttribute("aria-expanded"),
    ).toBe("true");

    await act(async () => {
      read.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(within(row).queryByText(BOT.title)).toBeNull());
    expect(within(row).getByText("Deploy bot")).toBeTruthy();
    expect(
      within(row)
        .getByRole("button", { name: "1 bot" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("closes the list once the read after Undo has no bots", async () => {
    const { cloud, server } = await draw({}, null);
    await addToBot();
    await screen.findByText("Added");
    const reads = server.sent("usage.list").length;
    const read = Promise.withResolvers<void>();
    cloud.held = read.promise;

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Undo" }),
    );

    await waitFor(() =>
      expect(server.sent("usage.list").length).toBeGreaterThan(reads),
    );
    expect(screen.getByText(BOT.title)).toBeTruthy();

    await act(async () => {
      read.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.queryByText(BOT.title)).toBeNull());
    expect(screen.getByRole("button", { name: "Add a bot" })).toBeTruthy();
  });

  it("waits on its button until the trigger is there", async () => {
    const adding = Promise.withResolvers<void>();
    await draw({ addHeld: adding.promise }, null);

    await addToBot();

    const button = screen.getByRole("button", { name: /^Add a bot/u });
    await within(button).findByTestId("add-to-bot-opening");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText("Added")).toBeNull();

    adding.resolve();
    await screen.findByText("Added");
  });

  it("leaves another service's picker open when the add ends after its own was closed", async () => {
    const adding = Promise.withResolvers<void>();
    await draw({ addHeld: adding.promise, sentryToo: true }, null);
    const user = setupConnectorUser();
    await screen.findAllByRole("button", { name: "Add a bot" });
    const pagerduty = connectorNamed("PagerDuty");
    const sentry = connectorNamed("Sentry");
    await user.click(
      within(pagerduty).getByRole("button", { name: "Add a bot" }),
    );
    await user.click(await screen.findByRole("option", { name: /Build bot/u }));
    await user.click(
      await screen.findByRole("option", { name: "checkout-api" }),
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    await user.click(within(sentry).getByRole("button", { name: "Add a bot" }));
    await screen.findByRole("menuitem", { name: /Build bot/u });

    adding.resolve();
    await within(pagerduty).findByText("Added");

    expect(screen.getByRole("menuitem", { name: /Build bot/u })).toBeTruthy();
  });

  it("says a refused add failed, and leaves nothing behind", async () => {
    const failed = vi.spyOn(toast, "error");
    const { harness } = await draw({ refuseCreate: true }, null);

    await addToBot();

    await waitFor(() =>
      expect(failed.mock.calls).toEqual([
        ["Couldn't add PagerDuty to Build bot. Try again."],
      ]),
    );
    await settled(harness);
    expect(screen.queryByText("Added")).toBeNull();
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(screen.getByRole("option", { name: "checkout-api" })).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Add a bot" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("recognizes a stored trigger by its sent id when its answer is lost", async () => {
    const { server } = await draw({ loseCreateAnswer: true }, null);

    await addToBot();

    expect(await screen.findByText("Added")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    const [created] = server.sent("bindings.create");
    expect(created).toMatchObject({
      binding: {
        scopeKey: "all",
        triggers: [
          {
            kind: "incident.triggered",
            parameters: { serviceIds: ["PCHECK"] },
          },
        ],
      },
    });
    expect(server.sent("bindings.create")).toHaveLength(1);
  });

  it("does not offer Undo for the same trigger another person added", async () => {
    const create = Promise.withResolvers<void>();
    const failed = vi.spyOn(toast, "error");
    const { cloud, server } = await draw(
      { addHeld: create.promise, refuseCreate: true },
      null,
    );
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "Add a bot" }),
    );
    await setupConnectorUser().click(
      await screen.findByRole("option", { name: /Build bot/u }),
    );
    await setupConnectorUser().click(
      await screen.findByRole("option", { name: "checkout-api" }),
    );
    await waitFor(() => expect(server.sent("bindings.create")).toHaveLength(1));
    const request = server.sent("bindings.create")[0];
    if (request.op !== "bindings.create") throw new Error("Nothing was added.");
    cloud.externalBinding = {
      ...request.binding,
      id: "another-person-binding",
      paused: false,
      origin: "manual",
    };

    create.resolve();

    await waitFor(() => expect(failed).toHaveBeenCalled());
    await waitFor(() => expect(server.sent("bindings.list")).toHaveLength(1));
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.queryByText("Added")).toBeNull();
  });

  it.each([
    {
      week: { byLevel: { high: 0, low: 0 } },
      says: ["Last 7 days: no incidents"],
    },
    {
      week: { byLevel: { high: 0, low: 1 } },
      says: ["Last 7 days: 1 incident"],
    },
    {
      week: {
        byLevel: { high: 40, low: 1_000 },
        orMore: ["byLevel" as const],
      },
      says: [`Last 7 days: ${(1040).toLocaleString()} or more incidents`],
    },
    { week: { byLevel: { high: 4, low: null } }, says: [] },
  ])("words the week's count as $says", async ({ week, says }) => {
    const { harness, server } = await draw({ week }, null);

    await addToBot();

    await screen.findByText("Added");
    await waitFor(() => expect(server.sent("counts.list")).toHaveLength(1));
    await settled(harness);
    expect(
      screen.queryAllByText(/^Last 7 days/u).map((line) => line.textContent),
    ).toEqual(says);
  });

  it("ticks a bot that already uses it, with nothing to press", async () => {
    const { server } = await draw({ bots: [listening({})] }, null);
    await openBot("PagerDuty");

    const bot = await botToPick("option");
    fireEvent.click(bot);

    expect(within(bot).getByRole("img", { name: "Added" })).toBeTruthy();
    expect(bot.getAttribute("aria-disabled")).toBe("true");
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(server.sent("bindings.create")).toEqual([]);
  });

  it("opens the triggers when Sentry is added to a bot", async () => {
    const { server } = await draw({ provider: "sentry" }, null);

    await setupConnectorUser().click(await botToPick("menuitem"));

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      botChatId: BOT.botChatId,
      initialTab: "triggers",
      triggersOn: {
        kind: "new",
        provider: "sentry",
        installKey: EVENTS_INSTALL_KEY,
      },
    });
    expect(server.sent("bindings.create")).toEqual([]);
  });

  it("keeps saying a bot's computer is off under the Added actions, and after they clear", async () => {
    await draw({ computer: { name: "Sam's Mac", offSince: AT } }, null);

    await addToBot();

    const row = connectorNamed("PagerDuty");
    await within(row).findByText("Added");
    expect(standingOf(row)).toBe("Connected · acme");
    const bot = within(row).getByText(BOT.title).closest("li");
    if (bot === null) throw new Error("The bot has no line.");
    const said = `Sam's Mac is off since ${clock(AT)}`;
    const offWhileAdded = within(bot).getByText(said);
    const undo = within(bot).getByRole("button", { name: "Undo" });
    expect(offWhileAdded.closest(".text-warning-foreground")).not.toBeNull();
    expect(
      Boolean(
        undo.compareDocumentPosition(offWhileAdded) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    await setupConnectorUser().click(
      within(bot).getByRole("button", { name: "Edit Build bot" }),
    );

    expect(within(bot).queryByRole("img", { name: "Added" })).toBeNull();
    expect(within(bot).queryByRole("button", { name: "Undo" })).toBeNull();
    const offAfterClear = within(bot).getByText(said);
    expect(offAfterClear.closest(".text-warning-foreground")).not.toBeNull();
  });
});

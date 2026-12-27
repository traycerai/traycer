/**
 * What a PagerDuty trigger's row says beyond where it listens: where its
 * answers go, whether incidents reach the bot, and one to try before the first.
 */
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { LeaveBotSettingsContext } from "@/components/task-bots/bot-settings-leave";
import { UnreadTriggerRow } from "@/components/task-bots/bot-triggers/trigger-row";
import {
  authnHostRowFixture,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  type OwnEnvironmentTransport,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { formatMessageTime } from "@/lib/relative-time";
import {
  BASE,
  BOT,
  BOT_HOST,
  STAMP,
  botComputer,
  createServer,
  endTriggersTest,
  only,
  startTriggersTest,
  triggerTree,
  type Server,
} from "./bot-triggers-test-support";
import {
  PAGERDUTY,
  SERVICES,
  pagerDutyRow,
} from "./pagerduty-trigger-test-support";

/** What the row's button opens the bot's chat with. */
const drafted = vi.hoisted(() => vi.fn());

vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  navigateToTabIntent: () => true,
}));
vi.mock("@/components/task-bots/task-panel/when-task-chat-ready", () => ({
  whenTaskChatReady: (
    _taskId: string,
    chatId: string,
    run: (handle: unknown, chat: unknown) => void,
  ) =>
    run(
      {
        hostId: "host-a",
        store: { getState: () => ({ chatRecordStarters: {} }) },
      },
      chatProjection(chatId, { chatKind: "bot", userId: BOT.botOwnerKey }),
    ),
}));
vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openBotWithDraft: drafted,
  }),
);

/** The window's way out, which can ask about unsaved changes first. */
const leaveWindow = vi.fn((then: () => void): void => then());

const TRY = { name: "Try an incident" };
const TEAM = "env-team-a";
const AT = "2026-01-05T10:00:00.000Z";

const ROW: ConnectorBindingDetails = {
  ...pagerDutyRow("p1", "all", [
    { kind: "incident.triggered", parameters: {} },
  ]),
  answers: "a note on the incident",
};

let transport: OwnEnvironmentTransport | null = null;

/** The bot's computer is in a team, whose PagerDuty sent its own test. */
async function installTeam(): Promise<void> {
  const directory = {
    environments: [
      {
        environmentId: TEAM,
        ownerKind: "organization" as const,
        ownerId: "team-1",
        roomId: "room-1",
        label: "Team",
        effectiveRole: "editor" as const,
        kind: "team" as const,
        hostCount: 1,
        providerHandle: null,
      },
    ],
  };
  transport = installOwnEnvironmentTransport(({ url }) => {
    if (url.pathname === "/api/environments")
      return jsonResponse(200, directory);
    if (url.pathname.endsWith("/hosts"))
      return jsonResponse(200, {
        hosts: [authnHostRowFixture({ hostId: BOT_HOST })],
      });
    if (url.pathname.endsWith("/pagerduty/webhook"))
      return jsonResponse(200, {
        installKey: PAGERDUTY.installKey,
        ownershipGeneration: "generation-1",
        state: "on",
        testAskedAt: null,
        testArrivedAt: AT,
      });
    return undefined;
  }, directory);
  await signInOwnEnvironment(botComputer().runtime);
  recordNegotiatedHostMethods(BOT_HOST, ["environment.status"]);
}

function pagerDutyTeamServer(
  bindings: readonly ConnectorBindingDetails[],
  lastEvent: ConnectorUsageBot["lastEvent"],
): Server {
  return createServer({
    options: SERVICES,
    bindings: [...bindings],
    intercept: (request) => {
      if (request.op === "usage.list" && request.part === "others")
        return Promise.resolve({
          kind: "ok",
          answer: {
            op: "usage.list",
            usage: {
              environmentId: TEAM,
              installs: [
                {
                  provider: "pagerduty",
                  installKey: "P1",
                  ownershipGeneration: "generation-1",
                  complete: true,
                  total: 1,
                  bots: [{ ...BOT, title: "Build bot", lastEvent }],
                },
              ],
            },
          },
        });
      if (request.op === "received.list")
        return Promise.resolve({
          kind: "ok",
          answer: {
            op: "received.list",
            page: {
              received: [
                {
                  deliveryId: "delivery-a",
                  at: AT,
                  title: "Checkout is failing",
                  level: "high",
                  place: "checkout-api",
                },
              ],
              next: null,
            },
          },
        });
      return null;
    },
  });
}

/** One answer can start the next read, so a pause between two isn't the end. */
async function allAnswered(queries: QueryClient): Promise<void> {
  let idle = 0;
  while (idle < 10) {
    // eslint-disable-next-line no-await-in-loop -- each turn waits for the last.
    await act(() => new Promise<void>((done) => setTimeout(done, 0)));
    idle = queries.isFetching() === 0 ? idle + 1 : 0;
  }
}

/** Draws the triggers and waits until everything they ask for is answered. */
async function drawRows(
  server: Server,
  noRight: boolean,
): Promise<HTMLElement[]> {
  await installTeam();
  const queries = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retryDelay: 0 },
    },
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <LeaveBotSettingsContext value={leaveWindow}>
          {triggerTree(queries, server, {
            ...BASE,
            services: [PAGERDUTY],
            noRight,
          })}
        </LeaveBotSettingsContext>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  render(<RouterProvider router={router} />);
  const list = await screen.findByRole("list", { name: "Event triggers" });
  await allAnswered(queries);
  return within(list).getAllByRole("listitem");
}

beforeEach(startTriggersTest);

afterEach(() => {
  drafted.mockClear();
  leaveWindow.mockClear();
  transport?.restore();
  transport = null;
  resetNegotiatedManifests();
  endTriggersTest();
});

describe("a PagerDuty trigger's row", () => {
  it("does not show an unread service key", () => {
    const binding = {
      ...ROW,
      scopeKey: "service:P1",
      scopeName: null,
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ul>
          <UnreadTriggerRow
            item={{ binding, removed: false, pending: false, failed: false }}
          />
        </ul>
      </QueryClientProvider>,
    );

    const row = screen.getByRole("listitem");
    expect(row.textContent).toContain("1 service");
    expect(row.textContent).not.toContain("service:P1");
  });

  it("says where the answers go and when the last incident came, on what came", async () => {
    const server = pagerDutyTeamServer([ROW], {
      at: AT,
      deliveryId: "delivery-a",
    });
    const [row] = await drawRows(server, false);
    const clock = formatMessageTime(Date.parse(AT), Date.now());

    expect(
      within(row).getByText("Answers: a note on the incident"),
    ).toBeTruthy();
    expect(within(row).queryByText(/By hand/u)).toBeNull();
    expect(within(row).queryByRole("button", TRY)).toBeNull();
    await userEvent.click(
      within(row).getByRole("button", { name: `Last incident ${clock}` }),
    );

    const received = await screen.findByRole("dialog", {
      name: "What Build bot received",
    });
    expect(
      await within(received).findByText("Checkout is failing"),
    ).toBeTruthy();
  });

  it("says that none came yet, and when PagerDuty's own test arrived", async () => {
    const [row] = await drawRows(pagerDutyTeamServer([ROW], null), false);

    const clock = formatMessageTime(Date.parse(AT), Date.now());
    expect(row.textContent).toContain(
      `No incidents yet · PagerDuty test arrived ${clock}`,
    );
  });

  it("offers an incident to try before the first, in the bot's chat", async () => {
    const [row] = await drawRows(pagerDutyTeamServer([ROW], null), false);
    const offer = within(row).getByRole("button", TRY);
    expect(offer.compareDocumentPosition(within(row).getByRole("switch"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );

    // The window asked about unsaved changes, and the person stayed.
    leaveWindow.mockImplementationOnce(() => undefined);
    await userEvent.click(offer);
    expect(leaveWindow).toHaveBeenCalledTimes(1);
    expect(drafted).not.toHaveBeenCalled();

    await userEvent.click(offer);
    expect(drafted.mock.calls).toEqual([
      [
        BOT.taskId,
        expect.objectContaining({ id: BOT.botChatId }),
        "host-a",
        "Show me a recent incident you could work on.",
      ],
    ]);
  });

  it.each([
    {
      say: "when the last incident came",
      lastEvent: { at: AT, deliveryId: "delivery-a" },
      words: "Last incident",
      pressed: 1,
    },
    {
      say: "that none came yet",
      lastEvent: null,
      words: "No incidents yet",
      pressed: 0,
    },
  ])(
    "still says $say to someone who can't change it, with no name asked and nothing to change it",
    async ({ lastEvent, words, pressed }) => {
      const server = pagerDutyTeamServer(
        [{ ...ROW, scopeKey: "service:PCHECK" }],
        lastEvent,
      );
      const [row] = await drawRows(server, true);

      expect(row.textContent).toContain("1 service");
      expect(row.textContent).toContain("Answers: a note on the incident");
      expect(row.textContent).toContain(words);
      expect(only(server, "usage.list")).toEqual([
        expect.objectContaining({ part: "others" }),
      ]);
      expect(only(server, "options.list")).toHaveLength(0);
      expect(within(row).queryByRole("switch")).toBeNull();
      // The last incident itself still opens.
      expect(within(row).queryAllByRole("button")).toHaveLength(pressed);
    },
  );

  it.each([
    { when: "it is paused", rows: [{ ...ROW, paused: true }], paused: 1 },
    {
      when: "another trigger shares the connection",
      rows: [ROW, { ...ROW, id: "p2", createdAt: STAMP }],
      paused: 0,
    },
  ])("doesn't say when an incident last came while $when", async (given) => {
    const server = pagerDutyTeamServer(given.rows, {
      at: AT,
      deliveryId: "delivery-a",
    });
    const rows = await drawRows(server, false);

    expect(rows).toHaveLength(given.rows.length);
    expect(screen.queryByText(/Last incident|No incidents yet/u)).toBeNull();
    expect(screen.queryByRole("button", TRY)).toBeNull();
    expect(only(server, "usage.list")).toHaveLength(0);
    expect(screen.queryAllByText("Paused")).toHaveLength(given.paused);
    expect(screen.getAllByText("Answers: a note on the incident")).toHaveLength(
      rows.length,
    );
  });
});

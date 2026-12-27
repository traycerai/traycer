import "../../../../../__tests__/test-browser-apis";
import { jiraAppOf } from "@/__tests__/browser/jira-app-world";
import { channelAccessAnswer } from "@/components/task-bots/bot-channels/__tests__/channel-access-fixtures";
import {
  createServer,
  slackService,
  chatMention,
  telegramConnected,
  telegramRead,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  INSTALLED,
  EVERYWHERE,
  INSTALL,
} from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import {
  answerPlaces,
  isPlacesRequest,
  NO_PLACES,
  placesPage,
  type PlacesState,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import { useState, type ReactNode } from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { formatMessageTime } from "@/lib/relative-time";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  requestBotChoice,
  useConnectorsPageStore,
} from "@/stores/settings/connectors-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  AddConnectorBotButton,
  ConnectorBotList,
  ConnectorBotsButton,
} from "../connector-bots";
import {
  connectorBots,
  listedBots,
  type ConnectorBots,
} from "../connector-list-model";
import {
  EVENTS_INSTALL_KEY,
  connectedEvents,
} from "./environment-connectors-plain-row-fixtures";
import { SLACK_OWNERSHIP_GENERATION } from "./environment-connectors-plain-row-support";
import {
  TEAM_TEST_VIEWER,
  mountSignedInTeamPage,
  poolSource,
  resetTeamPageHarness,
} from "./team-configuration-test-support";

const navigation = vi.hoisted(() => ({ opened: vi.fn() }));

vi.mock("@/lib/tab-navigation", () => ({
  activateTabIntent: () => true,
  openEpicTabIntent: (input: unknown) => {
    navigation.opened(input);
    return input;
  },
}));

const BOT: ConnectorUsageBot = {
  taskId: "task-a",
  botOwnerKey: "owner-a",
  botChatId: "chat-a",
  title: "Build bot",
};
const OTHER_BOT: ConnectorUsageBot = {
  taskId: "task-b",
  botOwnerKey: "owner-b",
  botChatId: "chat-b",
  title: "Release bot",
};
const EDITABLE = [
  { ...BOT, taskTitle: "Checkout" },
  { ...OTHER_BOT, taskTitle: "Releases" },
];
const AT = "2026-01-05T10:00:00.000Z";
const LAST_EVENT = { at: AT, deliveryId: "delivery-a" };

type OpenLookup = (
  scopeKey: string,
  levels: readonly string[] | undefined,
) => number | null;

interface ServerReads {
  readonly channels?: Server;
  readonly places?: Readonly<Record<string, PlacesState>>;
  /** Each bot's triggers, by the bot's chat. */
  readonly bindings: Readonly<
    Record<string, readonly ConnectorBindingDetails[]>
  >;
  /** What Sentry has open in each scope; null where it can't say. */
  readonly open: Readonly<Record<string, number | null>> | OpenLookup;
  readonly bots: () => Promise<BotConnectorSettingsResult>;
}

const NO_READS: ServerReads = {
  bindings: {},
  open: {},
  bots: () => Promise.resolve(editableAnswer(EDITABLE)),
};

function editableAnswer(
  bots: typeof EDITABLE | readonly [],
): BotConnectorSettingsResult {
  return { kind: "ok", answer: { op: "bots.list", bots } };
}

function botServer(reads: ServerReads) {
  const requests: BotConnectorSettingsRequest[] = [];
  const signIn = { identity: TEAM_TEST_VIEWER, session: 1, credential: 1 };
  const client: BotConnectorSettingsClient = {
    signIn: () => signIn,
    subscribe: () => () => undefined,
    send: (request) => {
      requests.push(request);
      if (isPlacesRequest(request)) {
        const provider =
          request.op === "places.list"
            ? request.query.provider
            : request.write.provider;
        const places = reads.places?.[provider];
        if (places) return Promise.resolve(answerPlaces(places, request));
      }
      if (reads.channels) {
        const { client: channelClient } = reads.channels;
        const origin = channelClient.signIn();
        if (!origin) throw new Error("Expected a signed-in bot client");
        return channelClient.send(request, origin);
      }
      const access = channelAccessAnswer(request);
      if (access) return Promise.resolve(access);
      if (request.op === "bots.list") return reads.bots();
      if (request.op === "bindings.list")
        return Promise.resolve({
          kind: "ok",
          answer: {
            op: "bindings.list",
            bindings: reads.bindings[request.bot.botChatId] ?? [],
            supportsPause: true,
          },
        });
      if (request.op === "counts.list")
        return Promise.resolve({
          kind: "ok",
          answer: {
            op: "counts.list",
            counts: request.query.scopeKeys.map((scopeKey) => ({
              scopeKey,
              week: null,
              byLevel: null,
              open:
                typeof reads.open === "function"
                  ? reads.open(scopeKey, request.query.levels)
                  : (reads.open[scopeKey] ?? null),
            })),
          },
        });
      return Promise.resolve({ kind: "not_found" });
    },
  };
  const sent = (op: BotConnectorSettingsRequest["op"]) =>
    requests.filter((request) => request.op === op);
  return { client, sent };
}

function binding(
  bot: ConnectorUsageBot,
  id: string,
  scopeKey: string,
): ConnectorBindingDetails {
  return {
    id,
    provider: "sentry",
    installKey: EVENTS_INSTALL_KEY,
    taskId: bot.taskId,
    botOwnerKey: bot.botOwnerKey,
    botChatId: bot.botChatId,
    scopeKey,
    triggers: [],
    createdByUserId: TEAM_TEST_VIEWER,
    createdAt: AT,
    updatedAt: AT,
    paused: false,
    origin: "manual",
  };
}

function filteredBinding(
  bot: ConnectorUsageBot,
  id: string,
  scopeKey: string,
  triggers: ConnectorBindingDetails["triggers"],
): ConnectorBindingDetails {
  return {
    ...binding(bot, id, scopeKey),
    triggers,
  };
}

/** A bot nothing has reached yet, listening through the triggers `ids`. */
function waiting(
  bot: ConnectorUsageBot,
  ids: readonly string[],
): ConnectorUsageBot {
  return {
    ...bot,
    lastEvent: null,
    triggers: ids.map((bindingId) => ({ bindingId, line: bindingId })),
  };
}

function usedBy(
  bots: readonly ConnectorUsageBot[],
  connectedBy: string | null,
  more: number,
): ConnectorBots {
  return {
    environmentId: "env-a",
    installKey: EVENTS_INSTALL_KEY,
    connected: true,
    connectedBy,
    bots,
    more,
  };
}

interface RowProps {
  readonly usedBy: ConnectorBots;
  readonly catalogueId: string;
  readonly canEdit: boolean;
}

/** A connector's bots button and the list it opens, as a row holds them. */
function Row(props: RowProps): ReactNode {
  const { catalogueId, canEdit } = props;
  const [open, setOpen] = useState(false);
  const listed = open ? listedBots(props.usedBy) : null;
  return (
    <section aria-label={catalogueId}>
      <ConnectorBotsButton
        usedBy={props.usedBy}
        expanded={open}
        onToggle={() => setOpen(!open)}
      />
      <AddConnectorBotButton
        usedBy={props.usedBy}
        catalogueId={catalogueId}
        canEdit={canEdit}
        adding={null}
        held={false}
      />
      {listed === null ? null : (
        <ConnectorBotList
          usedBy={listed}
          catalogueId={catalogueId}
          canEdit={canEdit}
          adding={null}
        />
      )}
    </section>
  );
}

async function draw(reads: ServerReads, rows: ReactNode) {
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    "environment.list": () => ({
      environments: [
        {
          environmentId: "env-a",
          ownerKind: "organization",
          ownerId: "team-a",
          roomId: "room-a",
          label: "Acme",
          effectiveRole: "editor",
          kind: "team",
          hostCount: 1,
          providerHandle: "handle-a",
        },
      ],
    }),
  });
  const server = botServer(reads);
  const router = createRouter({
    routeTree: createRootRoute({ component: () => rows }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  render(
    <BotConnectorSettingsClientContext value={server.client}>
      <RouterProvider router={router} />
    </BotConnectorSettingsClientContext>,
    { wrapper: harness.Wrapper },
  );
  // A choice of a bot that opens by itself hides the page behind it.
  await screen.findAllByRole("region", { hidden: true });
  return { harness, server };
}

/** Draws one row and opens its list. */
async function openList(reads: ServerReads, props: RowProps) {
  const drawn = await draw(reads, <Row {...props} />);
  await userEvent.click(screen.getByRole("button", { name: /^\d+ bots?$/u }));
  return drawn;
}

function botRows(): readonly HTMLElement[] {
  return within(screen.getByRole("list")).getAllByRole("listitem");
}

/** What opening `chatId` in `taskId` asks of the tabs. */
function chatOpened(taskId: string, chatId: string): unknown {
  const focus: unknown = expect.objectContaining({ focusArtifactId: chatId });
  const opened: unknown = expect.objectContaining({ epicId: taskId, focus });
  return opened;
}

afterEach(() => {
  cleanup();
  closeBotSettings();
  resetTeamPageHarness();
  useSelectionAuthorityStore.getState().reset();
  useAuthStore.setState({ profile: null });
  navigation.opened.mockClear();
  useConnectorsPageStore.setState({ requested: null, botChoice: null });
});

describe("what a bot listens to on a connector", () => {
  it("shows its triggers in order, with Edit unless this person may not change it", async () => {
    const lines = [
      { bindingId: "z", line: "Second project · Issue created" },
      { bindingId: "a", line: "First project · Issue resolved" },
    ];
    await openList(NO_READS, {
      usedBy: usedBy(
        [
          { ...BOT, triggers: lines, canEdit: false },
          { ...OTHER_BOT, canEdit: true },
          { ...BOT, botChatId: "chat-old", title: "Old bot" },
        ],
        null,
        0,
      ),
      catalogueId: "sentry",
      canEdit: false,
    });

    expect(botRows().map((row) => row.textContent)).toEqual([
      `Build bot${lines[0].line}${lines[1].line}`,
      "Release botEdit",
      "Old botEdit",
    ]);
  });
});

describe("what last reached a bot", () => {
  it.each([
    { catalogueId: "sentry", noun: "issue" },
    { catalogueId: "linear", noun: "event" },
  ])(
    "names the last $noun of $catalogueId and opens the chat it went to",
    async ({ catalogueId, noun }) => {
      await openList(NO_READS, {
        usedBy: usedBy(
          [{ ...BOT, lastEvent: { ...LAST_EVENT, chatId: "thread-1" } }],
          null,
          0,
        ),
        catalogueId,
        canEdit: false,
      });

      await userEvent.click(
        screen.getByRole("button", {
          name: `Last ${noun} ${formatMessageTime(Date.parse(AT), Date.now())}`,
        }),
      );

      expect(navigation.opened.mock.calls).toEqual([
        [chatOpened(BOT.taskId, "thread-1")],
      ]);
    },
  );

  it("says when, with nothing to press, where the chat can't be opened", async () => {
    await openList(NO_READS, {
      usedBy: usedBy([{ ...BOT, lastEvent: LAST_EVENT }], null, 0),
      catalogueId: "sentry",
      canEdit: false,
    });

    const words = `Last issue ${formatMessageTime(Date.parse(AT), Date.now())}`;
    expect(screen.getByText(words).closest("button")).toBeNull();
  });
});

describe("what is open in Sentry before a bot's first issue", () => {
  const sentryRow = (bots: readonly ConnectorUsageBot[]): RowProps => ({
    usedBy: usedBy(bots, null, 0),
    catalogueId: "sentry",
    canEdit: false,
  });

  interface Counted {
    readonly listens: string;
    /** Each trigger's scope. */
    readonly scopes: Readonly<Record<string, string>>;
    readonly open: ServerReads["open"];
    readonly asked: readonly string[];
    readonly says: string;
  }

  it.each<Counted>([
    {
      listens: "two projects, one of them twice, and a trigger not named here",
      scopes: { t1: "p1", t2: "p2", t3: "p1", unnamed: "p9" },
      open: { p1: 30, p2: 8, p9: 500 },
      asked: ["p1", "p2"],
      says: "38 open now",
    },
    {
      listens: "a project and all of them",
      scopes: { t1: "p1", t2: "all" },
      open: { p1: 30, all: 38 },
      asked: ["all"],
      says: "38 open now",
    },
    {
      listens: "more than the service counts to",
      scopes: { t1: "p1", t2: "p2" },
      open: { p1: 600, p2: 600 },
      asked: ["p1", "p2"],
      says: `${(1000).toLocaleString()}+ open now`,
    },
  ])(
    "counts $listens, and opens the bot's chat",
    async ({ scopes, open, asked, says }) => {
      const { server } = await openList(
        {
          ...NO_READS,
          bindings: {
            [BOT.botChatId]: Object.entries(scopes).map(([id, scopeKey]) =>
              binding(BOT, id, scopeKey),
            ),
          },
          open,
        },
        sentryRow([
          waiting(
            BOT,
            Object.keys(scopes).filter((id) => id !== "unnamed"),
          ),
        ]),
      );

      await userEvent.click(await screen.findByRole("button", { name: says }));

      expect(server.sent("counts.list")).toEqual([
        {
          op: "counts.list",
          query: {
            taskId: BOT.taskId,
            botOwnerKey: BOT.botOwnerKey,
            botChatId: BOT.botChatId,
            provider: "sentry",
            installKey: EVENTS_INSTALL_KEY,
            scopeKeys: asked,
            want: "open",
          },
        },
      ]);
      expect(navigation.opened.mock.calls).toEqual([
        [chatOpened(BOT.taskId, BOT.botChatId)],
      ]);
    },
  );

  it("shows no number while one project's can't be read", async () => {
    await openList(
      {
        ...NO_READS,
        bindings: {
          [BOT.botChatId]: [
            binding(BOT, "t1", "p1"),
            binding(BOT, "t2", "unread"),
          ],
          [OTHER_BOT.botChatId]: [binding(OTHER_BOT, "t3", "p1")],
        },
        open: { p1: 30, unread: null },
      },
      // The second bot's number, read after the first's, says both are in.
      sentryRow([waiting(BOT, ["t1", "t2"]), waiting(OTHER_BOT, ["t3"])]),
    );

    await screen.findByRole("button", { name: "30 open now" });

    expect(botRows().map((row) => row.textContent)).toEqual([
      "Build bott1t2Edit",
      "Release bott330 open nowEdit",
    ]);
  });

  it("counts nothing for a bot whose last event an older server leaves out", async () => {
    const { server } = await openList(
      {
        ...NO_READS,
        bindings: {
          [BOT.botChatId]: [binding(BOT, "t1", "p1")],
          [OTHER_BOT.botChatId]: [binding(OTHER_BOT, "t2", "p1")],
        },
        open: { p1: 30 },
      },
      sentryRow([
        { ...BOT, triggers: [{ bindingId: "t1", line: "t1" }] },
        waiting(OTHER_BOT, ["t2"]),
      ]),
    );

    await screen.findByRole("button", { name: "30 open now" });

    expect(server.sent("counts.list")).toHaveLength(1);
    expect(server.sent("bindings.list")).toHaveLength(1);
  });

  it("counts nothing for a connector other than Sentry", async () => {
    const { server } = await openList(
      {
        ...NO_READS,
        bindings: { [BOT.botChatId]: [binding(BOT, "t1", "p1")] },
        open: { p1: 30 },
      },
      {
        usedBy: usedBy([waiting(BOT, ["t1"])], null, 0),
        catalogueId: "linear",
        canEdit: false,
      },
    );

    expect(botRows()).toHaveLength(1);
    expect(server.sent("bindings.list")).toEqual([]);
    expect(server.sent("counts.list")).toEqual([]);
  });

  it("normalizes and dedupes filtered levels on the counts request", async () => {
    const { server } = await openList(
      {
        ...NO_READS,
        bindings: {
          [BOT.botChatId]: [
            filteredBinding(BOT, "t1", "p1", [
              {
                kind: "issue.created",
                parameters: { levels: ["fatal", "error", "fatal"] },
              },
            ]),
          ],
        },
        open: (_scopeKey, levels) =>
          JSON.stringify(levels) === JSON.stringify(["error", "fatal"])
            ? 7
            : 38,
      },
      sentryRow([waiting(BOT, ["t1"])]),
    );

    expect(
      await screen.findByRole("button", { name: "7 open now" }),
    ).toBeTruthy();
    expect(server.sent("counts.list")).toEqual([
      {
        op: "counts.list",
        query: {
          taskId: BOT.taskId,
          botOwnerKey: BOT.botOwnerKey,
          botChatId: BOT.botChatId,
          provider: "sentry",
          installKey: EVENTS_INSTALL_KEY,
          scopeKeys: ["p1"],
          want: "open",
          levels: ["error", "fatal"],
        },
      },
    ]);
  });

  it("omits levels when an unfiltered trigger shares the same scope", async () => {
    const { server } = await openList(
      {
        ...NO_READS,
        bindings: {
          [BOT.botChatId]: [
            filteredBinding(BOT, "t1", "p1", [
              { kind: "issue.created", parameters: { levels: ["fatal"] } },
            ]),
            filteredBinding(BOT, "t2", "p1", [
              { kind: "issue.created", parameters: {} },
            ]),
          ],
        },
        open: (_scopeKey, levels) => (levels === undefined ? 42 : 5),
      },
      sentryRow([waiting(BOT, ["t1", "t2"])]),
    );

    expect(
      await screen.findByRole("button", { name: "42 open now" }),
    ).toBeTruthy();
    const sent = server.sent("counts.list");
    expect(sent).toHaveLength(1);
    expect(sent[0].op === "counts.list" && "levels" in sent[0].query).toBe(
      false,
    );
    expect(sent).toEqual([
      {
        op: "counts.list",
        query: {
          taskId: BOT.taskId,
          botOwnerKey: BOT.botOwnerKey,
          botChatId: BOT.botChatId,
          provider: "sentry",
          installKey: EVENTS_INSTALL_KEY,
          scopeKeys: ["p1"],
          want: "open",
        },
      },
    ]);
  });

  it("keeps different level filters on different scopes in separate requests", async () => {
    const { server } = await openList(
      {
        ...NO_READS,
        bindings: {
          [BOT.botChatId]: [
            filteredBinding(BOT, "t1", "p1", [
              { kind: "issue.created", parameters: { levels: ["fatal"] } },
            ]),
            filteredBinding(BOT, "t2", "p2", [
              { kind: "issue.created", parameters: { levels: ["error"] } },
            ]),
          ],
        },
        open: (scopeKey, levels) => {
          if (scopeKey === "p1" && JSON.stringify(levels) === '["fatal"]')
            return 5;
          if (scopeKey === "p2" && JSON.stringify(levels) === '["error"]')
            return 12;
          return 99;
        },
      },
      sentryRow([waiting(BOT, ["t1", "t2"])]),
    );

    expect(
      await screen.findByRole("button", { name: "17 open now" }),
    ).toBeTruthy();
    expect(server.sent("counts.list")).toEqual([
      {
        op: "counts.list",
        query: {
          taskId: BOT.taskId,
          botOwnerKey: BOT.botOwnerKey,
          botChatId: BOT.botChatId,
          provider: "sentry",
          installKey: EVENTS_INSTALL_KEY,
          scopeKeys: ["p1"],
          want: "open",
          levels: ["fatal"],
        },
      },
      {
        op: "counts.list",
        query: {
          taskId: BOT.taskId,
          botOwnerKey: BOT.botOwnerKey,
          botChatId: BOT.botChatId,
          provider: "sentry",
          installKey: EVENTS_INSTALL_KEY,
          scopeKeys: ["p2"],
          want: "open",
          levels: ["error"],
        },
      },
    ]);
  });

  it("keeps a filtered scope separate from an unfiltered scope", async () => {
    const { server } = await openList(
      {
        ...NO_READS,
        bindings: {
          [BOT.botChatId]: [
            filteredBinding(BOT, "t1", "p1", [
              { kind: "issue.created", parameters: { levels: ["fatal"] } },
            ]),
            filteredBinding(BOT, "t2", "p2", [
              { kind: "issue.created", parameters: {} },
            ]),
          ],
        },
        open: (scopeKey, levels) => {
          if (scopeKey === "p1" && JSON.stringify(levels) === '["fatal"]')
            return 5;
          if (scopeKey === "p2" && levels === undefined) return 20;
          return 99;
        },
      },
      sentryRow([waiting(BOT, ["t1", "t2"])]),
    );

    expect(
      await screen.findByRole("button", { name: "25 open now" }),
    ).toBeTruthy();
    expect(server.sent("counts.list")).toEqual([
      {
        op: "counts.list",
        query: {
          taskId: BOT.taskId,
          botOwnerKey: BOT.botOwnerKey,
          botChatId: BOT.botChatId,
          provider: "sentry",
          installKey: EVENTS_INSTALL_KEY,
          scopeKeys: ["p1"],
          want: "open",
          levels: ["fatal"],
        },
      },
      {
        op: "counts.list",
        query: {
          taskId: BOT.taskId,
          botOwnerKey: BOT.botOwnerKey,
          botChatId: BOT.botChatId,
          provider: "sentry",
          installKey: EVENTS_INSTALL_KEY,
          scopeKeys: ["p2"],
          want: "open",
        },
      },
    ]);
  });

  it("subtracts all-projects levels from a narrower project scope", async () => {
    const { server } = await openList(
      {
        ...NO_READS,
        bindings: {
          [BOT.botChatId]: [
            filteredBinding(BOT, "t1", "all", [
              { kind: "issue.created", parameters: { levels: ["fatal"] } },
            ]),
            filteredBinding(BOT, "t2", "p1", [
              {
                kind: "issue.created",
                parameters: { levels: ["fatal", "error"] },
              },
            ]),
          ],
        },
        open: (scopeKey, levels) => {
          if (scopeKey === "all" && JSON.stringify(levels) === '["fatal"]')
            return 4;
          if (scopeKey === "p1" && JSON.stringify(levels) === '["error"]')
            return 9;
          return 99;
        },
      },
      sentryRow([waiting(BOT, ["t1", "t2"])]),
    );

    expect(
      await screen.findByRole("button", { name: "13 open now" }),
    ).toBeTruthy();
    expect(server.sent("counts.list")).toEqual([
      {
        op: "counts.list",
        query: {
          taskId: BOT.taskId,
          botOwnerKey: BOT.botOwnerKey,
          botChatId: BOT.botChatId,
          provider: "sentry",
          installKey: EVENTS_INSTALL_KEY,
          scopeKeys: ["all"],
          want: "open",
          levels: ["fatal"],
        },
      },
      {
        op: "counts.list",
        query: {
          taskId: BOT.taskId,
          botOwnerKey: BOT.botOwnerKey,
          botChatId: BOT.botChatId,
          provider: "sentry",
          installKey: EVENTS_INSTALL_KEY,
          scopeKeys: ["p1"],
          want: "open",
          levels: ["error"],
        },
      },
    ]);
  });

  it("shows no count when all-projects is filtered and a project scope is unfiltered", async () => {
    const { server } = await openList(
      {
        ...NO_READS,
        bindings: {
          [BOT.botChatId]: [
            filteredBinding(BOT, "t1", "all", [
              { kind: "issue.created", parameters: { levels: ["fatal"] } },
            ]),
            filteredBinding(BOT, "t2", "p1", [
              { kind: "issue.created", parameters: {} },
            ]),
          ],
          [OTHER_BOT.botChatId]: [binding(OTHER_BOT, "t3", "p2")],
        },
        open: { all: 4, p1: 20, p2: 30 },
      },
      sentryRow([waiting(BOT, ["t1", "t2"]), waiting(OTHER_BOT, ["t3"])]),
    );

    await screen.findByRole("button", { name: "30 open now" });

    expect(botRows().map((row) => row.textContent)).toEqual([
      "Build bott1t2Edit",
      "Release bott330 open nowEdit",
    ]);
    expect(
      server
        .sent("counts.list")
        .filter(
          (request) =>
            request.op === "counts.list" &&
            request.query.botChatId === BOT.botChatId,
        ),
    ).toEqual([]);
  });

  it("keeps cached counts separated by levels when bindings change", async () => {
    const bindings: Record<string, readonly ConnectorBindingDetails[]> = {
      [BOT.botChatId]: [
        filteredBinding(BOT, "t1", "p1", [
          { kind: "issue.created", parameters: { levels: ["fatal"] } },
        ]),
      ],
    };
    const { harness, server } = await openList(
      {
        ...NO_READS,
        bindings,
        open: (_scopeKey, levels) => {
          if (JSON.stringify(levels) === '["fatal"]') return 5;
          if (JSON.stringify(levels) === '["error"]') return 30;
          if (levels === undefined) return 90;
          return null;
        },
      },
      sentryRow([waiting(BOT, ["t1"])]),
    );

    expect(
      await screen.findByRole("button", { name: "5 open now" }),
    ).toBeTruthy();
    expect(server.sent("counts.list")).toHaveLength(1);

    bindings[BOT.botChatId] = [
      filteredBinding(BOT, "t1", "p1", [
        { kind: "issue.created", parameters: { levels: ["error"] } },
      ]),
    ];
    act(() => {
      void harness.queryClient.invalidateQueries({
        queryKey: botConnectorQueryKeys.bindingsPrefix,
      });
    });

    expect(
      await screen.findByRole("button", { name: "30 open now" }),
    ).toBeTruthy();
    expect(server.sent("counts.list")).toHaveLength(2);

    bindings[BOT.botChatId] = [
      filteredBinding(BOT, "t1", "p1", [
        { kind: "issue.created", parameters: {} },
      ]),
    ];
    act(() => {
      void harness.queryClient.invalidateQueries({
        queryKey: botConnectorQueryKeys.bindingsPrefix,
      });
    });

    expect(
      await screen.findByRole("button", { name: "90 open now" }),
    ).toBeTruthy();
    const sent = server.sent("counts.list");
    expect(sent).toHaveLength(3);
    const last = sent[2];
    expect(last.op === "counts.list" && "levels" in last.query).toBe(false);
  });
});

describe("adding a connector no bot uses to one", () => {
  const unused: RowProps = {
    usedBy: usedBy([], null, 0),
    catalogueId: "sentry",
    canEdit: true,
  };
  const addButton = () => screen.getByRole("button", { name: "Add a bot" });

  /** The ask a link makes once the environment's connectors are read. */
  const askFor = (catalogueId: string) =>
    act(() => {
      requestBotChoice({
        environmentId: "env-a",
        catalogueId,
        addToBot: true,
        act: useSettingsEnvironmentPickStore.getState().acts,
      });
    });
  const picker = () =>
    screen.queryByRole("menu", { name: "Add Sentry to a bot" });

  it.each([
    { when: "while the button is there", before: false },
    { when: "before the button comes", before: true },
  ])(
    "opens the choice by itself when asked $when, and picks as a pressed one does",
    async ({ before }) => {
      if (before) askFor("sentry");
      await draw(NO_READS, <Row {...unused} />);
      if (!before) askFor("sentry");

      const menu = await screen.findByRole("menu", {
        name: "Add Sentry to a bot",
      });
      await userEvent.click(
        await within(menu).findByRole("menuitem", { name: /Release bot/u }),
      );

      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        taskId: OTHER_BOT.taskId,
        botChatId: OTHER_BOT.botChatId,
        initialTab: "triggers",
      });
    },
  );

  it("keeps the choice closed once it is closed", async () => {
    askFor("sentry");
    const { server } = await draw(NO_READS, <Row {...unused} />);
    await screen.findByRole("menu", { name: "Add Sentry to a bot" });

    await userEvent.keyboard("{Escape}");
    act(() => {
      useConnectorsPageStore.setState({ requested: null });
    });

    expect(picker()).toBeNull();
    expect(server.sent("bots.list")).toHaveLength(1);
  });

  it("opens no choice over an open bot, nor once that bot closes", async () => {
    await draw(NO_READS, <Row {...unused} />);
    await userEvent.click(addButton());
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /Release bot/u }),
    );
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
    expect(picker()).toBeNull();

    askFor("sentry");
    expect(useConnectorsPageStore.getState().botChoice).toBeNull();
    expect(picker()).toBeNull();
    act(() => closeBotSettings());

    expect(picker()).toBeNull();
  });

  it("leaves another service's choice closed", async () => {
    const { server } = await draw(NO_READS, <Row {...unused} />);

    askFor("slack");

    expect(picker()).toBeNull();
    expect(server.sent("bots.list")).toEqual([]);
    expect(useConnectorsPageStore.getState().botChoice).not.toBeNull();
  });

  it("opens the triggers of the bot picked from the menu", async () => {
    const { server } = await draw(NO_READS, <Row {...unused} />);
    expect(server.sent("bots.list")).toEqual([]);
    const button = addButton();

    await userEvent.click(button);
    const menu = screen.getByRole("menu", { name: "Add Sentry to a bot" });
    await userEvent.click(
      await within(menu).findByRole("menuitem", { name: /Release bot/u }),
    );

    const { target, pendingUsage } = useBotSettingsDialogStore.getState();
    expect(target).toMatchObject({
      taskId: OTHER_BOT.taskId,
      botOwnerKey: OTHER_BOT.botOwnerKey,
      botChatId: OTHER_BOT.botChatId,
      initialTab: "triggers",
      triggersOn: {
        kind: "new",
        provider: "sentry",
        installKey: EVENTS_INSTALL_KEY,
      },
    });
    expect(typeof target?.holderId).toBe("string");
    expect(target?.opener).toBe(button);
    expect(pendingUsage).toBeNull();
  });

  it("marks only the button its open bot was picked from, until that bot closes", async () => {
    await draw(
      NO_READS,
      <>
        <Row {...unused} />
        <Row {...unused} />
      </>,
    );
    const [first, second] = screen.getAllByRole("button", {
      name: "Add a bot",
    });
    const spinner = (button: HTMLElement) =>
      within(button).queryByTestId("add-to-bot-opening");
    const pickFrom = async (button: HTMLElement) => {
      await userEvent.click(button);
      await userEvent.click(
        await screen.findByRole("menuitem", { name: /Release bot/u }),
      );
    };
    const expectHeld = (button: HTMLElement) => {
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button).toHaveProperty("disabled", false);
    };
    expect(screen.queryByTestId("add-to-bot-opening")).toBeNull();

    for (const [picked, other] of [
      [first, second],
      [second, first],
    ]) {
      await pickFrom(picked);

      expectHeld(picked);
      expect(picked.textContent).toContain("Add a bot");
      expect(spinner(picked)).not.toBeNull();
      expectHeld(other);
      expect(spinner(other)).toBeNull();
      await userEvent.click(other);
      expect(screen.queryByRole("menu")).toBeNull();

      act(() => closeBotSettings());

      expect(first.getAttribute("aria-disabled")).toBeNull();
      expect(second.getAttribute("aria-disabled")).toBeNull();
      expect(screen.queryByTestId("add-to-bot-opening")).toBeNull();
    }
  });

  it.each([
    { who: "a viewer", catalogueId: "sentry", canEdit: false },
    { who: "Discord", catalogueId: "discord", canEdit: true },
  ])("offers nothing to $who", async ({ catalogueId, canEdit }) => {
    await draw(
      NO_READS,
      <Row {...unused} catalogueId={catalogueId} canEdit={canEdit} />,
    );

    expect(screen.getByRole("button", { name: "0 bots" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a bot" })).toBeNull();
  });

  it("waits for a fresh read rather than act on an earlier empty one", async () => {
    const again = Promise.withResolvers<BotConnectorSettingsResult>();
    let asked = 0;
    const { harness, server } = await draw(
      {
        ...NO_READS,
        bots: () => {
          asked += 1;
          return asked === 1
            ? Promise.resolve(editableAnswer([]))
            : again.promise;
        },
      },
      <Row {...unused} />,
    );
    harness.queryClient.setDefaultOptions({
      queries: {
        ...harness.queryClient.getDefaultOptions().queries,
        staleTime: 60_000,
      },
    });
    expect(server.sent("bots.list")).toEqual([]);

    await userEvent.click(addButton());
    expect(await screen.findByText("No bots you can edit.")).toBeTruthy();
    expect(server.sent("bots.list")).toHaveLength(1);

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await userEvent.click(addButton());
    await waitFor(() => expect(server.sent("bots.list")).toHaveLength(2));
    expect(screen.getByTestId("bots-to-pick-loading")).toBeTruthy();
    expect(screen.queryByText("No bots you can edit.")).toBeNull();
    await act(async () => {
      again.resolve(editableAnswer(EDITABLE));
      await again.promise;
    });
    expect(
      await screen.findByRole("menuitem", { name: /Release bot/u }),
    ).toBeTruthy();
  });

  it("treats a missing bots route as an empty list rather than a load failure", async () => {
    await draw(
      {
        ...NO_READS,
        bots: () => Promise.resolve({ kind: "not_found" }),
      },
      <Row {...unused} />,
    );

    await userEvent.click(addButton());

    expect(await screen.findByText("No bots you can edit.")).toBeTruthy();
    expect(screen.queryByText("Couldn't load bots.")).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Retry" })).toBeNull();
  });

  it("says the bots couldn't be loaded, and asks again on Retry", async () => {
    let asked = 0;
    await draw(
      {
        ...NO_READS,
        bots: () => {
          asked += 1;
          // Not an outage, which the read would try again by itself.
          return Promise.resolve(
            asked === 1 ? { kind: "forbidden" } : editableAnswer(EDITABLE),
          );
        },
      },
      <Row {...unused} />,
    );

    await userEvent.click(addButton());
    expect(await screen.findByText("Couldn't load bots.")).toBeTruthy();
    await userEvent.click(screen.getByRole("menuitem", { name: "Retry" }));

    expect(
      await screen.findByRole("menuitem", { name: /Release bot/u }),
    ).toBeTruthy();
    expect(screen.queryByText("Couldn't load bots.")).toBeNull();
  });

  it.each([
    { catalogueId: "sentry", name: "Sentry" },
    { catalogueId: "pagerduty", name: "PagerDuty" },
  ])(
    "opens $name's connector-link picker with positive usage and offers another bot",
    async ({ catalogueId, name }) => {
      const inUse = usedBy([BOT], null, 1);
      await draw(
        NO_READS,
        <Row usedBy={inUse} catalogueId={catalogueId} canEdit />,
      );

      expect(screen.getByRole("button", { name: "2 bots" })).toBeTruthy();
      askFor(catalogueId);
      const picker = await screen.findByRole(
        catalogueId === "pagerduty" ? "dialog" : "menu",
        {
          name: `Add ${name} to a bot`,
        },
      );

      expect(
        await within(picker).findByRole(
          catalogueId === "pagerduty" ? "option" : "menuitem",
          { name: /Release bot/u },
        ),
      ).toBeTruthy();
    },
  );
});

describe("who connected a connector", () => {
  const teammate = (id: string, name: string) => ({
    id,
    email: "",
    user: { id, name, avatarUrl: null },
    effectiveRole: "editor",
    linkedPlan: false,
    inviteState: "accepted",
    invitedAddress: null,
  });

  async function drawConnectedBy(who: string, members: readonly object[]) {
    const { harness } = await draw(
      NO_READS,
      <Row
        usedBy={usedBy([BOT], who, 0)}
        catalogueId="sentry"
        canEdit={false}
      />,
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/members",
      () => ({
        status: 200,
        text: JSON.stringify({
          members,
          viewer: {
            effectiveRole: "editor",
            legacyRoleNoticeSeenAt: null,
            legacyMembers: [],
          },
        }),
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "1 bot" }));
    return harness;
  }

  it("is named as the member they are", async () => {
    await drawConnectedBy("user-sam", [teammate("user-sam", "Sam Rivera")]);

    expect(await screen.findByText("Connected by Sam Rivera")).toBeTruthy();
  });

  it.each([
    {
      who: "a person no member is",
      connectedBy: "user-gone",
      members: [teammate("user-sam", "Sam Rivera")],
      notShown: "user-gone",
    },
    {
      who: "a teammate stored under an email address",
      connectedBy: "user-mail",
      members: [teammate("user-mail", "someone@example.com")],
      notShown: "someone@example.com",
    },
  ])(
    "is left out for $who, the bots still listed",
    async ({ connectedBy, members, notShown }) => {
      const harness = await drawConnectedBy(connectedBy, members);
      await waitFor(() =>
        expect(
          harness.queryClient
            .getQueryCache()
            .findAll({ queryKey: ["host"] })
            .some((query) => query.state.status === "success"),
        ).toBe(true),
      );
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

      expect(botRows()).toHaveLength(1);
      expect(document.body.textContent).not.toContain("Connected by");
      expect(document.body.textContent).not.toContain(notShown);
    },
  );
});

describe("bots this person may not see", () => {
  const sentry: EnvironmentConnectorSummary = {
    catalogueId: "sentry",
    tools: null,
    events: {
      status: "connected",
      installs:
        connectedEvents("pagerduty").events?.installs.map((install) => ({
          ...install,
          provider: "sentry",
        })) ?? [],
    },
    actionSnapshot: connectedEvents("pagerduty").actionSnapshot,
  };
  const usage = (
    bots: readonly ConnectorUsageBot[],
  ): ConnectorUsageResponse => ({
    environmentId: "env-a",
    installs: [
      {
        provider: "sentry",
        installKey: EVENTS_INSTALL_KEY,
        ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
        complete: true,
        total: bots.length,
        bots: [...bots],
        moreBots: true,
      },
    ],
  });

  it.each([
    { mine: "none", bots: [], offered: [] },
    { mine: "one", bots: [BOT], offered: ["1 bot", "Add a bot"] },
  ])(
    "with $mine of this person's, the row offers only those",
    async ({ bots, offered }) => {
      await draw(
        NO_READS,
        <Row
          usedBy={connectorBots(sentry, usage(bots))}
          catalogueId="sentry"
          canEdit
        />,
      );

      expect(
        screen.queryAllByRole("button").map((button) => button.textContent),
      ).toEqual(offered);
    },
  );
});

describe("chat service pause under a connector", () => {
  const paused = { at: AT, byName: "Ana" };
  function settings(fields: Parameters<typeof placesPage>[0]): PlacesState {
    return { ...NO_PLACES, places: placesPage(fields) };
  }
  function chat(catalogueId: string, canEdit: boolean): RowProps {
    return {
      usedBy: usedBy([{ ...BOT, canEdit }], null, 0),
      catalogueId,
      canEdit: false,
    };
  }

  it("pauses only this service, keeps Remove last and gives Edit the focus on Resume", async () => {
    const user = userEvent.setup();
    const { server } = await draw(
      {
        ...NO_READS,
        places: {
          discord: settings({ paused: null }),
          teams: settings({ paused: null }),
        },
      },
      <>
        <Row {...chat("discord", true)} />
        <Row {...chat("teams", true)} />
      </>,
    );
    const discord = within(screen.getByRole("region", { name: "discord" }));
    const teams = within(screen.getByRole("region", { name: "teams" }));
    expect(server.sent("places.list")).toEqual([]);
    for (const service of [discord, teams])
      await user.click(service.getByRole("button", { name: "1 bot" }));
    const more = await discord.findByRole("button", {
      name: "More for Build bot",
    });
    await user.click(more);
    await screen.findByRole("menuitem", { name: "Remove from Discord" });
    const actions = await screen.findAllByRole("menuitem");
    expect(actions.map((action) => action.textContent)).toEqual([
      "Pause in Discord",
      "Remove from Discord",
    ]);
    await user.click(actions[0]);
    await discord.findByText("Paused");
    expect(teams.queryByText("Paused")).toBeNull();
    await user.click(more);
    expect(
      (await screen.findAllByRole("menuitem")).map(
        (action) => action.textContent,
      ),
    ).toEqual(["Remove from Discord"]);
    await user.keyboard("{Escape}");
    await user.click(discord.getByRole("button", { name: "Resume Build bot" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        discord.getByRole("button", { name: "Edit Build bot" }),
      ),
    );
    expect(discord.queryByText("Paused")).toBeNull();
    expect(server.sent("places.pause")).toEqual(
      [true, false].map((value) => ({
        op: "places.pause",
        write: {
          taskId: BOT.taskId,
          botOwnerKey: BOT.botOwnerKey,
          botChatId: BOT.botChatId,
          provider: "discord",
          paused: value,
        },
      })),
    );
  });

  it.each([
    ["slack", "slack"],
    ["github", "github"],
    ["atlassian", "jira"],
    ["linear", "linear"],
    ["telegram", "telegram"],
    ["teams", "teams"],
    ["discord", "discord"],
    ["gitlab", "gitlab"],
  ])(
    "shows a paused %s bot to a viewer without write controls",
    async (catalogueId, provider) => {
      await openList(
        { ...NO_READS, places: { [provider]: settings({ paused }) } },
        chat(catalogueId, false),
      );
      await screen.findByText("Paused");
      const row = within(botRows()[0]);
      expect(row.queryByRole("button")).toBeNull();
    },
  );

  it("offers one Resume when both GitHub and its triggers are paused", async () => {
    const bot: ConnectorUsageBot = {
      ...BOT,
      canEdit: true,
      paused: true,
      github: {
        mentions: [{ name: "Build bot", repositories: ["acme/web"] }],
        triggers: [
          {
            repository: "acme/web",
            bindingId: "a",
            events: ["Reviews"],
            paused: true,
          },
        ],
      },
    };
    const { server } = await openList(
      { ...NO_READS, places: { github: settings({ paused }) } },
      { ...chat("github", true), usedBy: usedBy([bot], null, 0) },
    );
    const row = within(botRows()[0]);
    await userEvent.click(await row.findByRole("button", { name: /^Resume/u }));
    await waitFor(() =>
      expect(row.queryByRole("button", { name: /^Resume/u })).toBeNull(),
    );
    expect(row.getByText("web · Reviews · Paused")).toBeDefined();
    expect(server.sent("places.pause")).toMatchObject([
      { write: { provider: "github", paused: false } },
    ]);
  });

  it("honours the service's own refusal to edit", async () => {
    await openList(
      { ...NO_READS, places: { teams: settings({ paused, canEdit: false }) } },
      chat("teams", true),
    );
    await screen.findByText("Paused");
    expect(within(botRows()[0]).queryByRole("button")).toBeNull();
  });

  it("keeps Edit alone on a server without the pause field", async () => {
    const { server } = await openList(
      { ...NO_READS, places: { teams: settings({}) } },
      chat("teams", true),
    );
    await waitFor(() => expect(server.sent("places.list")).toHaveLength(1));
    expect(
      within(botRows()[0])
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Edit"]);
  });

  it("keeps the original controls if one service's read fails", async () => {
    const failed = settings({ paused });
    failed.placesFailure = { kind: "forbidden" };
    await draw(
      { ...NO_READS, places: { discord: failed, teams: settings({ paused }) } },
      <>
        <Row {...chat("discord", true)} />
        <Row {...chat("teams", true)} />
      </>,
    );
    const discord = within(screen.getByRole("region", { name: "discord" }));
    const teams = within(screen.getByRole("region", { name: "teams" }));
    for (const service of [discord, teams])
      await userEvent.click(service.getByRole("button", { name: "1 bot" }));
    await teams.findByText("Paused");
    expect(discord.getAllByRole("listitem")[0].textContent).toBe(
      "Build botEdit",
    );
  });

  async function removalMenu(
    provider: string,
    channels: Server,
    installKey: string | null,
  ) {
    const catalogueId = provider === "jira" ? "atlassian" : provider;
    const row = {
      ...chat(catalogueId, true),
      usedBy: {
        environmentId: "env-a",
        installKey,
        connected: true,
        connectedBy: null,
        bots: [{ ...BOT, canEdit: true }],
        more: 0,
      },
    };
    const view = await openList(
      {
        ...NO_READS,
        channels,
        places: { [provider]: settings({ paused: null }) },
      },
      row,
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "More for Build bot" }),
    );
    await waitFor(() => expect(view.harness.queryClient.isFetching()).toBe(0));
    return view.server;
  }

  it.each([
    ["slack", false, true],
    ["linear", true, false],
    ["teams", false, true],
    ["jira", false, true],
    ["github", true, false],
    ["telegram", false, true],
    ["discord", true, false],
  ] as const)(
    "does not offer removal of %s with Pause rights alone",
    async (provider, mayChange, canEditMentions) => {
      const channels = createServer({ mayChange, canEditMentions });
      const server = await removalMenu(provider, channels, EVENTS_INSTALL_KEY);
      expect(server.sent("channels.list")).toHaveLength(1);
      expect(server.sent("mentions.list")).toHaveLength(1);
      expect(
        screen.getByRole("menuitem", { name: /^Pause in /u }),
      ).toBeDefined();
      expect(screen.queryByRole("menuitem", { name: /^Remove/u })).toBeNull();
      expect(server.sent("slack-app.disconnect")).toEqual([]);
      expect(server.sent("mentions.update")).toEqual([]);
    },
  );

  it("refuses to clear a replacement Linear installation", async () => {
    const channels = createServer({
      descriptors: [INSTALLED],
      mentions: [EVERYWHERE],
    });
    const server = await removalMenu("linear", channels, "previous-install");
    expect(
      screen.queryByRole("menuitem", { name: "Remove from Linear" }),
    ).toBeNull();
    expect(server.sent("mentions.update")).toEqual([]);
  });

  it.each(["linear", "jira", "teams"] as const)(
    "removes the live shared %s connection through the Channels choice",
    async (provider) => {
      const teams = provider === "teams";
      const channels = createServer({
        descriptors: teams ? [] : [{ ...INSTALLED, provider }],
        mentions: teams ? [] : [{ ...EVERYWHERE, provider }],
        chatMentions: teams ? [chatMention("teams")] : [],
      });
      const server = await removalMenu(
        provider,
        channels,
        teams ? null : INSTALL,
      );
      await userEvent.click(
        await screen.findByRole("menuitem", { name: /^Remove from /u }),
      );
      await waitFor(() =>
        expect(server.sent("mentions.update")).toMatchObject([
          {
            write: {
              provider,
              scopeKeys: [],
              installKey: teams ? "teams-install" : INSTALL,
            },
          },
        ]),
      );
      expect(server.sent("teams-app.disconnect")).toEqual([]);
      expect(server.sent("jira-app.disconnect")).toEqual([]);
      expect(screen.queryByText("Couldn't load it.")).toBeNull();
    },
  );

  it.each(["jira", "teams"] as const)(
    "offers no removal for a missing %s app with no shared connection",
    async (provider) => {
      await removalMenu(provider, createServer({}), null);
      expect(
        screen.queryByRole("menuitem", { name: /^Remove from /u }),
      ).toBeNull();
    },
  );

  const slackApp = {
    state: "connected",
    name: "Build Bot",
    installKey: EVENTS_INSTALL_KEY,
    openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
  } as const;

  it("honours Slack's own refusal even when Channels allows changes", async () => {
    const channels = createServer({
      slackApp,
      chatServices: [slackService({ canEdit: false })],
    });
    const server = await removalMenu("slack", channels, null);
    await waitFor(() =>
      expect(server.sent("chat-services.list")).toHaveLength(1),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Remove from Slack" }),
    ).toBeNull();
  });

  it("disconnects a bot's own Slack app after confirmation", async () => {
    const channels = createServer({
      slackApp,
      chatServices: [slackService({})],
    });
    const server = await removalMenu("slack", channels, null);
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Remove from Slack" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Remove @Build Bot from Slack?",
    });
    expect(server.sent("slack-app.disconnect")).toEqual([]);
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() =>
      expect(server.sent("slack-app.disconnect")).toHaveLength(1),
    );
  });

  it("honours Telegram's own refusal even when Channels allows changes", async () => {
    const channels = createServer({
      telegram: { ...telegramRead(telegramConnected({})), canEdit: false },
    });
    const server = await removalMenu("telegram", channels, null);
    await waitFor(() => expect(server.sent("telegram.get")).toHaveLength(1));
    expect(
      screen.queryByRole("menuitem", { name: "Remove from Telegram" }),
    ).toBeNull();
  });

  it("opens Channels to edit a shared Slack handle and its bindings together", async () => {
    const server = await removalMenu("slack", createServer({}), null);
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Remove from Slack" }),
    );
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      botChatId: BOT.botChatId,
      initialTab: "channels",
    });
    expect(server.sent("slack-app.disconnect")).toEqual([]);
  });

  it("keeps a refused Jira removal focused and retries the same app", async () => {
    let attempts = 0;
    const channels = createServer({
      jiraApp: (request) => {
        const { op } = request;
        if (op === "jira-app.get")
          return Promise.resolve({
            kind: "ok",
            answer: { op, jiraApp: jiraAppOf("connected", BOT.title) },
          });
        if (op !== "jira-app.disconnect") return null;
        attempts++;
        if (attempts === 1) return Promise.resolve({ kind: "unavailable" });
        return Promise.resolve({
          kind: "ok",
          answer: { op, jiraApp: jiraAppOf("none", BOT.title) },
        });
      },
    });
    const server = await removalMenu("jira", channels, null);
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Remove from Jira" }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Remove Build bot from Jira?",
    });
    const confirm = within(question).getByRole("button", { name: "Remove" });
    await userEvent.click(confirm);
    await within(question).findByText("Couldn't remove it. Try again.");
    expect(document.activeElement).toBe(confirm);
    await userEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const writes = server.sent("jira-app.disconnect");
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
  });

  it("asks before Remove from Telegram through the same question as the button", async () => {
    const channels = createServer({
      telegram: telegramRead(telegramConnected({})),
    });
    const server = await removalMenu("telegram", channels, null);
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Remove from Telegram" }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Remove Telegram from Build bot?",
    });
    expect(server.sent("telegram.remove")).toEqual([]);
    await userEvent.click(
      within(question).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(server.sent("telegram.remove")).toHaveLength(1));
  });

  it("keeps Resume and shows the failure beside the bot", async () => {
    const state = settings({ paused });
    state.placePauseFailure = { kind: "unavailable" };
    await openList(
      { ...NO_READS, places: { teams: state } },
      chat("teams", true),
    );
    const resume = await screen.findByRole("button", {
      name: "Resume Build bot",
    });
    await userEvent.click(resume);
    await screen.findByText("Couldn't resume it. Try again.");
    expect(resume.isConnected).toBe(true);
    expect(screen.getByText("Paused")).toBeDefined();
  });
});

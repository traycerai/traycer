import { withRouter } from "@/__tests__/connector-router";
import { setupConnectorUser } from "@/__tests__/connector-user";
import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBotActivity } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type { TelegramState } from "@traycer/protocol/environment/connector-telegram";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useBotTelegram } from "@/hooks/bot-connectors/use-bot-telegram";
import { historyTask } from "@/components/epics/__tests__/history-item-fixture";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  STAMP,
  TELEGRAM_SETUP_ID,
  telegramCodeUrl,
  telegramConnected,
  telegramRead,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  closeBotSettings,
  openBotSettings,
  setBotSettingsAside,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { savedChatAppearance } from "@/lib/task-bots/mascot-mark";
import { requestBotChoice } from "@/stores/settings/connectors-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { negotiateMethods } from "./mcp-skills-test-support";
import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  MCP_SERVERS_PATH,
} from "./environment-connectors-support";
import {
  defaultSlackDisconnectedService,
  searchDrawn,
  sentryServiceRow,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  TEAM_TEST_VIEWER,
  mountSignedInTeamPage,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  connectorNamed,
  connectorsNamed,
  isTile,
  listedConnectors,
  standingOf,
} from "./connector-list-test-support";

function editableBot(
  letter: string,
  title: string,
  taskTitle: string,
): ConnectorEditableBot {
  return {
    taskId: `task-${letter}`,
    botOwnerKey: `owner-${letter}`,
    botChatId: `chat-${letter}`,
    title,
    taskTitle,
  };
}

const BUILD = editableBot("a", "Build bot", "Checkout");
const RELEASE = editableBot("b", "Release bot", "Releases");
const DOCS = editableBot("c", "Docs bot", "Handbook");
const BOTS = [BUILD, RELEASE, DOCS];

const WAITING: TelegramState = {
  kind: "waiting",
  setupId: TELEGRAM_SETUP_ID,
  endsAt: Date.parse("2099-01-01T00:00:00.000Z"),
  startedByMe: true,
  startedByName: "Sam",
};
const OTHER: TelegramState = {
  ...WAITING,
  setupId: "0b6f7c1e-5b0e-4f0a-9d53-6a1f2c3d4e5f",
  startedByMe: false,
  startedByName: "Robin",
};
const UNFINISHED: TelegramState = {
  kind: "unfinished",
  setupId: TELEGRAM_SETUP_ID,
  username: "triage_bot",
};
const YOURS = /^Your connectors/u;
const ADD = /^Add a connector/u;
const SCAN = "Or scan with your phone";
const INITIAL_WIDTH = window.innerWidth;

afterEach(() => {
  closeBotSettings();
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: INITIAL_WIDTH,
  });
});

vi.mock("@/hooks/home/use-history-query", () => ({
  useHistoryQuery: () => ({
    data: { items: [historyTask("task-new", "Ship the release", {})] },
    hasNextPage: false,
    isFetchingNextPage: false,
    isPending: false,
    cloudPagePending: false,
    error: null,
    fetchNextPage: vi.fn<() => void>(),
    refetch: () => Promise.resolve(undefined),
  }),
}));

vi.mock("../held-task-session", () => ({
  HeldTaskSession: (props: { readonly children: ReactNode }) => props.children,
}));

interface TelegramServerState {
  /** The connectors besides Telegram. */
  services: readonly EnvironmentConnectorSummary[];
  editableBots: readonly ConnectorEditableBot[];
  readonly states: Map<string, TelegramState>;
  /** Bots whose own read says this person may not change them. */
  readonly lockedChats: Set<string>;
  /** Bots whose own read fails for now. */
  readonly unreadableChats: Set<string>;
  /** Waiting setups the list goes on naming whatever became of them. */
  staleWaiting: readonly ConnectorEditableBot[];
  /** Answers every `bots.telegram` with this instead. */
  listFailure: "not_found" | "unavailable" | null;
  /** Bots whose times the server knows. A server from before sends none. */
  readonly activity: Map<string, ConnectorBotActivity>;
  activityFails: boolean;
  /** Holds an answer with times, as the server knew them when asked. */
  activityGate: Promise<void> | null;
  /** Holds each `bots.telegram` answer until it settles. */
  listGate: Promise<void> | null;
  cancelFails: boolean;
  dismissFails: boolean;
  claimGate: Promise<void> | null;
  cancelGate: Promise<void> | null;
  readonly requests: BotConnectorSettingsRequest[];
}

interface TelegramServer extends TelegramServerState {
  readonly client: BotConnectorSettingsClient;
  /** The requests of one kind, in order. */
  readonly sent: (
    op: BotConnectorSettingsRequest["op"],
  ) => BotConnectorSettingsRequest[];
}

/** One Telegram state per bot, which every Telegram read and write goes by. */
function telegramServer(): TelegramServer {
  const server: TelegramServerState = {
    services: [defaultSlackDisconnectedService()],
    editableBots: BOTS,
    states: new Map(),
    lockedChats: new Set(),
    unreadableChats: new Set(),
    staleWaiting: [],
    listFailure: null,
    activity: new Map(),
    activityFails: false,
    activityGate: null,
    listGate: null,
    cancelFails: false,
    dismissFails: false,
    claimGate: null,
    cancelGate: null,
    requests: [],
  };
  const stateOf = (chatId: string): TelegramState =>
    server.states.get(chatId) ?? { kind: "none" };
  const setupOf = (chatId: string): string => {
    const state = stateOf(chatId);
    return state.kind === "waiting" ? state.setupId : TELEGRAM_SETUP_ID;
  };
  const list = (timed: boolean): BotConnectorSettingsResult => {
    if (server.listFailure !== null) return { kind: server.listFailure };
    const waiting = BOTS.filter(
      (bot) =>
        stateOf(bot.botChatId).kind === "waiting" ||
        server.staleWaiting.includes(bot),
    );
    const connected = BOTS.filter(
      (bot) => stateOf(bot.botChatId).kind === "connected",
    );
    return {
      kind: "ok",
      answer: {
        op: "bots.telegram",
        telegram: {
          connected: connected.length,
          waiting: waiting.map((bot) => ({
            bot: keyOf(bot),
            botName: bot.title,
            setupId: setupOf(bot.botChatId),
          })),
          taken: connected.map((bot) => {
            const activity = server.activity.get(bot.botChatId);
            return timed && activity !== undefined
              ? { ...keyOf(bot), activity }
              : keyOf(bot);
          }),
        },
      },
    };
  };
  const answer = (
    request: BotConnectorSettingsRequest,
  ): BotConnectorSettingsResult => {
    switch (request.op) {
      case "bots.list":
        return {
          kind: "ok",
          answer: { op: request.op, bots: [...server.editableBots] },
        };
      case "telegram.get": {
        const chatId = request.bot.botChatId;
        if (server.unreadableChats.has(chatId)) return { kind: "unavailable" };
        const read = telegramRead(stateOf(chatId));
        return {
          kind: "ok",
          answer: {
            op: request.op,
            telegram: server.lockedChats.has(chatId)
              ? { ...read, canEdit: false }
              : read,
          },
        };
      }
      case "telegram.claim": {
        server.states.set(request.write.botChatId, WAITING);
        return {
          kind: "ok",
          answer: {
            op: request.op,
            code: {
              url: telegramCodeUrl(1),
              setupId: TELEGRAM_SETUP_ID,
              codeEndsAt: Date.now() + 10 * 60_000,
              setupEndsAt: Date.now() + 60 * 60_000,
            },
          },
        };
      }
      case "telegram.cancel":
        if (server.cancelFails) return { kind: "unavailable" };
        server.states.delete(request.write.botChatId);
        return {
          kind: "ok",
          answer: { op: request.op, state: { kind: "none" } },
        };
      case "picture.get":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            picture: {
              pictureId: null,
              pictureUrl: null,
              source: null,
              updatedAt: STAMP,
            },
          },
        };
      case "picture.stage":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            pending: { pictureId: "picture-1", expectedUpdatedAt: STAMP },
          },
        };
      case "telegram.dismiss":
        if (server.dismissFails) return { kind: "unavailable" };
        server.states.delete(request.write.botChatId);
        return {
          kind: "ok",
          answer: { op: request.op, state: { kind: "none" } },
        };
      default:
        return { kind: "not_found" };
    }
  };
  const signIn = { identity: TEAM_TEST_VIEWER, session: 1, credential: 1 };
  const client: BotConnectorSettingsClient = {
    signIn: () => signIn,
    subscribe: () => () => undefined,
    send: async (request) => {
      server.requests.push(request);
      if (request.op === "telegram.claim") {
        const made = answer(request);
        await server.claimGate;
        return made;
      }
      if (request.op === "telegram.cancel") {
        await server.cancelGate;
        return answer(request);
      }
      if (request.op !== "bots.telegram") return answer(request);
      await server.listGate;
      if (!request.activity) return list(false);
      const timed: BotConnectorSettingsResult = server.activityFails
        ? { kind: "unavailable" }
        : list(true);
      await server.activityGate;
      return timed;
    },
  };
  const sent = (op: BotConnectorSettingsRequest["op"]) =>
    server.requests.filter((request) => request.op === op);
  return Object.assign(server, { client, sent });
}

function keyOf({ taskId, botOwnerKey, botChatId }: ConnectorEditableBot) {
  return { taskId, botOwnerKey, botChatId };
}

interface Page {
  readonly harness: TeamPageHarness;
  /** Asks the server again for one of Telegram's reads. */
  readonly reread: (read: "telegram" | "telegram-bots") => Promise<void>;
}

/** The Connectors page over `server`'s connectors and bots. */
function mountPage(server: TelegramServer, role: "editor" | "viewer"): Page {
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(poolSource(role), {
    ...handlers({ servers: () => [], hostServers: [] }),
    "environment.configuration.revision": () => ({ revision: "1" }),
  });
  harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({ servers: [] }),
  }));
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({ connectors: server.services }),
  }));
  const defaults = harness.queryClient.getDefaultOptions();
  harness.queryClient.setDefaultOptions({
    ...defaults,
    // A read that is tried again is tried at once, while answers live 5 minutes as in the app.
    queries: { ...defaults.queries, retryDelay: 0, gcTime: 5 * 60_000 },
  });
  render(
    <BotConnectorSettingsClientContext value={server.client}>
      <EnvironmentMcpServersPage />
    </BotConnectorSettingsClientContext>,
    { wrapper: withRouter(harness) },
  );
  const reread = (read: "telegram" | "telegram-bots") =>
    act(() =>
      harness.queryClient.refetchQueries({
        queryKey: ["bot-connector-settings", read],
      }),
    );
  return { harness, reread };
}

/** The page once it has drawn what the server has of Telegram. */
async function openPage(server: TelegramServer, role: "editor" | "viewer") {
  const page = mountPage(server, role);
  await searchDrawn(page.harness);
  await settled(page.harness);
  return page;
}

function telegramTile(): HTMLElement {
  return screen.getByRole("button", { name: "Connect Telegram" });
}

/** The switch for the part of the list that is open, or not. */
function partTab(name: RegExp, selected: boolean): HTMLElement {
  return screen.getByRole("tab", { name, selected });
}

function telegramLine(): string {
  return standingOf(connectorNamed("Telegram"));
}

async function pickFrom(button: HTMLElement, bot: RegExp): Promise<void> {
  await setupConnectorUser().click(button);
  const dialog = screen.getByRole("dialog", {
    name: "Which bot should be in Telegram?",
  });
  await setupConnectorUser().click(
    await within(dialog).findByRole("button", { name: bot }),
  );
}

/** What an open choice of a bot offers, in order. */
function pickNames(dialog: HTMLElement): string[] {
  return Array.from(
    within(dialog)
      .getByRole("list")
      .querySelectorAll<HTMLButtonElement>(":scope > li > button"),
  ).map(({ textContent }) => textContent);
}

/** Waits for the code itself: its panel opens before the claim is sent. */
function codeDrawn(): Promise<HTMLElement> {
  return screen.findByRole("img", { name: SCAN });
}

async function pressCancel(): Promise<void> {
  await setupConnectorUser().click(
    within(connectorNamed("Telegram")).getByRole("button", { name: "Cancel" }),
  );
}

/** Opens the bots under Telegram's row, for its "Add a bot". */
async function addButton(count: string): Promise<HTMLElement> {
  const row = connectorNamed("Telegram");
  await setupConnectorUser().click(
    within(row).getByRole("button", { name: count }),
  );
  return within(row).getByRole("button", { name: "Add a bot" });
}

/** Whether the Telegram tile was drawn at all from here on. */
function watchForTile() {
  const tile = '[aria-label="Connect Telegram"]';
  let drawn = false;
  const look = (records: readonly MutationRecord[]): void => {
    drawn ||= records.some((record) =>
      [...record.addedNodes].some(
        (node) =>
          node instanceof Element &&
          (node.matches(tile) || node.querySelector(tile) !== null),
      ),
    );
  };
  const observer = new MutationObserver(look);
  observer.observe(document.body, { childList: true, subtree: true });
  return () => {
    look(observer.takeRecords());
    observer.disconnect();
    return drawn;
  };
}

describe("Telegram in the list of connectors", () => {
  it("opens a Telegram-labeled task chooser when there are no editable bots", async () => {
    const server = telegramServer();
    server.editableBots = [];
    await openPage(server, "editor");

    await setupConnectorUser().click(telegramTile());

    const chooser = await screen.findByRole("dialog", {
      name: "New bot for Telegram",
    });
    expect(within(chooser).getByText("Choose a task")).toBeTruthy();
  });

  it("is a tile that asks which bot, and only then reads the bots", async () => {
    const server = telegramServer();
    await openPage(server, "editor");
    expect(isTile(connectorNamed("Telegram"))).toBe(true);
    expect(server.sent("bots.list")).toEqual([]);

    await setupConnectorUser().click(telegramTile());

    const dialog = screen.getByRole("dialog", {
      name: "Which bot should be in Telegram?",
    });
    expect(
      await within(dialog).findByRole("button", { name: /Release bot/u }),
    ).toBeTruthy();
    expect(pickNames(dialog)).toEqual([
      "New bot",
      "Build botCheckout",
      "Release botReleases",
      "Docs botHandbook",
    ]);
    expect(server.sent("bots.list")).toHaveLength(1);
    expect(server.sent("telegram.claim")).toEqual([]);
  });

  it("takes a picked bot from its code to the count without becoming a tile", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    const search = screen.getByRole<HTMLInputElement>("searchbox");
    fireEvent.change(search, { target: { value: "telegram" } });

    await pickFrom(telegramTile(), /Build bot/u);

    expect(search.value).toBe("");
    expect(telegramLine()).toBe("Waiting for Telegram · Build bot");
    expect(await codeDrawn()).toBeTruthy();
    expect(server.sent("telegram.claim")).toHaveLength(1);
    const tileDrawn = watchForTile();

    // Create was pressed in Telegram, and the list is slow to count the bot.
    const gate = Promise.withResolvers<undefined>();
    server.listGate = gate.promise;
    server.states.set(BUILD.botChatId, telegramConnected({}));
    const listReads = server.sent("bots.telegram").length;
    await page.reread("telegram");
    await waitFor(() =>
      expect(server.sent("bots.telegram").length).toBeGreaterThan(listReads),
    );
    await waitFor(() => expect(screen.queryByText(SCAN)).toBeNull());
    expect(isTile(connectorNamed("Telegram"))).toBe(false);

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => expect(telegramLine()).toBe("Connected"));
    expect(await addButton("1 bot")).toBeTruthy();
    expect(tileDrawn()).toBe(false);
    expect(server.sent("telegram.claim")).toHaveLength(1);
  });

  it("waits for Telegram's count before it opens on the connectors there are", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    const gate = Promise.withResolvers<undefined>();
    server.listGate = gate.promise;
    const { harness } = mountPage(server, "editor");
    await waitFor(() => {
      expect(connectorsNamed("Slack")).toHaveLength(1);
      expect(server.sent("bots.telegram")).toHaveLength(1);
      expect(harness.queryClient.isFetching()).toBe(1);
    });

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await settled(harness);

    expect(await screen.findByRole("button", { name: "1 bot" })).toBeTruthy();
    expect(partTab(YOURS, true)).toBeTruthy();
  });

  it("opens the connectors there are for a picked bot, and goes back to Telegram's tile on Cancel", async () => {
    const server = telegramServer();
    server.services = [
      defaultSlackDisconnectedService(),
      sentryServiceRow({
        status: "connected",
        statusReason: null,
        approval: null,
        tools: null,
      }),
    ];
    const page = await openPage(server, "editor");
    await setupConnectorUser().click(partTab(ADD, false));

    await pickFrom(telegramTile(), /Build bot/u);

    await codeDrawn();
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Close Telegram" }),
    );
    expect(partTab(YOURS, true)).toBeTruthy();
    expect(telegramLine()).toBe("Waiting for Telegram · Build bot");

    await pressCancel();
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(1));
    await settled(page.harness);

    await waitFor(() => expect(partTab(ADD, true)).toBeTruthy());
    await waitFor(() => expect(document.activeElement).toBe(telegramTile()));
  });

  it("keeps the bot's row after Cancel until a link still being made has ended", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    await pickFrom(telegramTile(), /Build bot/u);
    await codeDrawn();
    const gate = Promise.withResolvers<undefined>();
    server.claimGate = gate.promise;
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Copy link" }),
    );

    await pressCancel();
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(1));
    await waitFor(() => {
      // The link, and the wait for it to end.
      expect(page.harness.queryClient.isMutating()).toBe(2);
      expect(page.harness.queryClient.isFetching()).toBe(0);
    });
    expect(isTile(connectorNamed("Telegram"))).toBe(false);

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(2));
    await waitFor(() => expect(isTile(connectorNamed("Telegram"))).toBe(true));
  });

  it("asks for a picked bot's code only once a link cancelled in its own window has ended", async () => {
    const server = telegramServer();
    const { harness } = await openPage(server, "editor");
    const Router = withRouter(harness);
    const ownWindow = renderHook(
      () =>
        useBotTelegram({
          bot: keyOf(BUILD),
          offered: true,
          canEdit: true,
          listedLook: undefined,
        }),
      {
        wrapper: ({ children }) => (
          <Router>
            <BotConnectorSettingsClientContext value={server.client}>
              {children}
            </BotConnectorSettingsClientContext>
          </Router>
        ),
      },
    );
    await waitFor(() => expect(ownWindow.result.current.canEdit).toBe(true));
    await act(async () => {
      await ownWindow.result.current.openCode();
    });
    const gate = Promise.withResolvers<undefined>();
    server.claimGate = gate.promise;
    act(() => {
      ownWindow.result.current.plainLink().catch(() => undefined);
    });
    act(() => ownWindow.result.current.cancel());
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(1));
    ownWindow.unmount();

    await pickFrom(telegramTile(), /Build bot/u);
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(server.sent("telegram.claim")).toHaveLength(2);

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    expect(await codeDrawn()).toBeTruthy();
    expect(server.sent("telegram.claim")).toHaveLength(3);
    expect(server.sent("telegram.cancel")).toHaveLength(2);
  });

  it("asks for no code while a search hides a setup that waits, nor once the search is cleared", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    await pickFrom(telegramTile(), /Build bot/u);
    await codeDrawn();
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Close Telegram" }),
    );
    expect(screen.queryByText(SCAN)).toBeNull();

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "slack" },
    });
    await settled(page.harness);

    expect(listedConnectors()).toEqual({ rows: [], tiles: ["Slack"] });
    expect(screen.queryByText(SCAN)).toBeNull();

    await userEvent.clear(screen.getByRole("searchbox"));
    await settled(page.harness);

    expect(telegramLine()).toBe("Waiting for Telegram · Build bot");
    expect(server.sent("telegram.claim")).toHaveLength(1);
    expect(screen.queryByText(SCAN)).toBeNull();
  });

  it("sends the listed look's picture of a picked bot, whose task isn't open, before it asks for the code", async () => {
    const appearance = {
      ...savedChatAppearance(BUILD.botChatId, null),
      color: "#123456",
    };
    const server = telegramServer();
    server.editableBots = [{ ...BUILD, appearance }];
    await openPage(server, "editor");

    await pickFrom(telegramTile(), /Build bot/u);

    expect(await codeDrawn()).toBeTruthy();
    expect(
      server.requests
        .map((request) => request.op)
        .filter((op) => op.startsWith("picture.") || op === "telegram.claim"),
    ).toEqual([
      "picture.get",
      "picture.stage",
      "picture.update",
      "telegram.claim",
    ]);
    expect(server.sent("picture.stage")).toMatchObject([
      {
        upload: {
          ...keyOf(BUILD),
          source: await botPictureSourceOf(appearance),
        },
      },
    ]);
  });

  it("lists its bots by name, and opens one on its Channels", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    server.states.set(RELEASE.botChatId, telegramConnected({}));
    await openPage(server, "editor");
    const row = connectorNamed("Telegram");
    expect(telegramLine()).toBe("Connected");
    expect(server.sent("bots.list")).toEqual([]);

    await setupConnectorUser().click(
      within(row).getByRole("button", { name: "2 bots" }),
    );

    await within(row).findByText("Build bot");
    expect(within(row).getByText("Release bot")).toBeTruthy();
    expect(within(row).queryByText("Docs bot")).toBeNull();
    await setupConnectorUser().click(
      within(row).getByRole("button", { name: "Edit Release bot" }),
    );
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: RELEASE.taskId,
      botChatId: RELEASE.botChatId,
      initialTab: "channels",
    });
  });

  it("says when each was last active and filters by it", async () => {
    const server = telegramServer();
    for (const bot of BOTS)
      server.states.set(bot.botChatId, telegramConnected({}));
    server.activity.set(BUILD.botChatId, { lastAt: STAMP, addedAt: null });
    server.activity.set(RELEASE.botChatId, {
      lastAt: null,
      addedAt: new Date().toISOString(),
    });
    await openPage(server, "editor");
    const row = connectorNamed("Telegram");
    await addButton("3 bots");

    await within(row).findByText(/^Active .+ ago$/u);
    expect(within(row).getAllByText("Never active")).toHaveLength(1);
    expect(within(row).getByText("Docs bot")).toBeTruthy();
    await setupConnectorUser().click(
      within(row).getByRole("button", { name: "Filter" }),
    );
    await setupConnectorUser().click(screen.getByText("Over 2 days ago"));
    expect(within(row).getByText("Build bot")).toBeTruthy();
    expect(within(row).queryByText("Release bot")).toBeNull();
    expect(within(row).queryByText("Docs bot")).toBeNull();
  });

  it("reads the times again when a bot comes back, not when one leaves or the list is read", async () => {
    const server = telegramServer();
    for (const bot of [BUILD, RELEASE]) {
      server.states.set(bot.botChatId, telegramConnected({}));
      server.activity.set(bot.botChatId, { lastAt: null, addedAt: null });
    }
    const page = await openPage(server, "editor");
    const row = connectorNamed("Telegram");
    const reads = () =>
      server.requests.filter(
        (request) => request.op === "bots.telegram" && request.activity,
      ).length;
    await addButton("2 bots");
    await waitFor(() =>
      expect(within(row).getAllByText("Never active")).toHaveLength(2),
    );
    await page.reread("telegram-bots");
    expect(reads()).toBe(1);

    server.states.delete(BUILD.botChatId);
    await page.reread("telegram-bots");
    await waitFor(() =>
      expect(within(row).getAllByText("Never active")).toHaveLength(1),
    );
    expect(reads()).toBe(1);
    server.activity.set(BUILD.botChatId, { lastAt: STAMP, addedAt: null });
    server.states.set(BUILD.botChatId, telegramConnected({}));
    await page.reread("telegram-bots");

    await within(row).findByText(/^Active .+ ago$/u);
    expect(within(row).getAllByText("Never active")).toHaveLength(1);
    expect(reads()).toBe(2);
  });

  it("doesn't take the times of a read from before the row was closed", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    server.activity.set(BUILD.botChatId, { lastAt: null, addedAt: null });
    const before = Promise.withResolvers<void>();
    server.activityGate = before.promise;
    await openPage(server, "editor");
    const row = connectorNamed("Telegram");
    const timedReads = () =>
      server.requests.filter(
        (request) => request.op === "bots.telegram" && request.activity,
      );
    await addButton("1 bot");
    await waitFor(() => expect(timedReads()).toHaveLength(1));
    await addButton("1 bot");

    server.activityGate = null;
    server.activity.set(BUILD.botChatId, { lastAt: STAMP, addedAt: null });
    await addButton("1 bot");
    await within(row).findByText(/^Active .+ ago$/u);
    await act(async () => {
      before.resolve();
      await before.promise;
    });

    expect(within(row).queryByText("Never active")).toBeNull();
    expect(timedReads()).toHaveLength(2);
  });

  it("drops the times when they can't be read again", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    server.activity.set(BUILD.botChatId, { lastAt: null, addedAt: null });
    await openPage(server, "editor");
    const row = connectorNamed("Telegram");
    await addButton("1 bot");
    await within(row).findByText("Never active");

    server.activityFails = true;
    fireEvent.focus(window);

    await waitFor(() =>
      expect(within(row).queryByText("Never active")).toBeNull(),
    );
    expect(within(row).getByText("Build bot")).toBeTruthy();
    expect(within(row).queryByRole("button", { name: "Filter" })).toBeNull();
  });

  it("shows no times and no filter with a server that doesn't know them", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    await openPage(server, "editor");
    const row = connectorNamed("Telegram");
    await addButton("1 bot");

    await within(row).findByText("Build bot");
    await waitFor(() =>
      expect(server.sent("bots.telegram")).toContainEqual(
        expect.objectContaining({ activity: true }),
      ),
    );
    expect(within(row).queryByText(/active/iu)).toBeNull();
    expect(within(row).queryByRole("button", { name: "Filter" })).toBeNull();
  });

  it("offers only the bots that aren't there, and counts the ones this person can't edit", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    server.states.set(RELEASE.botChatId, telegramConnected({}));
    server.editableBots = [BUILD, DOCS];
    await openPage(server, "editor");

    const add = await addButton("2 bots");
    const row = connectorNamed("Telegram");
    expect(await within(row).findByText("1 bot you can't edit")).toBeTruthy();
    await setupConnectorUser().click(add);

    const dialog = screen.getByRole("dialog", {
      name: "Which bot should be in Telegram?",
    });
    await within(dialog).findByRole("button", { name: /Docs bot/u });
    expect(pickNames(dialog)).toEqual(["New bot", "Docs botHandbook"]);
  });

  it("asks a new bot to add itself where every bot is there already", async () => {
    const server = telegramServer();
    for (const bot of BOTS)
      server.states.set(bot.botChatId, telegramConnected({}));
    await openPage(server, "editor");
    await setupConnectorUser().click(await addButton("3 bots"));
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "Ship the release" }),
    );

    expect(
      (
        await screen.findByRole<HTMLTextAreaElement>("textbox", {
          name: "First message",
        })
      ).value,
    ).toBe("Add yourself to Telegram.");
  });

  it("opens the choice of a bot by itself where a link asks for it, also while a bot's window is aside", async () => {
    await openPage(telegramServer(), "editor");

    act(() => {
      openBotSettings(RELEASE.taskId, RELEASE.botChatId, null, null);
      const { target } = useBotSettingsDialogStore.getState();
      if (target === null) throw new Error("No bot's window is open");
      setBotSettingsAside(target.opening, true);
      requestBotChoice({
        environmentId: "env-a",
        catalogueId: "telegram",
        addToBot: true,
        act: useSettingsEnvironmentPickStore.getState().acts,
      });
    });

    const dialog = await screen.findByRole("dialog", {
      name: "Which bot should be in Telegram?",
    });
    expect(
      await within(dialog).findByRole("button", { name: /Build bot/u }),
    ).toBeTruthy();
  });

  it.each([
    { others: "no other bot is there", connected: [], line: null },
    {
      others: "another bot is there",
      connected: [RELEASE],
      line: "Connected",
    },
  ])(
    "ends a cancelled setup for good where $others",
    async ({ connected, line }) => {
      const server = telegramServer();
      for (const bot of connected)
        server.states.set(bot.botChatId, telegramConnected({}));
      const page = await openPage(server, "editor");
      await pickFrom(
        line === null ? telegramTile() : await addButton("1 bot"),
        /Build bot/u,
      );
      await codeDrawn();
      await page.reread("telegram-bots");
      const expectEnded = (): void => {
        if (line === null)
          expect(isTile(connectorNamed("Telegram"))).toBe(true);
        else expect(telegramLine()).toBe(line);
      };

      await pressCancel();

      await waitFor(() => {
        expectEnded();
        expect(server.sent("telegram.cancel")).toHaveLength(1);
      });
      server.staleWaiting = [BUILD];
      await page.reread("telegram-bots");
      await settled(page.harness);
      expectEnded();
      expect(server.sent("telegram.claim")).toHaveLength(1);
    },
  );

  it("ignores setups started elsewhere and keeps its count and Add a bot", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, OTHER);
    const page = await openPage(server, "editor");

    expect(isTile(connectorNamed("Telegram"))).toBe(true);
    expect(server.sent("telegram.get")).toEqual([]);

    server.states.set(RELEASE.botChatId, telegramConnected({}));
    await page.reread("telegram-bots");
    await settled(page.harness);

    expect(telegramLine()).toBe("Connected");
    expect(await addButton("1 bot")).toBeTruthy();
    expect(server.sent("telegram.get")).toEqual([]);
  });

  it("waits for a fresh read after this window cached none, instead of acting on the remembered answer", async () => {
    const server = telegramServer();
    server.lockedChats.add(BUILD.botChatId);
    const page = await openPage(server, "editor");

    // First pick reads none with canEdit: false, dropping the row and caching none for 5 minutes.
    await pickFrom(telegramTile(), /Build bot/u);
    await waitFor(() => expect(isTile(connectorNamed("Telegram"))).toBe(true));
    await settled(page.harness);
    expect(server.sent("telegram.claim")).toEqual([]);

    // The bot becomes editable and unfinished elsewhere; picking it must not drop the row or claim.
    server.lockedChats.clear();
    server.states.set(BUILD.botChatId, UNFINISHED);
    await pickFrom(telegramTile(), /Build bot/u);
    expect(await screen.findByRole("button", { name: "Finish" })).toBeTruthy();
    await settled(page.harness);
    expect(server.sent("telegram.claim")).toEqual([]);

    // Dismissing returns to none in cache; if it becomes unfinished again elsewhere, picking still shows Finish.
    await setupConnectorUser().click(
      within(connectorNamed("Telegram")).getByRole("button", {
        name: "Dismiss",
      }),
    );
    await waitFor(() => {
      expect(isTile(connectorNamed("Telegram"))).toBe(true);
      expect(server.sent("telegram.dismiss")).toHaveLength(1);
    });
    await settled(page.harness);
    server.states.set(BUILD.botChatId, UNFINISHED);
    await pickFrom(telegramTile(), /Build bot/u);
    expect(await screen.findByRole("button", { name: "Finish" })).toBeTruthy();
    await settled(page.harness);
    expect(server.sent("telegram.claim")).toEqual([]);
  });

  it("opens a code when a bot removed elsewhere is picked again", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    await pickFrom(telegramTile(), /Build bot/u);
    await codeDrawn();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    await page.reread("telegram");
    await waitFor(() => expect(telegramLine()).toBe("Connected"));

    server.states.delete(BUILD.botChatId);
    await page.reread("telegram-bots");
    await settled(page.harness);
    const claims = server.sent("telegram.claim").length;

    await pickFrom(telegramTile(), /Build bot/u);
    expect(await codeDrawn()).toBeTruthy();
    await settled(page.harness);
    expect(server.sent("telegram.claim")).toHaveLength(claims + 1);
  });

  it("keeps the row to try again when Cancel fails, and waits until Cancel settles", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    await pickFrom(telegramTile(), /Build bot/u);
    await codeDrawn();

    server.cancelFails = true;
    await pressCancel();
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(1));
    await settled(page.harness);
    await page.reread("telegram-bots");
    await settled(page.harness);

    expect(telegramLine()).toBe("Waiting for Telegram · Build bot");

    const gate = Promise.withResolvers<undefined>();
    server.cancelFails = false;
    server.cancelGate = gate.promise;
    await pressCancel();
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(2));
    expect(isTile(connectorNamed("Telegram"))).toBe(false);

    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => expect(isTile(connectorNamed("Telegram"))).toBe(true));
  });

  it("holds the row until a cancelled claim ends its setup, so the next pick keeps its new code", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    const gate = Promise.withResolvers<undefined>();
    server.claimGate = gate.promise;

    await pickFrom(telegramTile(), /Build bot/u);
    await waitFor(() => expect(server.sent("telegram.claim")).toHaveLength(1));
    await pressCancel();
    expect(isTile(connectorNamed("Telegram"))).toBe(false);

    server.claimGate = null;
    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() => expect(server.sent("telegram.cancel")).toHaveLength(1));
    await waitFor(() => expect(isTile(connectorNamed("Telegram"))).toBe(true));

    await pickFrom(telegramTile(), /Build bot/u);
    expect(await codeDrawn()).toBeTruthy();
    await page.reread("telegram");
    await settled(page.harness);
    expect(screen.queryByRole("img", { name: SCAN })).not.toBeNull();
  });

  it("says a Cancel pressed before the code failed, and keeps the row to try again", async () => {
    const server = telegramServer();
    await openPage(server, "editor");
    const failed = vi.spyOn(toast, "error");
    const gate = Promise.withResolvers<undefined>();
    server.claimGate = gate.promise;
    server.cancelFails = true;

    await pickFrom(telegramTile(), /Build bot/u);
    await waitFor(() => expect(server.sent("telegram.claim")).toHaveLength(1));
    await pressCancel();
    await act(async () => {
      gate.resolve(undefined);
      await gate.promise;
    });
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith("Couldn’t cancel. Try again."),
    );
    expect(telegramLine()).toBe("Waiting for Telegram · Build bot");

    server.cancelFails = false;
    await pressCancel();
    await waitFor(() => {
      expect(isTile(connectorNamed("Telegram"))).toBe(true);
      expect(server.sent("telegram.cancel")).toHaveLength(2);
    });
    failed.mockRestore();
  });

  it("reads the Telegram list again when the person comes back to the window", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    const initialReads = server.sent("bots.telegram").length;
    server.states.set(BUILD.botChatId, telegramConnected({}));

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await settled(page.harness);

    expect(server.sent("bots.telegram").length).toBeGreaterThan(initialReads);
    expect(telegramLine()).toBe("Connected");
  });

  it("ignores a press while the list is held, without opening the picker once released", async () => {
    const server = telegramServer();
    const page = mountPage(server, "editor");
    page.harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          defaultSlackDisconnectedService(),
          {
            catalogueId: "hugging-face",
            tools: { status: "disconnected", serverId: null },
            events: null,
            actionSnapshot: EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    await searchDrawn(page.harness);
    await settled(page.harness);

    const hold = Promise.withResolvers<undefined>();
    const reached = Promise.withResolvers<undefined>();
    page.harness.cloudResponses.set(`POST ${MCP_SERVERS_PATH}`, async () => {
      reached.resolve(undefined);
      await hold.promise;
      return { status: 503, text: "{}" };
    });

    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Connect Hugging Face" }),
    );
    await reached.promise;
    // Adding Hugging Face opened the other part.
    await setupConnectorUser().click(
      await screen.findByRole("tab", { name: ADD }),
    );
    await waitFor(() =>
      expect(telegramTile().getAttribute("aria-disabled")).toBe("true"),
    );

    await setupConnectorUser().click(telegramTile());
    expect(
      screen.queryByRole("dialog", {
        name: "Which bot should be in Telegram?",
      }),
    ).toBeNull();

    await act(async () => {
      hold.resolve(undefined);
      await hold.promise;
    });
    await waitFor(() =>
      expect(telegramTile().getAttribute("aria-disabled")).toBeNull(),
    );
    await settled(page.harness);
    expect(
      screen.queryByRole("dialog", {
        name: "Which bot should be in Telegram?",
      }),
    ).toBeNull();
    expect(server.sent("bots.list")).toEqual([]);
  });

  it("opens a sheet on a phone to pick a bot", async () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 390,
    });
    const server = telegramServer();
    await openPage(server, "editor");

    await setupConnectorUser().click(telegramTile());
    const sheet = await screen.findByRole("dialog", {
      name: "Which bot should be in Telegram?",
    });
    await setupConnectorUser().click(
      await within(sheet).findByRole("button", { name: /Build bot/u }),
    );

    expect(await codeDrawn()).toBeTruthy();
  });

  async function pickUnreadable() {
    const server = telegramServer();
    server.unreadableChats.add(BUILD.botChatId);
    const page = await openPage(server, "editor");
    await pickFrom(telegramTile(), /Build bot/u);
    await waitFor(() => expect(telegramLine()).toBe("Couldn't load Telegram."));
    return { server, page };
  }

  it("goes on to the code when a bot that couldn't be read is tried again", async () => {
    const { server } = await pickUnreadable();
    expect(
      within(connectorNamed("Telegram")).getByRole("button", {
        name: "Cancel",
      }),
    ).toBeTruthy();
    expect(server.sent("telegram.claim")).toEqual([]);

    server.unreadableChats.clear();
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Try again" }),
    );

    expect(await codeDrawn()).toBeTruthy();
    expect(server.sent("telegram.claim")).toHaveLength(1);
  });

  it("gives up on a bot that couldn't be read on Cancel", async () => {
    const { server } = await pickUnreadable();

    await pressCancel();

    expect(isTile(connectorNamed("Telegram"))).toBe(true);
    expect(server.sent("telegram.claim")).toEqual([]);
  });

  it("asks to finish a bot that was made already, claims nothing, and keeps the row if Dismiss fails", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, UNFINISHED);
    const page = await openPage(server, "editor");

    await pickFrom(telegramTile(), /Build bot/u);

    expect(await screen.findByRole("button", { name: "Finish" })).toBeTruthy();
    await settled(page.harness);
    expect(server.sent("telegram.claim")).toEqual([]);
    expect(screen.queryByText(SCAN)).toBeNull();

    server.dismissFails = true;
    await setupConnectorUser().click(
      within(connectorNamed("Telegram")).getByRole("button", {
        name: "Dismiss",
      }),
    );
    await settled(page.harness);
    expect(await screen.findByRole("button", { name: "Finish" })).toBeTruthy();
  });

  it("is left out on a server that has no Telegram for bots", async () => {
    const server = telegramServer();
    server.listFailure = "not_found";
    await openPage(server, "editor");

    expect(server.sent("bots.telegram")).toHaveLength(1);
    expect(connectorsNamed("Telegram")).toEqual([]);
    const { rows, tiles } = listedConnectors();
    expect(rows).toEqual([]);
    expect(tiles).toContain("Slack");
  });

  it("stays a tile where its bots can't be counted, and asks again on Retry", async () => {
    const server = telegramServer();
    server.listFailure = "unavailable";
    await openPage(server, "editor");

    await setupConnectorUser().click(telegramTile());

    expect(await screen.findByText("Couldn't load bots.")).toBeTruthy();
    const asked = server.sent("bots.telegram").length;
    server.listFailure = null;
    await setupConnectorUser().click(
      screen.getByRole("button", { name: "Retry" }),
    );

    expect(
      await screen.findByRole("button", { name: /Release bot/u }),
    ).toBeTruthy();
    expect(server.sent("bots.telegram")).toHaveLength(asked + 1);
  });

  it("lets a person who may not change connectors add their bot", async () => {
    const server = telegramServer();
    await openPage(server, "viewer");

    await pickFrom(telegramTile(), /Build bot/u);

    expect(await codeDrawn()).toBeTruthy();
    expect(server.sent("telegram.claim")).toHaveLength(1);
  });
});

import "../../../../../__tests__/test-browser-apis";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import type { TelegramState } from "@traycer/protocol/environment/connector-telegram";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  TELEGRAM_SETUP_ID,
  telegramCodeUrl,
  telegramConnected,
  telegramRead,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { negotiateMethods } from "./mcp-skills-test-support";
import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  MCP_SERVERS_PATH,
} from "./environment-connectors-support";
import {
  defaultSlackDisconnectedService,
  searchDrawn,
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
const SCAN = "Scan to create your Telegram bot";

interface TelegramServerState {
  readonly states: Map<string, TelegramState>;
  /** Bots whose own read says this person may not change them. */
  readonly lockedChats: Set<string>;
  /** Bots whose own read fails for now. */
  readonly unreadableChats: Set<string>;
  /** Waiting setups the list goes on naming whatever became of them. */
  staleWaiting: readonly ConnectorEditableBot[];
  /** Answers every `bots.telegram` with this instead. */
  listFailure: "not_found" | "unavailable" | null;
  /** Holds each `bots.telegram` answer until it settles. */
  listGate: Promise<void> | null;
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
    states: new Map(),
    lockedChats: new Set(),
    unreadableChats: new Set(),
    staleWaiting: [],
    listFailure: null,
    listGate: null,
    requests: [],
  };
  const stateOf = (chatId: string): TelegramState =>
    server.states.get(chatId) ?? { kind: "none" };
  const list = (): BotConnectorSettingsResult => {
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
            setupId: TELEGRAM_SETUP_ID,
          })),
          taken: connected.map(keyOf),
        },
      },
    };
  };
  const answer = (
    request: BotConnectorSettingsRequest,
  ): BotConnectorSettingsResult => {
    switch (request.op) {
      case "bots.list":
        return { kind: "ok", answer: { op: request.op, bots: BOTS } };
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
      case "telegram.dismiss":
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
      if (request.op !== "bots.telegram") return answer(request);
      await server.listGate;
      return list();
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

/** The Connectors page over Slack, not yet connected, and `server`'s bots. */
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
    text: JSON.stringify({ connectors: [defaultSlackDisconnectedService()] }),
  }));
  const defaults = harness.queryClient.getDefaultOptions();
  harness.queryClient.setDefaultOptions({
    ...defaults,
    // A read that is tried again is tried at once.
    queries: { ...defaults.queries, retryDelay: 0 },
  });
  render(
    <BotConnectorSettingsClientContext value={server.client}>
      <EnvironmentMcpServersPage />
    </BotConnectorSettingsClientContext>,
    { wrapper: harness.Wrapper },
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

function telegramLine(): string {
  return standingOf(connectorNamed("Telegram"));
}

async function pickFrom(button: HTMLElement, bot: RegExp): Promise<void> {
  await userEvent.click(button);
  const menu = screen.getByRole("menu", { name: "Telegram" });
  await userEvent.click(
    await within(menu).findByRole("menuitem", { name: bot }),
  );
}

async function pressCancel(): Promise<void> {
  await userEvent.click(
    within(connectorNamed("Telegram")).getByRole("button", { name: "Cancel" }),
  );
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
  it("is a tile that asks which bot, and only then reads the bots", async () => {
    const server = telegramServer();
    await openPage(server, "editor");
    expect(isTile(connectorNamed("Telegram"))).toBe(true);
    expect(server.sent("bots.list")).toEqual([]);

    await userEvent.click(telegramTile());

    const menu = screen.getByRole("menu", { name: "Telegram" });
    expect(
      await within(menu).findByRole("menuitem", { name: /Release bot/u }),
    ).toBeTruthy();
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(3);
    expect(server.sent("bots.list")).toHaveLength(1);
    expect(server.sent("telegram.claim")).toEqual([]);
  });

  it("takes a picked bot from its code to the count without becoming a tile", async () => {
    const server = telegramServer();
    const page = await openPage(server, "editor");
    const search = screen.getByRole<HTMLInputElement>("searchbox");
    await userEvent.type(search, "telegram");

    await pickFrom(telegramTile(), /Build bot/u);

    expect(search.value).toBe("");
    expect(telegramLine()).toBe("Waiting for Telegram · Build bot");
    expect(await screen.findByText(SCAN)).toBeTruthy();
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
    await waitFor(() => expect(telegramLine()).toBe("Connected · 1 bot"));
    expect(
      within(connectorNamed("Telegram")).getByRole("button", {
        name: "Add a bot",
      }),
    ).toBeTruthy();
    expect(tileDrawn()).toBe(false);
    expect(server.sent("telegram.claim")).toHaveLength(1);
  });

  it("counts its bots, and offers to add only the others", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, telegramConnected({}));
    server.states.set(RELEASE.botChatId, telegramConnected({}));
    await openPage(server, "editor");

    expect(telegramLine()).toBe("Connected · 2 bots");
    await userEvent.click(screen.getByRole("button", { name: "Add a bot" }));

    const menu = screen.getByRole("menu", { name: "Telegram" });
    await within(menu).findByRole("menuitem", { name: /Docs bot/u });
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(1);
  });

  it.each([
    { others: "no other bot is there", connected: [], line: null },
    {
      others: "another bot is there",
      connected: [RELEASE],
      line: "Connected · 1 bot",
    },
  ])(
    "ends a cancelled setup for good where $others",
    async ({ connected, line }) => {
      const server = telegramServer();
      for (const bot of connected)
        server.states.set(bot.botChatId, telegramConnected({}));
      const page = await openPage(server, "editor");
      await pickFrom(
        line === null
          ? telegramTile()
          : screen.getByRole("button", { name: "Add a bot" }),
        /Build bot/u,
      );
      await screen.findByText(SCAN);
      await page.reread("telegram-bots");
      const expectEnded = (): void => {
        if (line === null)
          expect(isTile(connectorNamed("Telegram"))).toBe(true);
        else expect(telegramLine()).toBe(line);
      };

      await pressCancel();

      await waitFor(expectEnded);
      expect(server.sent("telegram.cancel")).toHaveLength(1);
      server.staleWaiting = [BUILD];
      await page.reread("telegram-bots");
      await settled(page.harness);
      expectEnded();
      expect(server.sent("telegram.claim")).toHaveLength(1);
    },
  );

  it("shows a bot already waiting, and drops one this person may not see", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, WAITING);
    const page = await openPage(server, "editor");

    expect(telegramLine()).toBe("Waiting for Telegram · Build bot");
    expect(
      await screen.findByRole("button", { name: "Having trouble?" }),
    ).toBeTruthy();
    await settled(page.harness);
    expect(screen.queryByText(SCAN)).toBeNull();
    expect(server.sent("telegram.claim")).toEqual([]);

    server.lockedChats.add(BUILD.botChatId);
    server.states.delete(BUILD.botChatId);
    server.staleWaiting = [BUILD];
    await page.reread("telegram");

    await waitFor(() => expect(isTile(connectorNamed("Telegram"))).toBe(true));
    await page.reread("telegram-bots");
    await settled(page.harness);
    expect(isTile(connectorNamed("Telegram"))).toBe(true);
    expect(server.sent("telegram.claim")).toEqual([]);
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
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText(SCAN)).toBeTruthy();
    expect(server.sent("telegram.claim")).toHaveLength(1);
  });

  it("gives up on a bot that couldn't be read on Cancel", async () => {
    const { server } = await pickUnreadable();

    await pressCancel();

    expect(isTile(connectorNamed("Telegram"))).toBe(true);
    expect(server.sent("telegram.claim")).toEqual([]);
  });

  it("asks to finish a bot that was made already, and claims nothing", async () => {
    const server = telegramServer();
    server.states.set(BUILD.botChatId, {
      kind: "unfinished",
      setupId: TELEGRAM_SETUP_ID,
      username: "triage_bot",
    });
    const page = await openPage(server, "editor");

    await pickFrom(telegramTile(), /Build bot/u);

    expect(await screen.findByRole("button", { name: "Finish" })).toBeTruthy();
    await settled(page.harness);
    expect(server.sent("telegram.claim")).toEqual([]);
    expect(screen.queryByText(SCAN)).toBeNull();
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

    await userEvent.click(telegramTile());

    expect(await screen.findByText("Couldn't load bots.")).toBeTruthy();
    const asked = server.sent("bots.telegram").length;
    server.listFailure = null;
    await userEvent.click(screen.getByRole("menuitem", { name: "Retry" }));

    expect(
      await screen.findByRole("menuitem", { name: /Release bot/u }),
    ).toBeTruthy();
    expect(server.sent("bots.telegram")).toHaveLength(asked + 1);
  });

  it("lets a person who may not change connectors add their bot", async () => {
    const server = telegramServer();
    await openPage(server, "viewer");

    await pickFrom(telegramTile(), /Build bot/u);

    expect(await screen.findByText(SCAN)).toBeTruthy();
    expect(server.sent("telegram.claim")).toHaveLength(1);
  });
});

import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import { withRouter } from "@/__tests__/connector-router";
import { setupConnectorUser } from "@/__tests__/connector-user";
import "../../../../../__tests__/test-browser-apis";
import { act, render, screen, within } from "@testing-library/react";

import { createElement, type ReactNode } from "react";

import { afterEach, vi } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBotActivity } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import type { TelegramState } from "@traycer/protocol/environment/connector-telegram";

import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";

import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  STAMP,
  TELEGRAM_SETUP_ID,
  telegramCodeUrl,
  telegramRead,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { closeBotSettings } from "@/components/task-bots/bot-settings-dialog-store";

import { negotiateMethods } from "./mcp-skills-test-support";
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
import { connectorNamed, standingOf } from "./connector-list-test-support";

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

export const BUILD = editableBot("a", "Build bot", "Checkout");
export const RELEASE = editableBot("b", "Release bot", "Releases");
export const DOCS = editableBot("c", "Docs bot", "Handbook");
export const BOTS = [BUILD, RELEASE, DOCS];

const WAITING: TelegramState = {
  kind: "waiting",
  setupId: TELEGRAM_SETUP_ID,
  endsAt: Date.parse("2099-01-01T00:00:00.000Z"),
  startedByMe: true,
  startedByName: "Sam",
};
export const OTHER: TelegramState = {
  ...WAITING,
  setupId: "0b6f7c1e-5b0e-4f0a-9d53-6a1f2c3d4e5f",
  startedByMe: false,
  startedByName: "Robin",
};
export const UNFINISHED: TelegramState = {
  kind: "unfinished",
  setupId: TELEGRAM_SETUP_ID,
  username: "triage_bot",
};
export const YOURS = /^Your connectors/u;
export const ADD = /^Add a connector/u;
export const SCAN = "Or scan with your phone";
const INITIAL_WIDTH = window.innerWidth;

afterEach(() => {
  closeBotSettings();
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: INITIAL_WIDTH,
  });
});

vi.mock("@/hooks/home/use-history-query", async () => {
  const { historyTask } =
    await import("@/components/epics/__tests__/history-item-fixture");
  const result = {
    data: { items: [historyTask("task-new", "Ship the release", {})] },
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
export function telegramServer(): TelegramServer {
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

export function keyOf({
  taskId,
  botOwnerKey,
  botChatId,
}: ConnectorEditableBot) {
  return { taskId, botOwnerKey, botChatId };
}

interface Page {
  readonly harness: TeamPageHarness;
  /** Asks the server again for one of Telegram's reads. */
  readonly reread: (read: "telegram" | "telegram-bots") => Promise<void>;
}

/** The Connectors page over `server`'s connectors and bots. */
export function mountPage(
  server: TelegramServer,
  role: "editor" | "viewer",
): Page {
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
    createElement(
      BotConnectorSettingsClientContext,
      { value: server.client },
      createElement(EnvironmentMcpServersPage),
    ),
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
export async function openPage(
  server: TelegramServer,
  role: "editor" | "viewer",
) {
  const page = mountPage(server, role);
  await searchDrawn(page.harness);
  await settled(page.harness);
  return page;
}

export function telegramTile(): HTMLElement {
  return screen.getByRole("button", { name: "Connect Telegram" });
}

/** The switch for the part of the list that is open, or not. */
export function partTab(name: RegExp, selected: boolean): HTMLElement {
  return screen.getByRole("tab", { name, selected });
}

export function telegramLine(): string {
  return standingOf(connectorNamed("Telegram"));
}

export async function pickFrom(
  button: HTMLElement,
  bot: RegExp,
): Promise<void> {
  await setupConnectorUser().click(button);
  const dialog = screen.getByRole("dialog", {
    name: "Which bot should be in Telegram?",
  });
  await setupConnectorUser().click(
    await within(dialog).findByRole("button", { name: bot }),
  );
}

/** What an open choice of a bot offers, in order. */
export function pickNames(dialog: HTMLElement): string[] {
  return Array.from(
    within(dialog)
      .getByRole("list")
      .querySelectorAll<HTMLButtonElement>(":scope > li > button"),
  ).map(({ textContent }) => textContent);
}

/** Waits for the code itself: its panel opens before the claim is sent. */
export function codeDrawn(): Promise<HTMLElement> {
  return screen.findByRole("img", { name: SCAN });
}

export async function pressCancel(): Promise<void> {
  await setupConnectorUser().click(
    within(connectorNamed("Telegram")).getByRole("button", { name: "Cancel" }),
  );
}

/** Opens the bots under Telegram's row, for its "Add a bot". */
export async function addButton(count: string): Promise<HTMLElement> {
  const row = connectorNamed("Telegram");
  await setupConnectorUser().click(
    within(row).getByRole("button", { name: count }),
  );
  return within(row).getByRole("button", { name: "Add a bot" });
}

/** Whether the Telegram tile was drawn at all from here on. */
export function watchForTile() {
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

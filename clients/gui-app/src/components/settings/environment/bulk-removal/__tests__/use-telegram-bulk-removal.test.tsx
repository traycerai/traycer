import "../../../../../../__tests__/test-browser-apis";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
  type RenderHookResult,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  TelegramBotsResponse,
  TelegramChannelResponse,
  TelegramState,
} from "@traycer/protocol/environment/connector-telegram";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  signIn,
  signOut,
  telegramConnected,
  telegramRead,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useTelegramBotsQuery } from "@/hooks/bot-connectors/use-telegram-bots-query";
import { botConnectorMutationKeys } from "@/lib/query-keys";
import { createAppQueryClient } from "@/lib/query-client";
import { openQuestion } from "./removal-question-support";
import type { ServiceBulkRemoval } from "../types";
import { useTelegramBulkRemoval } from "../use-telegram-bulk-removal";

const ENVIRONMENT = "environment-1";

function bot(letter: string): ConnectorUsageBot {
  return {
    taskId: `task-${letter}`,
    botOwnerKey: `owner-${letter}`,
    botChatId: `chat-${letter}`,
    title: `Bot ${letter}`,
  };
}

const A = bot("a");
const B = bot("b");
const C = bot("c");

function connectionOf(letter: string): string {
  return `55555555-5555-4555-8555-55555555555${letter}`;
}

function connected(
  letter: string,
  over: Parameters<typeof telegramConnected>[0],
): TelegramChannelResponse {
  return telegramRead(
    telegramConnected({
      username: `${letter}_helper_bot`,
      connectionId: connectionOf(letter),
      ...over,
    }),
  );
}

type Refusal = Exclude<BotConnectorSettingsResult["kind"], "ok">;

interface Server {
  /** Each bot's Telegram, by its chat. */
  readonly telegram: Map<string, TelegramChannelResponse>;
  readonly unreadable: Set<string>;
  readonly refusesRemove: Map<
    string,
    Extract<Refusal, "unavailable" | "stale">
  >;
  readonly requests: BotConnectorSettingsRequest[];
  readonly client: BotConnectorSettingsClient;
}

const NONE: TelegramState = { kind: "none" };

function createServer(): Server {
  const telegram = new Map([
    ["chat-a", connected("a", { groups: ["Launch team"] })],
    ["chat-b", connected("b", { groups: ["Support", "Sales", "Ops"] })],
    ["chat-c", connected("c", {})],
  ]);
  const unreadable = new Set<string>();
  const refusesRemove: Server["refusesRemove"] = new Map();
  const requests: BotConnectorSettingsRequest[] = [];
  const answer = (
    request: BotConnectorSettingsRequest,
  ): BotConnectorSettingsResult => {
    switch (request.op) {
      case "telegram.get": {
        const read = telegram.get(request.bot.botChatId);
        return read === undefined || unreadable.has(request.bot.botChatId)
          ? { kind: "forbidden" }
          : { kind: "ok", answer: { op: request.op, telegram: read } };
      }
      case "telegram.remove": {
        const { botChatId } = request.write;
        const refusal = refusesRemove.get(botChatId);
        if (refusal !== undefined) return { kind: refusal };
        telegram.set(botChatId, telegramRead(NONE));
        return { kind: "ok", answer: { op: request.op, state: NONE } };
      }
      case "bots.telegram": {
        const taken = [A, B, C]
          .filter(
            ({ botChatId }) =>
              telegram.get(botChatId)?.state.kind === "connected",
          )
          .map(({ taskId, botOwnerKey, botChatId }) => ({
            taskId,
            botOwnerKey,
            botChatId,
          }));
        return {
          kind: "ok",
          answer: {
            op: request.op,
            telegram: { connected: taken.length, waiting: [], taken },
          },
        };
      }
      default:
        return { kind: "not_found" };
    }
  };
  const session = { identity: "user-1", session: 1, credential: 1 };
  return {
    telegram,
    unreadable,
    refusesRemove,
    requests,
    client: {
      signIn: () => session,
      subscribe: () => () => undefined,
      send: (request) => {
        requests.push(request);
        return Promise.resolve(answer(request));
      },
    },
  };
}

let queryClient: QueryClient;
let server: Server;

beforeEach(() => {
  queryClient = createAppQueryClient();
  server = createServer();
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  signOut();
});

interface Drawn {
  /** Telegram's list on the page behind the question. */
  readonly list: TelegramBotsResponse | undefined;
  readonly removal: ServiceBulkRemoval;
}

const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
  <QueryClientProvider client={queryClient}>
    <BotConnectorSettingsClientContext value={server.client}>
      {props.children}
    </BotConnectorSettingsClientContext>
  </QueryClientProvider>
);

function mount(bots: readonly ConnectorUsageBot[], open: boolean): View {
  return renderHook(
    (props: { readonly open: boolean }) => ({
      list: useTelegramBotsQuery(ENVIRONMENT).data,
      removal: useTelegramBulkRemoval({
        usedBy: {
          environmentId: ENVIRONMENT,
          installKey: null,
          connectedBy: null,
          connected: false,
          bots,
          more: 0,
        },
        bots,
        open: props.open,
      }),
    }),
    { wrapper, initialProps: { open } },
  );
}

type View = RenderHookResult<Drawn, { readonly open: boolean }>;

async function mountRead(bots: readonly ConnectorUsageBot[]): Promise<View> {
  const view = mount(bots, true);
  await waitFor(() => expect(view.result.current.removal.body).not.toBeNull());
  return view;
}

/** The question's lines, as they are drawn. */
function linesOf({ result }: View): (string | null)[] {
  const { container, unmount } = render(<p>{result.current.removal.body}</p>);
  const lines = [...container.querySelectorAll("p > span > span")].map(
    ({ textContent }) => textContent,
  );
  unmount();
  return lines;
}

/** Each bot's outcome: null once it is removed, or what is shown for it. */
async function removeAll(
  { result }: View,
  bots: readonly ConnectorUsageBot[],
): Promise<(string | null)[]> {
  const { remove } = result.current.removal;
  return act(() =>
    Promise.all(
      bots.map((one) =>
        remove(one).then(
          () => null,
          (error: unknown) =>
            error instanceof Error ? error.message : "no error",
        ),
      ),
    ),
  );
}

function removed(): unknown[] {
  return server.requests.flatMap((request) =>
    request.op === "telegram.remove" ? [request.write] : [],
  );
}

function reads(): number {
  return server.requests.filter(({ op }) => op === "telegram.get").length;
}

describe("the question about several Telegram bots", () => {
  it("reads nothing before it is open", async () => {
    const view = mount([A, B], false);
    await waitFor(() => expect(view.result.current.list?.connected).toBe(3));
    expect(reads()).toBe(0);
    expect(view.result.current.removal).toMatchObject({
      body: null,
      failed: null,
    });
    view.rerender({ open: true });
    await waitFor(() =>
      expect(view.result.current.removal.body).not.toBeNull(),
    );
    expect(reads()).toBe(2);
  });

  it("names every @name that is lost and the groups each bot leaves", async () => {
    expect(linesOf(await mountRead([A, B, C]))).toEqual([
      "@a_helper_bot stops answering and leaves Launch team.",
      "@b_helper_bot stops answering and leaves Support, Sales and 1 more.",
      "@c_helper_bot stops answering.",
      "They stay in your Telegram until you delete them there. If you add a bot to Telegram again, it gets a new @name. To keep @a_helper_bot, @b_helper_bot and @c_helper_bot, switch them off instead.",
    ]);
  });

  it("says of one bot what its own question says", async () => {
    expect(linesOf(await mountRead([A]))).toEqual([
      "@a_helper_bot stops answering and leaves Launch team.",
      "It stays in your Telegram until you delete it there. If you add the bot to Telegram again, it gets a new @name. To keep @a_helper_bot, switch it off instead.",
    ]);
  });

  it("offers the switch only for bots that are on and show one", async () => {
    server.telegram.set("chat-a", connected("a", { enabled: false }));
    server.telegram.set("chat-b", {
      ...connected("b", {}),
      notices: [{ kind: "cannot_read_groups" }],
    });
    const lines = linesOf(await mountRead([A, B, C]));
    expect(lines.at(-1)).toMatch(
      / To keep @c_helper_bot, switch it off instead\.$/u,
    );
  });

  it("keeps Remove off while an @name can't be read, until Retry reads it", async () => {
    server.unreadable.add("chat-b");
    const view = mount([A, B], true);
    await waitFor(() =>
      expect(view.result.current.removal.failed?.message).toBe(
        "Couldn't load Telegram.",
      ),
    );
    expect(view.result.current.removal.body).toBeNull();
    server.unreadable.clear();
    const before = reads();
    act(() => view.result.current.removal.failed?.retry());
    await waitFor(() =>
      expect(view.result.current.removal.body).not.toBeNull(),
    );
    expect(view.result.current.removal.failed).toBeNull();
    expect(reads()).toBe(before + 1);
    expect(linesOf(view)[1]).toMatch(/^@b_helper_bot stops answering/u);
  });
});

describe("removing several Telegram bots", () => {
  it("registers the removal under the bot's write key and refuses a concurrent removal", async () => {
    const view = await mountRead([A]);
    const client = server.client;
    const mutationKey = botConnectorMutationKeys.writeTelegram(
      { client, signIn: client.signIn() },
      A,
    );
    const { remove } = view.result.current.removal;
    await act(async () => {
      const first = remove(A);
      const pending = queryClient.isMutating({ mutationKey });
      const results = await Promise.allSettled([first, remove(A)]);
      expect(pending).toBe(1);
      expect(results.map((result) => result.status)).toEqual([
        "fulfilled",
        "rejected",
      ]);
    });
    expect(removed()).toHaveLength(1);
    expect(queryClient.isMutating({ mutationKey })).toBe(0);
  });

  it("removes each connection on screen and reads the list again", async () => {
    const view = await mountRead([A, B]);
    expect(await removeAll(view, [A, B])).toEqual([null, null]);
    expect(removed()).toEqual([
      {
        taskId: "task-a",
        botOwnerKey: "owner-a",
        botChatId: "chat-a",
        connectionId: connectionOf("a"),
      },
      {
        taskId: "task-b",
        botOwnerKey: "owner-b",
        botChatId: "chat-b",
        connectionId: connectionOf("b"),
      },
    ]);
    await waitFor(() =>
      expect(
        view.result.current.list?.taken.map((one) => one.botChatId),
      ).toEqual(["chat-c"]),
    );
    // The question goes on saying what was confirmed.
    expect(linesOf(view)[0]).toMatch(/^@a_helper_bot stops answering/u);
  });

  it("lets the others go when one fails, which can be tried again", async () => {
    server.refusesRemove.set("chat-b", "unavailable");
    const view = await mountRead([A, B, C]);
    expect(await removeAll(view, [A, B, C])).toEqual([
      null,
      "Couldn’t remove Telegram. Try again.",
      null,
    ]);
    await waitFor(() =>
      expect(
        view.result.current.list?.taken.map((one) => one.botChatId),
      ).toEqual(["chat-b"]),
    );
    server.refusesRemove.clear();
    expect(await removeAll(view, [B])).toEqual([null]);
    expect(server.telegram.get("chat-b")?.state.kind).toBe("none");
  });

  it("keeps the original Telegram question through a refresh and skips only the replacement", async () => {
    const question = () =>
      openQuestion(
        "Telegram",
        {
          environmentId: ENVIRONMENT,
          installKey: null,
          connectedBy: null,
          connected: true,
          bots: [A, B],
          more: 0,
        },
        wrapper,
      );
    const view = question();
    await screen.findByText(/^@b_helper_bot stops answering/u);
    server.telegram.set(
      "chat-b",
      connected("b", { username: "new_bot", connectionId: connectionOf("c") }),
    );
    await act(() => queryClient.invalidateQueries());
    expect(reads()).toBe(4);
    view.refresh();
    expect(screen.getByText(/^@b_helper_bot stops answering/u)).toBeDefined();
    await view.confirm(
      new Map([[usageBotKey(B), "Another Telegram bot is connected now."]]),
    );
    expect(removed()).toEqual([
      expect.objectContaining({ connectionId: connectionOf("a") }),
    ]);
    view.close();
    question();
    expect(await screen.findByText(/^@new_bot stops answering/u)).toBeDefined();
  });

  it("sends nothing for a bot this person can't edit, and says so", async () => {
    server.telegram.set("chat-b", { ...connected("b", {}), canEdit: false });
    const view = await mountRead([A, B]);
    const lines = linesOf(view);
    expect(lines.at(-1)).toBe("1 bot you can't edit");
    expect(lines.join(" ")).not.toContain("@b_helper_bot");
    expect(await removeAll(view, [A, B])).toEqual([
      null,
      "Couldn’t remove Telegram. Try again.",
    ]);
    expect(removed()).toHaveLength(1);
  });

  it("has nothing to send for a bot that has left Telegram already", async () => {
    server.telegram.set("chat-a", telegramRead(NONE));
    const view = await mountRead([A, B]);
    expect(await removeAll(view, [A])).toEqual([null]);
    expect(removed()).toEqual([]);
  });
});

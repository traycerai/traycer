import "../../../../../../__tests__/test-browser-apis";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
  type RenderHookResult,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Row } from "@traycer/protocol/environment/connector-linear-app";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  linearApp,
  linearAppNone,
} from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { DISCONNECT_FAILED } from "@/hooks/environment/use-direct-connector-action";
import { botConnectorMutationKeys } from "@/lib/query-keys";
import { createAppQueryClient } from "@/lib/query-client";
import type { ServiceBulkRemoval } from "../types";
import { useLinearBulkRemoval } from "../use-linear-bulk-removal";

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

function refOf(letter: string, stamp: number) {
  return {
    installKey: `11111111-1111-4111-8111-11111111111${letter}`,
    ownershipGeneration: `22222222-2222-4222-8222-22222222222${letter}`,
    stamp: `33333333-3333-4333-8333-33333333333${stamp}`,
  };
}

function appOf(letter: string, stamp: number): Row {
  return {
    ...linearApp(`Linear ${letter}`).linearApp,
    ref: refOf(letter, stamp),
  };
}

function writeOf(letter: string, stamp: number) {
  const { taskId, botOwnerKey, botChatId } = bot(letter);
  return { taskId, botOwnerKey, botChatId, ...refOf(letter, stamp) };
}

const NONE = linearAppNone().linearApp;

let queryClient: QueryClient;
let rows: Map<string, Row>;
let readFailure: Map<string, "unavailable" | "forbidden">;
let requests: BotConnectorSettingsRequest[];
/** What a removal answers in place of taking the app out. */
let onRemove: Map<string, () => BotConnectorSettingsResult>;

function answer(
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult {
  if (request.op === "linear-app.get") {
    const { botChatId } = request.bot;
    const failure = readFailure.get(botChatId);
    return failure === undefined
      ? {
          kind: "ok",
          answer: {
            op: request.op,
            linearApp: rows.get(botChatId) ?? NONE,
          },
        }
      : { kind: failure };
  }
  if (request.op === "linear-app.change") {
    const { botChatId } = request.write;
    const override = onRemove.get(botChatId);
    if (override) return override();
    rows.set(botChatId, NONE);
    return { kind: "ok", answer: { op: request.op, linearApp: NONE } };
  }
  return { kind: "not_found" };
}

const SESSION = { identity: "user-1", session: 1, credential: 1 };
const CLIENT = {
  signIn: () => SESSION,
  subscribe: () => () => undefined,
  send: (request: BotConnectorSettingsRequest) => {
    requests.push(request);
    return Promise.resolve(answer(request));
  },
};

beforeEach(() => {
  queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({ queries: { retryDelay: 0 } });
  rows = new Map([
    ["chat-a", appOf("a", 1)],
    ["chat-b", appOf("b", 1)],
    ["chat-c", appOf("c", 1)],
  ]);
  readFailure = new Map();
  requests = [];
  onRemove = new Map();
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  signOut();
});

type View = RenderHookResult<ServiceBulkRemoval, { readonly open: boolean }>;

function mount(bots: readonly ConnectorUsageBot[], open: boolean): View {
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={CLIENT}>
        {props.children}
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
  return renderHook(
    (props: { readonly open: boolean }) =>
      useLinearBulkRemoval({
        usedBy: {
          environmentId: "environment-1",
          installKey: "team-connection",
          connectedBy: null,
          connected: true,
          bots,
          more: 0,
        },
        bots,
        open: props.open,
      }),
    { wrapper, initialProps: { open } },
  );
}

async function mountRead(bots: readonly ConnectorUsageBot[]): Promise<View> {
  const view = mount(bots, true);
  await waitFor(() => expect(view.result.current.body).not.toBeNull());
  return view;
}

/** The question's lines, as they are drawn. */
function linesOf({ result }: View): (string | null)[] {
  const { container, unmount } = render(<p>{result.current.body}</p>);
  const lines = [...container.querySelectorAll("p > span > span")].map(
    ({ textContent }) => textContent,
  );
  unmount();
  return lines;
}

/** Each bot's outcome: null once it is removed, or what is shown for it. */
function removeAll(
  { result }: View,
  bots: readonly ConnectorUsageBot[],
): Promise<(string | null)[]> {
  const { remove } = result.current;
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

function changes(): unknown[] {
  return requests.filter(({ op }) => op === "linear-app.change");
}

function disconnect(letter: string, stamp: number) {
  return {
    op: "linear-app.change",
    action: "disconnect",
    write: writeOf(letter, stamp),
  };
}

describe("the question about several bots in Linear", () => {
  it("reads nothing before it is open, then names each bot's app", async () => {
    const view = mount([A, B], false);
    expect(view.result.current).toMatchObject({ body: null, failed: null });
    expect(requests).toEqual([]);
    view.rerender({ open: true });
    await waitFor(() => expect(view.result.current.body).not.toBeNull());
    expect(linesOf(view)).toEqual(["Linear a", "Linear b"]);
  });

  it("keeps Remove off while an app can't be read, until Retry reads it", async () => {
    readFailure.set("chat-b", "unavailable");
    const view = mount([A, B], true);
    await waitFor(() =>
      expect(view.result.current.failed?.message).toBe("Couldn't load Linear."),
    );
    expect(view.result.current.body).toBeNull();
    readFailure.clear();
    act(() => view.result.current.failed?.retry());
    await waitFor(() => expect(view.result.current.body).not.toBeNull());
    expect(view.result.current.failed).toBeNull();
    expect(linesOf(view)).toEqual(["Linear a", "Linear b"]);
  });
});

describe("removing several bots from Linear", () => {
  it("registers the removal under the bot's write key and refuses a concurrent removal", async () => {
    const view = await mountRead([A]);
    const client = CLIENT;
    const mutationKey = botConnectorMutationKeys.writeLinearApp(
      { client, signIn: client.signIn() },
      A,
    );
    const { remove } = view.result.current;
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
    expect(changes()).toHaveLength(1);
    expect(queryClient.isMutating({ mutationKey })).toBe(0);
  });

  it("takes out each bot's own app and keeps the names on screen", async () => {
    const view = await mountRead([A, B, C]);
    expect(await removeAll(view, [A, B, C])).toEqual([null, null, null]);
    expect(changes()).toEqual([
      disconnect("a", 1),
      disconnect("b", 1),
      disconnect("c", 1),
    ]);
    expect(linesOf(view)).toEqual(["Linear a", "Linear b", "Linear c"]);
  });

  it("removes the others when one fails, and that one on a second try", async () => {
    onRemove.set("chat-b", () => ({ kind: "unavailable" }));
    const view = await mountRead([A, B, C]);
    expect(await removeAll(view, [A, B, C])).toEqual([
      null,
      DISCONNECT_FAILED,
      null,
    ]);
    expect([...rows.values()]).toEqual([NONE, appOf("b", 1), NONE]);
    onRemove.clear();
    expect(await removeAll(view, [B])).toEqual([null]);
    expect(rows.get("chat-b")).toEqual(NONE);
  });

  it("counts a removal whose answer was lost as done on the second try", async () => {
    onRemove.set("chat-a", () => {
      rows.set("chat-a", NONE);
      return { kind: "unavailable" };
    });
    const view = await mountRead([A]);
    expect(await removeAll(view, [A])).toEqual([DISCONNECT_FAILED]);
    expect(await removeAll(view, [A])).toEqual([null]);
    expect(changes()).toHaveLength(1);
  });

  it("sends the app's latest stamp, but keeps an app added since the question was read", async () => {
    const view = await mountRead([A, B, C]);
    rows.set("chat-a", appOf("a", 2));
    rows.set("chat-b", {
      ...appOf("b", 1),
      ref: { ...refOf("b", 1), installKey: refOf("d", 1).installKey },
    });
    rows.set("chat-c", {
      ...appOf("c", 1),
      ref: {
        ...refOf("c", 1),
        ownershipGeneration: refOf("d", 1).ownershipGeneration,
      },
    });
    expect(await removeAll(view, [A, B, C])).toEqual([
      null,
      DISCONNECT_FAILED,
      DISCONNECT_FAILED,
    ]);
    expect(changes()).toEqual([disconnect("a", 2)]);
  });

  it("fails a bot whose app was replaced while its removal was on the way", async () => {
    const replaced: Row = {
      ...appOf("a", 2),
      ref: refOf("d", 2),
    };
    onRemove.set("chat-a", () => {
      rows.set("chat-a", replaced);
      return {
        kind: "ok",
        answer: { op: "linear-app.change", linearApp: replaced },
      };
    });
    const view = await mountRead([A, B]);
    expect(await removeAll(view, [A, B])).toEqual([DISCONNECT_FAILED, null]);
    expect(rows.get("chat-a")).toEqual(replaced);
    expect(rows.get("chat-b")).toEqual(NONE);
    expect(queryClient.getQueriesData({ queryKey: [] })).toContainEqual([
      expect.anything(),
      replaced,
    ]);
    onRemove.clear();
    expect(await removeAll(view, [A])).toEqual([DISCONNECT_FAILED]);
    expect(changes()).toHaveLength(2);
  });

  it("leaves a bot this person can't edit", async () => {
    const locked = { ...A, canEdit: false };
    readFailure.set("chat-b", "forbidden");
    rows.set("chat-c", { ...appOf("c", 1), actions: [] });
    const view = await mountRead([locked, B, C]);
    expect(linesOf(view)).toEqual([]);
    const before = requests.length;
    expect(await removeAll(view, [locked, B, C])).toEqual([
      DISCONNECT_FAILED,
      DISCONNECT_FAILED,
      DISCONNECT_FAILED,
    ]);
    expect(requests).toHaveLength(before);
  });

  it("sends nothing for a bot with no app of its own", async () => {
    rows.set("chat-a", NONE);
    rows.set("chat-b", { ...NONE, state: "service" });
    const view = await mountRead([A, B, C]);
    expect(linesOf(view)).toEqual(["Linear c"]);
    expect(await removeAll(view, [A, B, C])).toEqual([
      DISCONNECT_FAILED,
      DISCONNECT_FAILED,
      null,
    ]);
    expect(changes()).toEqual([disconnect("c", 1)]);
  });
});

/**
 * What the task panel reads of a teammate's bots (`useTeammateTaskBots`): the
 * task's cloud chat list, once it has answered.
 *
 * The list itself is the app's shared query, answered here by a double; its
 * own suites cover the request, the cache and the retries.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ChatParentKind } from "@traycer/protocol/host/epic/chat-records";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { UseCloudChatListArgs } from "@/hooks/chats/use-cloud-chat-queries";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useOpenTaskBots } from "../use-task-bots";
import {
  useTeammateTaskBots,
  useTeammateThreadsOfOwnBots,
} from "../use-teammate-task-bots";

type CloudChatListResult = UseQueryResult<
  ResponseOfMethod<HostRpcRegistry, "epic.listCloudChats">,
  HostRpcError
>;

/** Only what the hook reads of the query. */
type CloudChatListDouble = Pick<CloudChatListResult, "data" | "isError">;

const cloudChatList = vi.hoisted(() =>
  vi.fn<(args: UseCloudChatListArgs) => CloudChatListDouble>(),
);

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatList: cloudChatList,
}));

function listAnswers(
  answer: Pick<CloudChatListResult, "data" | "isError">,
): void {
  cloudChatList.mockReturnValue(answer);
}

const EPIC_ID = "task-1";

/** The open task's session, holding `held` beside its own chat. */
function openTask(held: ReadonlyArray<ChatProjection>): void {
  warmEpic(EPIC_ID, [chatProjection("local-chat", {}), ...held]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState({ snapshotLoaded: true });
  });
}

function InOpenTask({ children }: { readonly children: ReactNode }) {
  return (
    <EpicSessionContext value={__getOpenEpicRegistryForTests().peek(EPIC_ID)}>
      {children}
    </EpicSessionContext>
  );
}

function renderBots(epicId: string) {
  return renderHook(() => useTeammateTaskBots(epicId), {
    wrapper: InOpenTask,
  });
}

function chat(
  chatId: string,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return {
    identity: { taskId: "task-1", chatId, ownerUserId: "teammate" },
    ownerHostId: "their-host",
    createdAt: 100,
    visibility: "task",
    title: `Title of ${chatId}`,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 200,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    ...extra,
  };
}

/** A copy of the teammate's chat in the open task's record list. */
function heldChat(chatId: string, parentKind: ChatParentKind): ChatProjection {
  return chatProjection(chatId, {
    userId: "teammate",
    parentId: "somewhere",
    parentKind,
  });
}

beforeEach(() => {
  openTask([]);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  vi.resetAllMocks();
});

describe("useTeammateTaskBots", () => {
  it("lists nothing while the list has not answered", () => {
    listAnswers({ data: undefined, isError: false });

    const { result } = renderBots("task-1");

    expect(result.current).toEqual([]);
  });

  it("lists nothing when the list failed, as it does for a task no computer serves (its pool has no cloud chat list)", () => {
    listAnswers({ data: undefined, isError: true });

    const { result } = renderBots("task-1");

    expect(result.current).toEqual([]);
  });

  it("lists a top-level row its computer has not labelled, as a bot marked unlabelled", () => {
    listAnswers({
      data: {
        chats: [chat("top", {}), chat("child", { parentChatId: "top" })],
      },
      isError: false,
    });

    const { result } = renderBots("task-1");

    expect(result.current.map((bot) => bot.chat.identity.chatId)).toEqual([
      "top",
    ]);
    expect(result.current[0]?.unlabelled).toBe(true);
  });

  it("lists no row under a parent its task's record list has not stated, until it states one", () => {
    coolAllEpics();
    openTask([heldChat("under", "unconfirmed")]);
    listAnswers({
      data: {
        chats: [
          chat("top", {}),
          chat("under", { parentChatId: "somewhere" }),
          chat("stated", { chatKind: "bot", createdAt: 300 }),
        ],
      },
      isError: false,
    });

    const { result } = renderBots("task-1");

    expect(result.current.map((bot) => bot.chat.identity.chatId)).toEqual([
      "top",
      "stated",
    ]);

    const opened = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (opened === null) throw new Error(`${EPIC_ID} is not warm`);
    act(() => {
      opened.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: { ...state.chats.byId, under: heldChat("under", "none") },
        },
      }));
    });

    expect(result.current.map((bot) => bot.chat.identity.chatId)).toEqual([
      "top",
      "under",
      "stated",
    ]);
  });

  it("lists a row whose parent its task's record list states none as a bot", () => {
    coolAllEpics();
    openTask([heldChat("under-purged", "none")]);
    listAnswers({
      data: {
        chats: [chat("under-purged", { parentChatId: "artifact-gone" })],
      },
      isError: false,
    });

    const { result } = renderBots("task-1");

    expect(result.current.map((bot) => bot.chat.identity.chatId)).toEqual([
      "under-purged",
    ]);
  });

  it("keeps an unlabelled row whose parent is one of the task's artifacts out of the list", () => {
    coolAllEpics();
    openTask([heldChat("under-artifact", "artifact")]);
    listAnswers({
      data: {
        chats: [
          chat("under-artifact", { parentChatId: "artifact-1" }),
          chat("top", {}),
        ],
      },
      isError: false,
    });

    const { result } = renderBots("task-1");

    expect(result.current.map((bot) => bot.chat.identity.chatId)).toEqual([
      "top",
    ]);
  });

  it("lists a teammate's bot, with its thread, from rows that state their kind", () => {
    listAnswers({
      data: {
        chats: [
          chat("bot-a", { chatKind: "bot" }),
          chat("thread-a", { chatKind: "thread", threadOf: "bot-a" }),
        ],
      },
      isError: false,
    });

    const { result } = renderBots("task-1");

    expect(result.current.map((bot) => bot.chat.identity.chatId)).toEqual([
      "bot-a",
    ]);
    expect(
      result.current[0]?.threads.map((thread) => thread.identity.chatId),
    ).toEqual(["thread-a"]);
  });

  it("asks for the open task's list, and only once it has a task", () => {
    listAnswers({ data: undefined, isError: false });

    renderBots("task-1");
    renderBots("");

    const calls = cloudChatList.mock.calls;
    expect(calls[0]?.[0]).toMatchObject({ taskId: "task-1", enabled: true });
    expect(calls[1]?.[0]).toMatchObject({ taskId: "", enabled: false });
  });

  it("gives the same list again for the same answer", () => {
    const data = {
      chats: [chat("bot-a", { chatKind: "bot" as const })],
    };
    listAnswers({ data, isError: false });

    const { result, rerender } = renderBots("task-1");
    const first = result.current;
    rerender();

    expect(result.current).toBe(first);
  });

  it("gives the same list again when a chat of the task is renamed, and another once a listed one is recorded", () => {
    const data = {
      chats: [
        chat("bot-a", { chatKind: "bot" as const }),
        chat("bot-b", { chatKind: "bot" as const }),
      ],
    };
    listAnswers({ data, isError: false });
    const record = (
      id: string,
      extra: Parameters<typeof chatProjection>[1],
    ): void => {
      act(() => {
        __getOpenEpicRegistryForTests()
          .peek(EPIC_ID)
          ?.store.setState(({ chats }) => ({
            chats: {
              allIds: [...new Set([...chats.allIds, id])],
              byId: { ...chats.byId, [id]: chatProjection(id, extra) },
            },
          }));
      });
    };
    const listed = () => result.current.map((bot) => bot.chat.identity.chatId);

    const { result } = renderBots(EPIC_ID);
    const first = result.current;
    expect(listed()).toEqual(["bot-a", "bot-b"]);

    record("local-chat", { title: "Renamed" });
    expect(result.current).toBe(first);

    // A chat of the same id on another computer is not the listed one.
    record("bot-a", { hostId: "another-host" });
    expect(listed()).toEqual(["bot-a", "bot-b"]);
    record("bot-a", { hostId: "their-host" });
    expect(listed()).toEqual(["bot-b"]);
    record("bot-a", { hostId: "another-host" });
    expect(listed()).toEqual(["bot-a", "bot-b"]);
    record("bot-a", { hostId: "another-host", userId: "teammate" });
    expect(listed()).toEqual(["bot-b"]);
  });
});

describe("a mixed team's task on a team's computer", () => {
  const OWNER = "env_team";
  const ROWS = [
    { id: "my-bot", mine: true, chatKind: "bot" },
    { id: "their-bot", mine: false, chatKind: "bot" },
    { id: "mine-on-mine", mine: true, chatKind: "thread", threadOf: "my-bot" },
    {
      id: "theirs-on-mine",
      mine: false,
      chatKind: "thread",
      threadOf: "my-bot",
    },
    {
      id: "mine-on-theirs",
      mine: true,
      chatKind: "thread",
      threadOf: "their-bot",
    },
    {
      id: "theirs-on-theirs",
      mine: false,
      chatKind: "thread",
      threadOf: "their-bot",
    },
  ] as const;

  const factsOf = (row: (typeof ROWS)[number]) => ({
    chatKind: row.chatKind,
    ...("threadOf" in row ? { threadOf: row.threadOf } : {}),
  });

  /** Every bot and thread the two lists show, as often as they show it. */
  function listed(): string[] {
    const client = new QueryClient();
    const { result } = renderHook(
      () => ({
        own: useOpenTaskBots(EPIC_ID),
        teammates: useTeammateTaskBots(EPIC_ID),
        underOwn: useTeammateThreadsOfOwnBots(EPIC_ID),
      }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>
            <InOpenTask>{children}</InOpenTask>
          </QueryClientProvider>
        ),
      },
    );
    const { own, teammates, underOwn } = result.current;
    return [
      ...own.flatMap((bot) => [
        bot.chat.id,
        ...bot.threads.map((thread) => thread.chat.id),
      ]),
      ...teammates.flatMap((bot) => [
        bot.chat.identity.chatId,
        ...bot.threads.map((thread) => thread.identity.chatId),
      ]),
      ...[...underOwn.values()].flatMap((threads) =>
        threads.map((thread) => thread.identity.chatId),
      ),
    ].sort();
  }

  it.each([
    ["that computer, which records every member's chats", false],
    ["the pool, which records the person's own", true],
  ] as const)("lists each chat once while served by %s", (_name, onlyMine) => {
    coolAllEpics();
    warmEpic(
      EPIC_ID,
      ROWS.filter((row) => row.mine || !onlyMine).map((row) =>
        chatProjection(row.id, { userId: OWNER, ...factsOf(row) }),
      ),
    );
    listAnswers({
      data: {
        chats: ROWS.map((row) =>
          chat(row.id, {
            identity: { taskId: EPIC_ID, chatId: row.id, ownerUserId: OWNER },
            isOwnedByViewer: row.mine,
            ...factsOf(row),
          }),
        ),
      },
      isError: false,
    });

    expect(listed()).toEqual(ROWS.map((row) => row.id).sort());
  });

  it.each([
    ["only the window's temporary entry stands for it", { userId: "me" }],
    ["the cloud has it and its record has not arrived", null],
    ["its record has arrived", { userId: OWNER }],
  ] as const)("lists the person's new copy once while %s", (_when, held) => {
    coolAllEpics();
    warmEpic(
      EPIC_ID,
      held === null
        ? []
        : [
            chatProjection("copy", {
              ...held,
              hostId: "team-host",
              chatKind: "bot",
            }),
          ],
    );
    listAnswers({
      data: {
        chats: [
          chat("copy", {
            identity: { taskId: EPIC_ID, chatId: "copy", ownerUserId: OWNER },
            ownerHostId: "team-host",
            isOwnedByViewer: true,
            chatKind: "bot",
          }),
        ],
      },
      isError: false,
    });

    expect(listed()).toEqual(["copy"]);
  });

  it("still lists a colleague's chat whose id one of the person's own has under another owner", () => {
    coolAllEpics();
    warmEpic(EPIC_ID, [
      chatProjection("same", { userId: "me", chatKind: "bot" }),
    ]);
    listAnswers({
      data: { chats: [chat("same", { chatKind: "bot" })] },
      isError: false,
    });

    expect(listed()).toEqual(["same", "same"]);
  });
});

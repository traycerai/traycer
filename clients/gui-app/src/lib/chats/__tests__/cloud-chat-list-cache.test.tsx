import { createElement, type ReactNode } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type {
  ChatKind,
  ChatRecordSummaryStreamV112,
} from "@traycer/protocol/host/epic/chat-records";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import {
  cloudChatListQueryKey,
  cloudChatViewerIdSnapshot,
  invalidateCloudChatList,
  invalidateCloudChatListOnRecordDelta,
  readCloudKnownChatIds,
  readCachedCloudChatsForTask,
} from "@/lib/chats/cloud-chat-list-cache";
import type { CachedCloudChatList } from "@/lib/chats/cloud-chat-list-cache";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * The anti-drift test for the imperative reader.
 *
 * `cloud-chat-list-cache.ts` rebuilds the slot `useCloudChatList` writes, and
 * two sides agreeing about a key format in prose is the exact bug shape that
 * fails SILENTLY - the lookup compiles, runs, and answers "nothing" forever.
 * So the hook is mounted for real here and the reader is pointed at whatever it
 * actually wrote, rather than at a key this test also hand-builds.
 */

const VIEWER = "viewer-a";
const TASK_ID = "task-1";
const OTHER_TASK_ID = "task-2";
const LOCAL_HOST = mockLocalHostEntry.hostId;
const OTHER_HOST = "host-elsewhere";

type ListedCloudChatSummary = CloudChatSummaryV17 &
  Pick<ChatRecordSummaryStreamV112, "chatKind" | "threadOf">;

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

function row(
  chatId: string,
  isOwnedByViewer: boolean,
  ownerHostId: string,
): CloudChatSummaryV17 {
  return {
    identity: {
      taskId: TASK_ID,
      chatId,
      ownerUserId: isOwnedByViewer ? VIEWER : "someone-else",
    },
    ownerHostId,
    createdAt: 0,
    visibility: "task",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 0,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer,
    publicId: null,
  };
}

interface Harness {
  readonly queryClient: QueryClient;
  readonly client: HostClient<HostRpcRegistry>;
  readonly listReads: () => number;
}

function createHarness(
  answer: () =>
    | readonly ListedCloudChatSummary[]
    | Promise<readonly ListedCloudChatSummary[]>,
): Harness {
  const queryClient = createAppQueryClient();
  let listReadCount = 0;
  queryClient.setDefaultOptions({
    // The hook under test sets its own `retry` predicate, and per-query
    // options beat these defaults - so `retry: false` never reaches it and
    // only disables retries for any OTHER query a test happens to mount.
    // What actually matters for the hook is `retryDelay: 0`: its predicate
    // still allows retries, and two backed-off ones would otherwise outlast
    // `waitFor`'s window and read as a hang rather than a settled failure.
    queries: {
      ...queryClient.getDefaultOptions().queries,
      retry: false,
      retryDelay: 0,
    },
    mutations: { retry: false },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "request-1",
      handlers: {
        "epic.listCloudChats": () => {
          listReadCount += 1;
          const chats = answer();
          return chats instanceof Promise
            ? chats.then((rows) => ({ chats: [...rows] }))
            : { chats: [...chats] };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  // `status` as well as the identity. `useCloudChatList` needs BOTH: the
  // viewer id says who is asking, `authorizesCloudCapability(status)` says
  // whether this session may spend the account's cloud capability at all.
  // The store defaults to `signed-out`, so staging only the identity leaves
  // the query DISABLED - and a disabled query never reaches `isSuccess` or
  // `isError`, so `mountList`'s waitFor below simply times out.
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: VIEWER },
  });
  return {
    queryClient,
    client: spine.createRequester(mockLocalHostEntry),
    listReads: () => listReadCount,
  };
}

function wrapperFor(queryClient: QueryClient) {
  return (props: { readonly children: ReactNode }): ReactNode =>
    createElement(QueryClientProvider, { client: queryClient }, props.children);
}

async function mountListForTask(
  harness: Harness,
  taskId: string,
): Promise<() => void> {
  const { result, unmount } = renderHook(
    () =>
      useCloudChatList({
        client: harness.client,
        taskId,
        enabled: true,
      }),
    { wrapper: wrapperFor(harness.queryClient) },
  );
  await waitFor(() => {
    expect(result.current.isSuccess || result.current.isError).toBe(true);
  });
  return unmount;
}

async function mountList(harness: Harness): Promise<void> {
  await mountListForTask(harness, TASK_ID);
}

function readIds(harness: Harness): ReadonlySet<string> | null {
  return readCloudKnownChatIds(harness.queryClient, {
    hostId: mockLocalHostEntry.hostId,
    viewerUserId: cloudChatViewerIdSnapshot(),
    taskId: TASK_ID,
  });
}

afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("readCloudKnownChatIds", () => {
  // A collaborator's row counts only when the reading host owns it: that host
  // minted the id, so it names the chat a tile bound there shows.
  it("reads the slot the real hook wrote: the viewer's rows and this host's", async () => {
    const harness = createHarness(() => [
      row("mine", true, LOCAL_HOST),
      row("theirs-here", false, LOCAL_HOST),
      row("theirs-elsewhere", false, OTHER_HOST),
    ]);

    await mountList(harness);

    expect(readIds(harness)).toEqual(new Set(["mine", "theirs-here"]));
  });

  it("finds that slot at the key the hook's own builder produced", async () => {
    const harness = createHarness(() => [row("mine", true, LOCAL_HOST)]);

    await mountList(harness);

    expect(
      harness.queryClient.getQueryData<CachedCloudChatList>(
        cloudChatListQueryKey({
          hostId: mockLocalHostEntry.hostId,
          viewerUserId: VIEWER,
          taskId: TASK_ID,
        }),
      )?.chats,
    ).toEqual([row("mine", true, LOCAL_HOST)]);
  });

  it("refuses to answer before anything has asked", () => {
    const harness = createHarness(() => []);

    // Nothing mounted: the slot is empty, which is not the same fact as an
    // empty list and must not be reported as one.
    expect(readIds(harness)).toBeNull();
  });

  it("refuses to answer for a list that failed transiently", async () => {
    const harness = createHarness(() =>
      Promise.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          requestId: "request-1",
          method: "epic.listCloudChats",
          message: "WebSocket dial timed out",
          fatalDetails: null,
        }),
      ),
    );

    await mountList(harness);

    expect(readIds(harness)).toBeNull();
  });

  it("answers empty for a host that cannot serve the list at all", async () => {
    const harness = createHarness(() =>
      Promise.reject(
        new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          requestId: "request-1",
          method: "epic.listCloudChats",
          message: "older host",
          fatalDetails: null,
        }),
      ),
    );

    await mountList(harness);

    // An older host will keep answering this forever: policing on local
    // records alone is its correct behavior, so this DOES authorize.
    expect(readIds(harness)).toEqual(new Set());
  });

  it("refuses to answer for a request that could never be made", () => {
    const harness = createHarness(() => []);

    // "Nothing could ask" is not "the cloud lists nothing": an unresolved host
    // binding or a sign-in still settling is a boot-order state, and reporting
    // it as an empty SET let a transient race authorize the caller's permanent
    // payload discard. These arms must be `null` - no answer to act on.
    expect(
      readCloudKnownChatIds(harness.queryClient, {
        hostId: null,
        viewerUserId: VIEWER,
        taskId: TASK_ID,
      }),
    ).toBeNull();
    expect(
      readCloudKnownChatIds(harness.queryClient, {
        hostId: mockLocalHostEntry.hostId,
        viewerUserId: "",
        taskId: TASK_ID,
      }),
    ).toBeNull();
    expect(
      readCloudKnownChatIds(harness.queryClient, {
        hostId: mockLocalHostEntry.hostId,
        viewerUserId: VIEWER,
        taskId: "",
      }),
    ).toBeNull();
  });
});

describe("invalidateCloudChatListOnRecordDelta", () => {
  function record(
    chatId: string,
    ownerUserId: string,
    visibility: "private" | "task",
  ): ChatRecordSummaryStreamV112 {
    return {
      chatId,
      ownerUserId,
      originHostId: LOCAL_HOST,
      title: chatId,
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 1,
      updatedAt: 2,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 1,
      visibility,
      origin: "foreign",
      pendingMove: false,
      publicId: null,
      ownerEpoch: 0,
    };
  }

  function upsert(
    chatId: string,
    ownerUserId: string,
    visibility: "private" | "task",
  ): ChatRecordDelta {
    return {
      kind: "upsert",
      epicId: TASK_ID,
      record: record(chatId, ownerUserId, visibility),
    };
  }

  function remove(chatId: string, ownerUserId: string): ChatRecordDelta {
    return {
      kind: "remove",
      epicId: TASK_ID,
      chatId,
      ownerUserId,
      originHostId: LOCAL_HOST,
      ownerEpoch: 0,
      reason: "deleted",
    };
  }

  // The list is mounted by the real hook; a delta that needs the list read
  // again leaves its query fetching, and any other leaves it settled.
  async function listWithTheirChat(
    chatKind: ChatKind | undefined,
  ): Promise<Harness> {
    const listed = row("theirs", false, LOCAL_HOST);
    const harness = createHarness(() =>
      chatKind === undefined ? [listed] : [{ ...listed, chatKind }],
    );
    await mountList(harness);
    expect(harness.queryClient.isFetching()).toBe(0);
    expect(harness.listReads()).toBe(1);
    return harness;
  }

  async function waitForRead(
    harness: Harness,
    readCount: number,
  ): Promise<void> {
    await waitFor(() => {
      expect(harness.listReads()).toBe(readCount);
      expect(harness.queryClient.isFetching()).toBe(0);
    });
  }

  function apply(harness: Harness, delta: ChatRecordDelta): boolean {
    return applyForTask(harness, delta, TASK_ID);
  }

  function applyForTask(
    harness: Harness,
    delta: ChatRecordDelta,
    taskId: string,
  ): boolean {
    invalidateCloudChatListOnRecordDelta(
      harness.queryClient,
      {
        hostId: mockLocalHostEntry.hostId,
        viewerUserId: VIEWER,
        taskId,
      },
      delta,
    );
    return harness.queryClient.isFetching() > 0;
  }

  function roleUpsert(revision: number, chatKind: ChatKind): ChatRecordDelta {
    return roleUpsertForTask("theirs", revision, chatKind, TASK_ID);
  }

  function roleUpsertForTask(
    chatId: string,
    revision: number,
    chatKind: ChatKind,
    taskId: string,
  ): ChatRecordDelta {
    const delta = upsert(chatId, "someone-else", "task");
    if (delta.kind !== "upsert") throw new Error("expected an upsert");
    return {
      ...delta,
      epicId: taskId,
      record: { ...delta.record, revision, chatKind },
    };
  }

  async function listWithPlace(
    chatKind: ChatKind,
    parentChatId: string | null,
    threadOf: string | undefined,
  ): Promise<Harness> {
    const listed: ListedCloudChatSummary = {
      ...row("theirs", false, LOCAL_HOST),
      chatKind,
      parentChatId,
      ...(threadOf === undefined ? {} : { threadOf }),
    };
    const harness = createHarness(() => [listed]);
    await mountList(harness);
    expect(harness.queryClient.isFetching()).toBe(0);
    expect(harness.listReads()).toBe(1);
    return harness;
  }

  function placeUpsert(
    chatKind: ChatKind,
    parentChatId: string | null,
    threadOf: string | undefined,
    revision: number,
  ): ChatRecordDelta {
    const delta = upsert("theirs", "someone-else", "task");
    if (delta.kind !== "upsert") throw new Error("expected an upsert");
    return {
      ...delta,
      record: {
        ...delta.record,
        revision,
        chatKind,
        parentChatId,
        ...(threadOf === undefined ? {} : { threadOf }),
      },
    };
  }

  function chatKindInList(
    harness: Harness,
    taskId: string,
  ): ChatKind | undefined {
    const list = harness.queryClient.getQueryData<{
      chats: ListedCloudChatSummary[];
    }>(
      cloudChatListQueryKey({
        hostId: mockLocalHostEntry.hostId,
        viewerUserId: VIEWER,
        taskId,
      }),
    );
    return list?.chats.find((chat) => chat.identity.chatId === "theirs")
      ?.chatKind;
  }

  function parentInList(harness: Harness): string | null | undefined {
    const list = harness.queryClient.getQueryData<{
      chats: ListedCloudChatSummary[];
    }>(
      cloudChatListQueryKey({
        hostId: mockLocalHostEntry.hostId,
        viewerUserId: VIEWER,
        taskId: TASK_ID,
      }),
    );
    return list?.chats.find((chat) => chat.identity.chatId === "theirs")
      ?.parentChatId;
  }

  async function reopenAfterKindRead(
    clearCache: (harness: Harness) => void,
  ): Promise<void> {
    let answer: readonly ListedCloudChatSummary[] = [
      { ...row("theirs", false, LOCAL_HOST), chatKind: "bot" },
    ];
    const harness = createHarness(() => answer);
    const unmount = await mountListForTask(harness, TASK_ID);

    answer = [{ ...row("theirs", false, LOCAL_HOST), chatKind: "agent" }];
    expect(apply(harness, roleUpsert(2, "agent"))).toBe(true);
    await waitForRead(harness, 2);
    expect(chatKindInList(harness, TASK_ID)).toBe("agent");

    unmount();
    clearCache(harness);
    answer = [{ ...row("theirs", false, LOCAL_HOST), chatKind: "bot" }];
    await mountList(harness);
    expect(chatKindInList(harness, TASK_ID)).toBe("bot");
    expect(apply(harness, roleUpsert(3, "agent"))).toBe(true);
    await waitForRead(harness, 4);
  }

  it.each([
    {
      why: "a collaborator's listed chat is removed",
      delta: remove("theirs", "someone-else"),
    },
    {
      why: "a collaborator's listed chat goes private",
      delta: upsert("theirs", "someone-else", "private"),
    },
    {
      why: "a collaborator shares a chat the list does not hold",
      delta: upsert("newly-shared", "someone-else", "task"),
    },
  ])("reads the list again when $why", async ({ delta }) => {
    const harness = await listWithTheirChat("bot");

    expect(apply(harness, delta)).toBe(true);
  });

  it.each([
    {
      why: "the viewer's own chat changes",
      delta: upsert("theirs", VIEWER, "private"),
    },
    {
      why: "the delta matches the list",
      delta: upsert("theirs", "someone-else", "task"),
    },
    {
      why: "a collaborator's unlisted chat is private",
      delta: upsert("hidden", "someone-else", "private"),
    },
    {
      why: "a collaborator's unlisted chat is removed",
      delta: remove("never-listed", "someone-else"),
    },
  ])("leaves the list alone when $why", async ({ delta }) => {
    const harness = await listWithTheirChat("bot");

    expect(apply(harness, delta)).toBe(false);
  });

  it("updates a dialog-only inventory on a collaborator's share without exposing it to navigation", async () => {
    let chats = [row("mine", true, LOCAL_HOST)];
    const harness = createHarness(() => chats);
    const { result } = renderHook(
      () =>
        useCloudChatList({
          client: harness.client,
          taskId: TASK_ID,
          dialogId: "review",
          enabled: true,
        }),
      { wrapper: wrapperFor(harness.queryClient) },
    );
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(
      readCachedCloudChatsForTask(harness.queryClient, TASK_ID, LOCAL_HOST),
    ).toBeUndefined();

    chats = [...chats, row("shared", false, LOCAL_HOST)];
    expect(apply(harness, upsert("shared", "someone-else", "task"))).toBe(true);
    await waitFor(() => expect(result.current.data?.chats).toEqual(chats));
  });

  function mountReview(harness: Harness) {
    return renderHook(
      () =>
        useCloudChatList({
          client: harness.client,
          taskId: TASK_ID,
          dialogId: "review",
          enabled: true,
        }).data?.chats,
      { wrapper: wrapperFor(harness.queryClient) },
    );
  }

  it("shows Move's first answer, then reads the chat shared while it was pending", async () => {
    const mine = row("mine", true, LOCAL_HOST);
    const shared = row("shared", false, OTHER_HOST);
    const initial = Promise.withResolvers<readonly ListedCloudChatSummary[]>();
    const followUp = Promise.withResolvers<readonly ListedCloudChatSummary[]>();
    let answer = 0;
    const harness = createHarness(() => {
      switch (++answer) {
        case 1:
          return [mine];
        case 2:
          return initial.promise;
        default:
          return followUp.promise;
      }
    });
    await mountList(harness);
    const dialog = mountReview(harness);
    await waitFor(() => expect(harness.listReads()).toBe(2));

    expect(apply(harness, upsert("shared", "someone-else", "task"))).toBe(true);
    expect(harness.listReads()).toBe(2);
    await act(async () => {
      initial.resolve([mine]);
      await initial.promise;
    });
    await waitFor(() => {
      expect(dialog.result.current).toEqual([mine]);
      expect(harness.listReads()).toBe(3);
    });
    await act(async () => {
      followUp.resolve([mine, shared]);
      await followUp.promise;
    });
    await waitFor(() => expect(dialog.result.current).toEqual([mine, shared]));
  });

  it.each([
    { withdrawal: "a removal", delta: remove("shared", "someone-else") },
    {
      withdrawal: "an upsert to private",
      delta: upsert("shared", "someone-else", "private"),
    },
  ])(
    "rechecks Move after $withdrawal overtakes the shared answer",
    async ({ delta }) => {
      const mine = row("mine", true, LOCAL_HOST);
      const shared = row("shared", false, LOCAL_HOST);
      const initial =
        Promise.withResolvers<readonly ListedCloudChatSummary[]>();
      const sharedAnswer =
        Promise.withResolvers<readonly ListedCloudChatSummary[]>();
      let read = 0;
      const harness = createHarness(() => {
        switch (++read) {
          case 1:
            return initial.promise;
          case 2:
            return sharedAnswer.promise;
          default:
            return [mine];
        }
      });
      const dialog = mountReview(harness);
      await waitFor(() => expect(harness.listReads()).toBe(1));

      apply(harness, upsert("shared", "someone-else", "task"));
      await act(async () => {
        initial.resolve([mine]);
        await initial.promise;
      });
      await waitFor(() => {
        expect(dialog.result.current).toEqual([mine]);
        expect(harness.listReads()).toBe(2);
      });

      apply(harness, delta);
      expect(harness.listReads()).toBe(2);
      await act(async () => {
        sharedAnswer.resolve([mine, shared]);
        await sharedAnswer.promise;
      });
      await waitFor(() => {
        expect(harness.listReads()).toBe(3);
        expect(dialog.result.current).toEqual([mine]);
      });
    },
  );

  it("reads a chat shared again after a stream gap overtakes Move's pending answer", async () => {
    const firstChat = row("first", false, LOCAL_HOST);
    const secondChat = row("second", false, LOCAL_HOST);
    const held = Promise.withResolvers<readonly ListedCloudChatSummary[]>();
    let read = 0;
    const harness = createHarness(() => {
      switch (++read) {
        case 2:
          return [secondChat];
        case 3:
          return held.promise;
        default:
          return [firstChat];
      }
    });
    const dialog = mountReview(harness);
    await waitFor(() => expect(dialog.result.current).toEqual([firstChat]));
    const shareFirst = upsert("first", "someone-else", "task");
    expect(apply(harness, shareFirst)).toBe(false);

    // The first chat went private during a gap in the stream. The next list
    // answer sees that withdrawal, even though its notice never arrived.
    apply(harness, upsert("second", "someone-else", "task"));
    await waitFor(() => expect(dialog.result.current).toEqual([secondChat]));
    apply(harness, remove("second", "someone-else"));
    await waitFor(() => expect(harness.listReads()).toBe(3));

    apply(harness, shareFirst);
    expect(harness.listReads()).toBe(3);
    await act(async () => {
      held.resolve([]);
      await held.promise;
    });
    await waitFor(() => {
      expect(harness.listReads()).toBe(4);
      expect(dialog.result.current).toEqual([firstChat]);
    });
  });

  it("settles the Move inventory through steady notices and queues one follow-up per pending read", async () => {
    const theirs = row("theirs", false, LOCAL_HOST);
    const initial = Promise.withResolvers<readonly ListedCloudChatSummary[]>();
    const followUp = Promise.withResolvers<readonly ListedCloudChatSummary[]>();
    let answer = 0;
    const harness = createHarness(() => {
      switch (++answer) {
        case 1:
          return [theirs];
        case 2:
          return initial.promise;
        case 3:
          return followUp.promise;
        default:
          return [theirs];
      }
    });
    await mountList(harness);
    const dialog = mountReview(harness);
    await waitFor(() => expect(harness.listReads()).toBe(2));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const delta = upsert("theirs", "someone-else", "task");
      if (delta.kind !== "upsert") throw new Error("expected an upsert");
      const update = (revision: number) =>
        apply(harness, { ...delta, record: { ...delta.record, revision } });
      await act(async () => {
        for (const revision of [2, 3]) {
          await vi.advanceTimersByTimeAsync(1_000);
          update(revision);
        }
        expect(harness.listReads()).toBe(2);
        initial.resolve([theirs]);
        await initial.promise;
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(dialog.result.current).toEqual([theirs]);
      expect(harness.listReads()).toBe(3);

      await act(async () => {
        for (const revision of [4, 5]) {
          await vi.advanceTimersByTimeAsync(1_000);
          update(revision);
        }
        expect(harness.listReads()).toBe(3);
        followUp.resolve([theirs]);
        await followUp.promise;
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(dialog.result.current).toEqual([theirs]);
      expect(harness.listReads()).toBe(4);
      await act(async () => vi.advanceTimersByTimeAsync(2_000));
      expect(harness.listReads()).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads the list again when a collaborator's listed chat changes kind", async () => {
    const harness = await listWithTheirChat("bot");
    const delta = upsert("theirs", "someone-else", "task");
    if (delta.kind !== "upsert") throw new Error("expected an upsert");

    expect(
      apply(harness, {
        ...delta,
        record: { ...delta.record, chatKind: "agent" },
      }),
    ).toBe(true);
  });

  it("reads again when a worker keeps its role but changes parent", async () => {
    const harness = await listWithPlace("agent", "old-parent", undefined);

    expect(
      apply(harness, placeUpsert("agent", "new-parent", undefined, 2)),
    ).toBe(true);
    await waitForRead(harness, 2);
  });

  it("reads again when a worker's parent becomes empty", async () => {
    const harness = await listWithPlace("agent", "old-parent", undefined);

    expect(apply(harness, placeUpsert("agent", null, undefined, 2))).toBe(true);
    await waitForRead(harness, 2);
  });

  it("reads again when a thread keeps its role and parent but changes bot", async () => {
    const harness = await listWithPlace("thread", "same-parent", "old-bot");

    expect(
      apply(harness, placeUpsert("thread", "same-parent", "new-bot", 2)),
    ).toBe(true);
    await waitForRead(harness, 2);
  });

  it("reads once for a parent difference while the answer stays stale", async () => {
    const harness = await listWithPlace("agent", "old-parent", undefined);

    expect(
      apply(harness, placeUpsert("agent", "new-parent", undefined, 2)),
    ).toBe(true);
    await waitForRead(harness, 2);
    expect(
      apply(harness, placeUpsert("agent", "new-parent", undefined, 3)),
    ).toBe(false);
    expect(harness.listReads()).toBe(2);
  });

  it.each([
    { label: "same kind", chatKind: "bot" as const },
    { label: "no kind", chatKind: undefined },
  ])(
    "does not refetch for a collaborator's $label row",
    async ({ chatKind }) => {
      const harness = await listWithTheirChat("bot");
      const delta = upsert("theirs", "someone-else", "task");
      if (delta.kind !== "upsert") throw new Error("expected an upsert");

      expect(
        apply(harness, {
          ...delta,
          record: { ...delta.record, chatKind },
        }),
      ).toBe(false);
    },
  );

  it("reads once for repeated worker-to-bot rows after a stale list answer", async () => {
    const harness = await listWithTheirChat("agent");

    expect(apply(harness, roleUpsert(2, "bot"))).toBe(true);
    await waitForRead(harness, 2);
    expect(apply(harness, roleUpsert(3, "bot"))).toBe(false);
    expect(apply(harness, roleUpsert(4, "bot"))).toBe(false);
    expect(harness.listReads()).toBe(2);
  });

  it("does not read again when the listed chat has no role", async () => {
    const harness = await listWithTheirChat(undefined);

    expect(apply(harness, roleUpsert(2, "bot"))).toBe(false);
    expect(apply(harness, roleUpsert(3, "bot"))).toBe(false);
    expect(apply(harness, roleUpsert(4, "bot"))).toBe(false);
    expect(harness.listReads()).toBe(1);
  });

  it("reads a repeated difference again after a row agrees with the list", async () => {
    const harness = await listWithTheirChat("agent");

    expect(apply(harness, roleUpsert(2, "bot"))).toBe(true);
    await waitForRead(harness, 2);
    expect(apply(harness, roleUpsert(3, "agent"))).toBe(false);
    expect(apply(harness, roleUpsert(4, "bot"))).toBe(true);
    await waitForRead(harness, 3);
    expect(harness.listReads()).toBe(3);
  });

  it.each([
    {
      why: "the task list is removed",
      clearCache: (harness: Harness) =>
        harness.queryClient.removeQueries({
          queryKey: cloudChatListQueryKey({
            hostId: mockLocalHostEntry.hostId,
            viewerUserId: VIEWER,
            taskId: TASK_ID,
          }),
        }),
    },
    {
      why: "the whole query cache is cleared",
      clearCache: (harness: Harness) => harness.queryClient.clear(),
    },
  ])("reads the list again after $why", async ({ clearCache }) => {
    await reopenAfterKindRead(clearCache);
  });

  it("keeps kind read history separate for two tasks", async () => {
    const answer: readonly ListedCloudChatSummary[] = [
      {
        ...row("theirs", false, LOCAL_HOST),
        identity: {
          ...row("theirs", false, LOCAL_HOST).identity,
          taskId: TASK_ID,
        },
        chatKind: "bot",
      },
      {
        ...row("theirs", false, LOCAL_HOST),
        identity: {
          ...row("theirs", false, LOCAL_HOST).identity,
          taskId: OTHER_TASK_ID,
        },
        chatKind: "bot",
      },
    ];
    const harness = createHarness(() => answer);
    await mountListForTask(harness, TASK_ID);
    await mountListForTask(harness, OTHER_TASK_ID);
    expect(harness.listReads()).toBe(2);

    expect(
      applyForTask(
        harness,
        roleUpsertForTask("theirs", 2, "agent", TASK_ID),
        TASK_ID,
      ),
    ).toBe(true);
    await waitForRead(harness, 3);

    expect(
      applyForTask(
        harness,
        roleUpsertForTask("theirs", 2, "agent", OTHER_TASK_ID),
        OTHER_TASK_ID,
      ),
    ).toBe(true);
    await waitForRead(harness, 4);
  });

  it("reads once for each chat in a stale list", async () => {
    const answer: readonly ListedCloudChatSummary[] = [
      { ...row("chat-1", false, LOCAL_HOST), chatKind: "bot" },
      { ...row("chat-2", false, LOCAL_HOST), chatKind: "bot" },
    ];
    const harness = createHarness(() => answer);
    await mountList(harness);

    expect(
      apply(harness, roleUpsertForTask("chat-1", 2, "agent", TASK_ID)),
    ).toBe(true);
    await waitForRead(harness, 2);
    expect(
      apply(harness, roleUpsertForTask("chat-2", 2, "agent", TASK_ID)),
    ).toBe(true);
    await waitForRead(harness, 3);
    expect(
      apply(harness, roleUpsertForTask("chat-1", 3, "agent", TASK_ID)),
    ).toBe(false);
    expect(
      apply(harness, roleUpsertForTask("chat-2", 3, "agent", TASK_ID)),
    ).toBe(false);
    expect(harness.listReads()).toBe(3);
  });

  it("forgets a kind once the list holds it", async () => {
    let answer: readonly ListedCloudChatSummary[] = [
      { ...row("theirs", false, LOCAL_HOST), chatKind: "bot" },
      { ...row("chat-2", false, LOCAL_HOST), chatKind: "bot" },
    ];
    const harness = createHarness(() => answer);
    await mountList(harness);

    answer = [
      { ...row("theirs", false, LOCAL_HOST), chatKind: "agent" },
      { ...row("chat-2", false, LOCAL_HOST), chatKind: "bot" },
    ];
    expect(
      apply(harness, roleUpsertForTask("theirs", 2, "agent", TASK_ID)),
    ).toBe(true);
    await waitForRead(harness, 2);
    expect(chatKindInList(harness, TASK_ID)).toBe("agent");

    answer = [
      { ...row("theirs", false, LOCAL_HOST), chatKind: "bot" },
      { ...row("chat-2", false, LOCAL_HOST), chatKind: "bot" },
    ];
    expect(
      apply(harness, roleUpsertForTask("chat-2", 2, "agent", TASK_ID)),
    ).toBe(true);
    await waitForRead(harness, 3);
    expect(chatKindInList(harness, TASK_ID)).toBe("bot");

    answer = [
      { ...row("theirs", false, LOCAL_HOST), chatKind: "agent" },
      { ...row("chat-2", false, LOCAL_HOST), chatKind: "bot" },
    ];
    expect(
      apply(harness, roleUpsertForTask("theirs", 3, "agent", TASK_ID)),
    ).toBe(true);
    await waitForRead(harness, 4);
  });

  it("drops kind history when another list answer stays stale", async () => {
    const answer: readonly ListedCloudChatSummary[] = [
      { ...row("theirs", false, LOCAL_HOST), chatKind: "bot" },
    ];
    const harness = createHarness(() => answer);
    await mountList(harness);

    expect(apply(harness, roleUpsert(2, "agent"))).toBe(true);
    await waitForRead(harness, 2);
    expect(chatKindInList(harness, TASK_ID)).toBe("bot");

    invalidateCloudChatList(harness.queryClient, {
      hostId: mockLocalHostEntry.hostId,
      viewerUserId: VIEWER,
      taskId: TASK_ID,
    });
    await waitForRead(harness, 3);
    expect(chatKindInList(harness, TASK_ID)).toBe("bot");

    expect(apply(harness, roleUpsert(3, "agent"))).toBe(true);
    await waitForRead(harness, 4);
    expect(apply(harness, roleUpsert(4, "agent"))).toBe(false);
    expect(harness.listReads()).toBe(4);
  });

  it("keeps the second list answer after an earlier answer names another bot", async () => {
    const answerRows: readonly ListedCloudChatSummary[] = [
      {
        ...row("theirs", false, LOCAL_HOST),
        chatKind: "agent",
        parentChatId: "bot-a",
      },
    ];
    const pendingAnswers: Array<Promise<readonly ListedCloudChatSummary[]>> =
      [];
    const harness = createHarness(() => pendingAnswers.shift() ?? answerRows);
    await mountList(harness);

    let finishStaleRead: (
      rows: readonly ListedCloudChatSummary[],
    ) => void = () => {
      throw new Error("the stale list read has not started");
    };
    pendingAnswers.push(
      new Promise((resolve) => {
        finishStaleRead = resolve;
      }),
    );
    expect(apply(harness, placeUpsert("agent", "bot-b", undefined, 2))).toBe(
      true,
    );
    await waitFor(() => expect(harness.listReads()).toBe(2));

    let finishCurrentRead: (
      rows: readonly ListedCloudChatSummary[],
    ) => void = () => {
      throw new Error("the current list read has not started");
    };
    pendingAnswers.push(
      new Promise((resolve) => {
        finishCurrentRead = resolve;
      }),
    );
    expect(apply(harness, placeUpsert("agent", "bot-a", undefined, 3))).toBe(
      true,
    );

    finishStaleRead([
      {
        ...row("theirs", false, LOCAL_HOST),
        chatKind: "agent",
        parentChatId: "bot-b",
      },
    ]);
    await waitFor(() => expect(harness.listReads()).toBe(3));
    finishCurrentRead([
      {
        ...row("theirs", false, LOCAL_HOST),
        chatKind: "agent",
        parentChatId: "bot-a",
      },
    ]);
    await waitForRead(harness, 3);
    expect(parentInList(harness)).toBe("bot-a");
  });

  it("leaves a task with no cached list alone", () => {
    const harness = createHarness(() => []);

    expect(apply(harness, remove("theirs", "someone-else"))).toBe(false);
  });
});

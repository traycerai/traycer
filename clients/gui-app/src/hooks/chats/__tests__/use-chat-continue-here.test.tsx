import type { ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  renderHook,
  waitFor,
  type RenderHookResult,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { ChatAccess } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatContinueHereResponse } from "@traycer/protocol/host/chat-serving/index";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { ListCloudChatsResponseV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  useChatMove,
  type ChatMoveRefusal,
} from "@/hooks/chats/use-chat-continue-here";
import type { HostRpcRegistry } from "@/lib/host";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { showChatTabAs } from "@/lib/canvas/tile-open/__tests__/chat-tab-shown-as";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  chatMoveOfTab,
  clearChatLiveMove,
  isChatLiveMoveActiveForHost,
  finishedChatMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { copyMovedByRecords } from "@/lib/canvas/tile-open/chat-placement";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { TASK_UPDATING_MESSAGE } from "@/lib/chats/task-updating-copy";
import {
  cacheChatSession,
  createFixtureChatSession,
  holdsCachedChatSession,
} from "@/lib/registries/__tests__/cached-chat-session-fixture";
import {
  __getChatSessionRegistryForTests,
  getChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  clearNewTaskBots,
  noteNewTaskBot,
} from "@/lib/bots-in-tasks/new-task-bot";
import { createChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import { userMessage } from "@/stores/chats/__tests__/held-records-host-fixture";
import {
  emptyTranscriptWindow,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { chatMoveClient, moveOfSourceTab } from "./chat-move-hosts-fixture";
import {
  chatProjection,
  coolAllEpics,
  holdChatRecordRefs,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";

/**
 * One press of Move, end to end through the real mutation: what the answer or
 * error opens, refreshes, keeps and says. The picked host is handed in; which
 * hosts can be picked is `use-chat-move-destinations`' to say. The stubs are
 * the host client, the tile navigation and the toasts.
 */

const SOURCE_HOST_ID = "host-source";
const TARGET_HOST_ID = "host-target";
const MOVED_TO_HOST_ID = "host-elsewhere";
const VIEWER_ID = "viewer-1";
const OPERATION_ID = "5f0b1d1e-5c3a-4a55-9b52-2f1e0c9a7d11";

const harness = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  clientHostIds: [] as Array<string | null>,
  openTile: vi.fn<(intent: TileOpenIntent) => null>(),
  toast: vi.fn(),
  toastFromHostError: vi.fn(),
  closed: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: harness.toast }));

vi.mock("@/lib/host-error-toast", () => ({
  toastFromHostError: harness.toastFromHostError,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    harness.clientHostIds.push(hostId);
    return harness.client;
  },
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: harness.openTile }),
}));

interface ChatMove {
  readonly move: () => void;
  readonly refusal: ChatMoveRefusal | null;
}

let queryClient = new QueryClient();

const TARGET = hostScopeOptionFixture({
  hostId: TARGET_HOST_ID,
  name: "This Mac",
});

function refusalWords(refusal: ChatMoveRefusal): string {
  return refusal;
}

function rpcError(code: HostRpcError["code"]): HostRpcError {
  return new HostRpcError({
    code,
    message: "refused",
    requestId: "req-1",
    method: "chat.continueHere",
    fatalDetails: null,
  });
}

function clientAnswering(
  answer: ChatContinueHereResponse,
): HostClient<HostRpcRegistry> {
  return chatMoveClient(() => Promise.resolve(answer));
}

function clientFailing(error: HostRpcError): HostClient<HostRpcRegistry> {
  return chatMoveClient(() => Promise.reject(error));
}

function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function useMoveToTarget(): ChatMove {
  return useChatMove({
    epicId: "epic-1",
    chatId: "chat-1",
    sourceHostId: SOURCE_HOST_ID,
    ownerUserId: VIEWER_ID,
    name: "Agent",
    target: TARGET,
    refusalMessage: refusalWords,
    onClose: harness.closed,
  });
}

function renderMove(): RenderHookResult<ChatMove, undefined> {
  return renderHook(useMoveToTarget, { wrapper });
}

/** Presses Move and waits for the dialog to be closed or told why not. */
async function pressIn(
  view: RenderHookResult<ChatMove, undefined>,
  client: HostClient<HostRpcRegistry>,
): Promise<void> {
  harness.client = client;
  view.rerender();
  harness.closed.mockClear();
  act(() => {
    view.result.current.move();
  });
  await waitFor(() => {
    expect(harness.closed).toHaveBeenCalled();
  });
}

async function pressContinue(answer: ChatContinueHereResponse): Promise<void> {
  await pressIn(renderMove(), clientAnswering(answer));
}

/** The cloud's row of the mover's chat, placed on `ownerHostId`. */
function cloudChatOwnedBy(ownerHostId: string): CloudChatSummary {
  return {
    identity: {
      taskId: "epic-1",
      chatId: "chat-1",
      ownerUserId: VIEWER_ID,
    },
    ownerHostId,
    createdAt: 1,
    visibility: "task",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: true,
  };
}

beforeEach(() => {
  harness.openTile.mockReset();
  harness.toast.mockReset();
  harness.toastFromHostError.mockReset();
  harness.closed.mockReset();
  harness.client = null;
  harness.clientHostIds.length = 0;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
});

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  resetChatLiveMovesForTests();
  __getChatSessionRegistryForTests().disposeAll();
});

describe("a move in flight", () => {
  const destination = {
    hostId: TARGET_HOST_ID,
    epicId: "epic-1",
    chatId: "chat-1",
  };

  function heldReply(): PromiseWithResolvers<ChatContinueHereResponse> {
    const reply = Promise.withResolvers<ChatContinueHereResponse>();
    harness.client = chatMoveClient(() => reply.promise);
    return reply;
  }

  function watchRetry(
    address: typeof destination,
    retryFromUser: () => void,
  ): void {
    const handle = getChatSessionRegistry().peek(
      address.epicId,
      address.chatId,
      address.hostId,
    );
    if (handle === null) throw new Error("expected a cached session");
    handle.store.setState({ retryFromUser });
  }

  const accepted: ChatContinueHereResponse = {
    kind: "accepted",
    operationId: OPERATION_ID,
    ownerHostId: TARGET_HOST_ID,
  };

  it("holds the destination from the press, and once accepted names it in the cached chat list", async () => {
    const reply = heldReply();
    const listKey = cloudChatListQueryKey({
      hostId: SOURCE_HOST_ID,
      viewerUserId: VIEWER_ID,
      taskId: "epic-1",
    });
    queryClient.setQueryData(listKey, {
      chats: [
        {
          identity: {
            taskId: "epic-1",
            chatId: "chat-1",
            ownerUserId: VIEWER_ID,
          },
          ownerHostId: SOURCE_HOST_ID,
        },
      ],
    });
    const { result } = renderMove();

    act(() => result.current.move());

    expect(moveOfSourceTab()).toMatchObject({
      phase: "moving",
      sourceHostId: SOURCE_HOST_ID,
      targetHostId: TARGET_HOST_ID,
      targetLabel: "This Mac",
    });
    expect(isChatLiveMoveActiveForHost(destination, null)).toBe(true);

    reply.resolve(accepted);
    await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));

    // Still moving: the destination tile ends it once its session is live.
    expect(moveOfSourceTab()?.phase).toBe("moving");
    expect(queryClient.getQueryData(listKey)).toMatchObject({
      chats: [{ ownerHostId: TARGET_HOST_ID }],
    });
  });

  it("opens the chat on its new host even when what pressed Move is gone", async () => {
    const reply = heldReply();
    const view = renderMove();
    act(() => view.result.current.move());
    view.unmount();

    reply.resolve(accepted);

    await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
    expect(harness.closed).not.toHaveBeenCalled();
  });

  it("ends a stale refusal on the destination as pressed, and on the owner the answer names", async () => {
    const onNamedOwner = { ...destination, hostId: MOVED_TO_HOST_ID };
    cacheChatSession(destination, "CHAT_NOT_VISIBLE");
    cacheChatSession(onNamedOwner, "CHAT_NOT_VISIBLE");
    const reply = heldReply();
    const { result } = renderMove();

    act(() => result.current.move());

    expect(holdsCachedChatSession(destination)).toBe(false);
    expect(holdsCachedChatSession(onNamedOwner)).toBe(true);
    reply.resolve({
      kind: "ready",
      operationId: OPERATION_ID,
      ownerHostId: MOVED_TO_HOST_ID,
    });
    await waitFor(() => {
      expect(holdsCachedChatSession(onNamedOwner)).toBe(false);
    });
  });

  it("opens again, once and before the move counts as accepted, the sessions an earlier move there closed", async () => {
    const addresses = {
      closedByMove: destination,
      otherChat: { ...destination, chatId: "chat-2" },
      otherHost: { ...destination, hostId: MOVED_TO_HOST_ID },
    };
    for (const address of Object.values(addresses)) {
      cacheChatSession(address, "CHAT_MOVE_FAILED");
    }
    const acceptedAtReopen: Array<boolean | undefined> = [];
    const reopened = vi.fn(() => {
      acceptedAtReopen.push(moveOfSourceTab()?.accepted);
      // A store that cannot reopen must not stop the rest of the move.
      throw new Error("no stream");
    });
    const leftAlone = vi.fn();
    watchRetry(addresses.closedByMove, reopened);
    watchRetry(addresses.otherChat, leftAlone);
    watchRetry(addresses.otherHost, leftAlone);

    await pressContinue(accepted);

    expect(acceptedAtReopen).toEqual([false]);
    expect(leftAlone).not.toHaveBeenCalled();
    expect(harness.openTile).toHaveBeenCalledTimes(1);
    expect(moveOfSourceTab()?.accepted).toBe(true);
  });

  it("leaves a session closed for another reason as it is", async () => {
    cacheChatSession(destination, "CHAT_STORE_UNUSABLE");
    const retry = vi.fn();
    watchRetry(destination, retry);

    await pressContinue(accepted);

    expect(retry).not.toHaveBeenCalled();
  });

  // The banner adds its own headline, so a generic failure carries no detail.
  it.each([
    { code: "RPC_ERROR", shown: null },
    { code: "TASK_UPDATING", shown: TASK_UPDATING_MESSAGE },
    {
      code: "CHAT_STORE_FEATURE_UNAVAILABLE",
      shown: "This computer can't take this agent yet.",
    },
  ] as const)(
    "releases the destination on $code, keeping a failure whose retry presses again",
    async ({ code, shown }) => {
      const request = vi
        .fn<() => Promise<ChatContinueHereResponse>>()
        .mockRejectedValueOnce(rpcError(code))
        .mockResolvedValue(accepted);
      harness.client = chatMoveClient(request);
      const { result } = renderMove();
      const operationIds: Array<string | null | undefined> = [];

      act(() => result.current.move());
      operationIds.push(moveOfSourceTab()?.operationId);
      await waitFor(() => {
        expect(moveOfSourceTab()?.phase).toBe("failed");
      });
      expect(moveOfSourceTab()?.errorMessage).toBe(shown);
      expect(isChatLiveMoveActiveForHost(destination, null)).toBe(false);

      act(() => moveOfSourceTab()?.retry?.());
      operationIds.push(moveOfSourceTab()?.operationId);

      await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
      expect(request).toHaveBeenCalledTimes(2);
      expect(new Set(operationIds).size).toBe(2);
      expect(moveOfSourceTab()?.phase).toBe("moving");
      expect(isChatLiveMoveActiveForHost(destination, null)).toBe(true);
    },
  );
});

describe("the transcript a move carries", () => {
  const source = {
    hostId: SOURCE_HOST_ID,
    epicId: "epic-1",
    chatId: "chat-1",
  };
  const moversOwn: ChatAccess = {
    role: "owner",
    ownerUserId: VIEWER_ID,
    canAct: true,
  };
  const sessionMessage = userMessage("session-row", 1);
  const sessionWindow: TranscriptWindow = {
    ...emptyTranscriptWindow(),
    rowCount: 1,
  };

  afterEach(() => {
    clearNewTaskBots();
  });

  function pressAndReadMove() {
    harness.client = chatMoveClient(
      () => Promise.withResolvers<ChatContinueHereResponse>().promise,
    );
    const { result } = renderMove();
    act(() => result.current.move());
    return moveOfSourceTab();
  }

  /**
   * A bot chat switched to Detailed, whose session holds loaded Focused rows
   * and whose Detailed window `beside` is still to be answered.
   */
  function switchedToDetailed() {
    noteNewTaskBot(SOURCE_HOST_ID, "epic-1", "chat-1");
    setCourierDetailedView("chat-1", true);
    const session = createFixtureChatSession(source, []);
    const beside = createFixtureChatSession(source, []);
    const owned = createChatTranscriptViews({
      session: session.store,
      opensIn: "focused",
      focusedIndexSupported: () => true,
      openWindow: () => ({
        store: beside.store,
        acceptMessage: () => undefined,
        closeStream: () => undefined,
        setVisible: () => undefined,
        setReadsResting: () => undefined,
        dispose: beside.dispose,
      }),
      onOpenFailed: (cause) => {
        throw cause;
      },
    });
    getChatSessionRegistry().acquire(
      { ...source, scopeKey: "transcript-views-fixture" },
      () => ({ ...session, transcripts: owned.views }),
    );
    const focusedWindow: TranscriptWindow = {
      ...sessionWindow,
      focused: { ruleVersion: 1 },
    };
    session.store.setState({
      snapshotLoaded: true,
      access: moversOwn,
      connectionStatus: "open",
      messages: [sessionMessage],
      transcriptWindow: focusedWindow,
    });
    owned.views.open("detailed");
    return { owned, beside, focusedWindow };
  }

  const theirs: ChatAccess = {
    role: "viewer",
    ownerUserId: "viewer-2",
    canAct: false,
  };

  it.each<{
    readonly session: string;
    readonly holdTheirs: () => void;
  }>([
    {
      session: "keeps no window per view",
      holdTheirs: () => {
        cacheChatSession(source, null);
        getChatSessionRegistry()
          .peek(source.epicId, source.chatId, source.hostId)
          ?.store.setState({
            snapshotLoaded: true,
            access: theirs,
            messages: [sessionMessage],
            transcriptWindow: sessionWindow,
          });
      },
    },
    {
      session: "shows a loaded view of its own",
      holdTheirs: () => {
        const { owned, beside } = switchedToDetailed();
        onTestFinished(() => owned.dispose());
        const session = getChatSessionRegistry().peek(
          source.epicId,
          source.chatId,
          source.hostId,
        );
        session?.store.setState({ access: theirs });
        beside.store.setState({
          snapshotLoaded: true,
          access: theirs,
          messages: [userMessage("detailed-row", 2)],
          transcriptWindow: { ...emptyTranscriptWindow(), rowCount: 2 },
        });
      },
    },
  ])(
    "takes no rows from another person's session at the address, which $session",
    async ({ holdTheirs }) => {
      holdTheirs();
      const request = vi.fn(
        () => Promise.withResolvers<ChatContinueHereResponse>().promise,
      );
      harness.client = chatMoveClient(request);
      const { result } = renderMove();

      act(() => result.current.move());

      const move = moveOfSourceTab();
      expect(move?.phase).toBe("moving");
      expect(move?.carriedMessages).toBeNull();
      expect(move?.carriedTranscriptWindow).toBeNull();
      await waitFor(() => {
        expect(request).toHaveBeenCalledTimes(1);
      });
    },
  );

  it("is that of the view on screen, not the session's Focused window", () => {
    const { owned, beside } = switchedToDetailed();
    const detailedMessage = userMessage("detailed-row", 2);
    const detailedWindow: TranscriptWindow = {
      ...emptyTranscriptWindow(),
      rowCount: 2,
    };
    beside.store.setState({
      snapshotLoaded: true,
      access: moversOwn,
      messages: [detailedMessage],
      transcriptWindow: detailedWindow,
    });

    const move = pressAndReadMove();

    expect(move?.carriedMessages).toEqual([detailedMessage]);
    expect(move?.carriedTranscriptWindow).toBe(detailedWindow);
    owned.dispose();
  });

  it("is the session's while the switched-to view is still loading behind it", () => {
    const { owned, focusedWindow } = switchedToDetailed();

    const move = pressAndReadMove();

    expect(move?.carriedMessages).toEqual([sessionMessage]);
    expect(move?.carriedTranscriptWindow).toBe(focusedWindow);
    owned.dispose();
  });

  it("is the session's when the session keeps no window per view", () => {
    cacheChatSession(source, null);
    getChatSessionRegistry()
      .peek(source.epicId, source.chatId, source.hostId)
      ?.store.setState({
        snapshotLoaded: true,
        access: moversOwn,
        messages: [sessionMessage],
        transcriptWindow: sessionWindow,
      });

    const move = pressAndReadMove();

    expect(move?.carriedMessages).toEqual([sessionMessage]);
    expect(move?.carriedTranscriptWindow).toBe(sessionWindow);
  });
});

describe("a move's answer", () => {
  it("opens the same chat on the picked host, asked of that host, without transferring a draft", async () => {
    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });

    expect(harness.clientHostIds.at(-1)).toBe(TARGET_HOST_ID);
    expect(harness.openTile).toHaveBeenCalledTimes(1);
    const [intent] = harness.openTile.mock.calls[0];
    expect(intent.node).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: TARGET_HOST_ID,
    });
    expect(intent).not.toHaveProperty("draft");
    expect(harness.toast).not.toHaveBeenCalled();
  });

  it("opens a tab on the owner host the answer names when another press already moved the chat", async () => {
    await pressContinue({
      kind: "refused",
      reason: "already-moved",
      ownerHostId: MOVED_TO_HOST_ID,
    });

    expect(harness.toast).not.toHaveBeenCalled();
    expect(harness.openTile).toHaveBeenCalledTimes(1);
    const [intent] = harness.openTile.mock.calls[0];
    expect(intent.node).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: MOVED_TO_HOST_ID,
    });
  });
});

describe("the task lists after a move", () => {
  const TASK_HOSTS_METHOD = "epic.listTaskHosts" as const;

  function cloudChatsKey(taskId: string): readonly unknown[] {
    return cloudChatListQueryKey({
      hostId: TARGET_HOST_ID,
      viewerUserId: VIEWER_ID,
      taskId,
    });
  }

  function taskHostsKey(taskId: string): readonly unknown[] {
    return [
      ...hostQueryKeys.method<HostRpcRegistry, typeof TASK_HOSTS_METHOD>(
        TARGET_HOST_ID,
        TASK_HOSTS_METHOD,
        { taskId },
      ),
      VIEWER_ID,
    ];
  }

  function seedLists(): void {
    for (const taskId of ["epic-1", "epic-2"]) {
      queryClient.setQueryData(cloudChatsKey(taskId), { chats: [] });
      queryClient.setQueryData(taskHostsKey(taskId), { hosts: [] });
    }
  }

  function invalidated(key: readonly unknown[]): boolean | undefined {
    return queryClient.getQueryState(key)?.isInvalidated;
  }

  it("refreshes this task's chat list and host list once the chat is accepted elsewhere, and no other task's", async () => {
    seedLists();
    expect(
      hostQueryKeys.matchesMethodOnAnyHost(
        cloudChatsKey("epic-1"),
        "epic.listCloudChats",
      ),
    ).toBe(true);

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });

    expect(invalidated(cloudChatsKey("epic-1"))).toBe(true);
    expect(invalidated(taskHostsKey("epic-1"))).toBe(true);
    expect(invalidated(cloudChatsKey("epic-2"))).toBe(false);
    expect(invalidated(taskHostsKey("epic-2"))).toBe(false);
  });

  it("ends with the target as the chat's owner when the first list read, still pending, answers with the source host after the move", async () => {
    let releaseFirstRead: (
      answer: ListCloudChatsResponseV13,
    ) => void = () => {};
    const firstRead = new Promise<ListCloudChatsResponseV13>((resolve) => {
      releaseFirstRead = resolve;
    });
    let reads = 0;
    const observer = new QueryObserver<ListCloudChatsResponseV13>(queryClient, {
      queryKey: cloudChatsKey("epic-1"),
      queryFn: () => {
        reads += 1;
        return reads === 1
          ? firstRead
          : Promise.resolve({ chats: [cloudChatOwnedBy(TARGET_HOST_ID)] });
      },
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});
    expect(reads).toBe(1);

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });
    releaseFirstRead({ chats: [cloudChatOwnedBy(SOURCE_HOST_ID)] });

    await waitFor(() => {
      expect(
        observer.getCurrentResult().data?.chats.map((chat) => chat.ownerHostId),
      ).toEqual([TARGET_HOST_ID]);
    });
    expect(reads).toBe(2);
    unsubscribe();
  });

  it("refreshes the same lists when the chat is already moved", async () => {
    seedLists();

    await pressContinue({
      kind: "refused",
      reason: "already-moved",
      ownerHostId: MOVED_TO_HOST_ID,
    });

    expect(invalidated(cloudChatsKey("epic-1"))).toBe(true);
    expect(invalidated(taskHostsKey("epic-1"))).toBe(true);
    expect(invalidated(cloudChatsKey("epic-2"))).toBe(false);
  });

  it("leaves the lists alone when the continue is refused without moving the chat", async () => {
    seedLists();

    await pressContinue({
      kind: "refused",
      reason: "never-published",
      ownerHostId: null,
    });

    expect(invalidated(cloudChatsKey("epic-1"))).toBe(false);
    expect(invalidated(taskHostsKey("epic-1"))).toBe(false);
  });
});

describe("a move's error", () => {
  it("says in one sentence the agent can't continue here yet, and opens nothing, when the target's store cannot keep the chat", async () => {
    await pressIn(
      renderMove(),
      clientFailing(rpcError("CHAT_STORE_FEATURE_UNAVAILABLE")),
    );

    expect(harness.toast).toHaveBeenCalledWith(
      "This agent can't continue here yet.",
    );
    expect(harness.toastFromHostError).not.toHaveBeenCalled();
    expect(harness.openTile).not.toHaveBeenCalled();
  });

  it("says the task's chats are still being updated, and opens nothing, when the target refuses with TASK_UPDATING", async () => {
    await pressIn(renderMove(), clientFailing(rpcError("TASK_UPDATING")));

    expect(harness.toast).toHaveBeenCalledWith(
      "This task's chats are still being updated. Try again shortly.",
    );
    expect(harness.toastFromHostError).not.toHaveBeenCalled();
    expect(harness.openTile).not.toHaveBeenCalled();
  });

  it("toasts any other error", async () => {
    await pressIn(renderMove(), clientFailing(rpcError("RPC_ERROR")));

    expect(harness.toastFromHostError).toHaveBeenCalledTimes(1);
  });
});

describe("a move names the chat by its kind", () => {
  const handles: OpenedStoreForTest[] = [];

  afterEach(() => {
    for (const handle of handles.splice(0)) handle.dispose();
  });

  function row(id: string, overrides: Partial<ChatProjection>): ChatProjection {
    return {
      id,
      title: "",
      parentId: null,
      createdAt: 0,
      updatedAt: 0,
      userId: null,
      ownedByViewer: true,
      hostId: SOURCE_HOST_ID,
      isTitleEditedByUser: false,
      docResident: false,
      pendingMove: false,
      archivedAt: null,
      settings: null,
      ...overrides,
    };
  }

  /** A task whose chat-1 is read as `overrides` say, or a task with no chat-1. */
  function taskHolding(
    overrides: Partial<ChatProjection> | null,
  ): OpenedStoreForTest {
    const handle = openStoreForTest({
      epicId: "epic-1",
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    handles.push(handle);
    const rows =
      overrides === null ? [] : [row("chat-1", overrides), row("parent", {})];
    handle.store.setState({
      chats: {
        allIds: rows.map((chat) => chat.id),
        byId: Object.fromEntries(rows.map((chat) => [chat.id, chat])),
      },
    });
    return handle;
  }

  function renderMoveIn(
    task: OpenedStoreForTest,
  ): RenderHookResult<ChatMove, undefined> {
    return renderHook(useMoveToTarget, {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <EpicSessionContext.Provider value={task}>
          {wrapper({ children })}
        </EpicSessionContext.Provider>
      ),
    });
  }

  const storeRefusal = (): HostClient<HostRpcRegistry> =>
    clientFailing(rpcError("CHAT_STORE_FEATURE_UNAVAILABLE"));
  const otherFailure = (): HostClient<HostRpcRegistry> =>
    clientFailing(rpcError("RPC_ERROR"));

  const KINDS = [
    ["bot", {}, "bot"],
    ["thread", { chatKind: "thread" }, "thread"],
    ["agent", { parentId: "parent", parentKind: "chat" }, "worker"],
  ] as const;

  it.each(KINDS)(
    "says %s in every sentence about a %s",
    async (_kind, overrides, noun) => {
      const task = taskHolding(overrides);

      await pressIn(renderMoveIn(task), storeRefusal());
      expect(harness.toast).toHaveBeenLastCalledWith(
        `This ${noun} can't continue here yet.`,
      );

      await pressIn(renderMoveIn(task), otherFailure());
      expect(harness.toastFromHostError).toHaveBeenLastCalledWith(
        expect.anything(),
        `Couldn't continue this ${noun} here.`,
      );

      await pressIn(
        renderMoveIn(task),
        clientAnswering({
          kind: "refused",
          reason: "never-published",
          ownerHostId: null,
        }),
      );
      expect(harness.toast).toHaveBeenLastCalledWith(
        `This ${noun} has nothing saved to continue from.`,
      );
    },
  );

  it("says agent for a chat the task holds no row for", async () => {
    await pressIn(renderMoveIn(taskHolding(null)), storeRefusal());
    expect(harness.toast).toHaveBeenLastCalledWith(
      "This agent can't continue here yet.",
    );
    await pressIn(renderMoveIn(taskHolding(null)), otherFailure());
    expect(harness.toastFromHostError).toHaveBeenLastCalledWith(
      expect.anything(),
      "Couldn't continue this agent here.",
    );
  });
});

describe("in-place tab replacement", () => {
  function openEpicWithChat(id: string, hostId: string, tabId: string): string {
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(tabId, {
      id,
      instanceId: `${id}-${hostId}`,
      type: "chat",
      name: id,
      hostId,
    });
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const match = Object.values(canvas.tilesByInstanceId).find(
      (tile) =>
        tile?.type === "chat" && tile.id === id && tile.hostId === hostId,
    );
    if (match === undefined) throw new Error(`expected tile ${id}@${hostId}`);
    return match.instanceId;
  }

  it("replaces an active moved chat tab at its pane index with a fresh instance without recording a closed tile", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const beforeId = openEpicWithChat("chat-before", SOURCE_HOST_ID, tabId);
    const sourceId = openEpicWithChat("chat-1", SOURCE_HOST_ID, tabId);
    const afterId = openEpicWithChat("chat-after", SOURCE_HOST_ID, tabId);
    // Re-opening dedupes and makes chat-1 the active middle tab.
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      id: "chat-1",
      instanceId: "focus-chat-1",
      type: "chat",
      name: "Agent",
      hostId: SOURCE_HOST_ID,
    });

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });

    expect(harness.openTile).not.toHaveBeenCalled();
    const state = useEpicCanvasStore.getState();
    const canvas = state.canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const [pane] = collectPanes(canvas.root);
    expect(pane.tabInstanceIds).toHaveLength(3);
    const [first, middle, last] = pane.tabInstanceIds;
    expect(first).toBe(beforeId);
    expect(last).toBe(afterId);
    expect(middle).not.toBe(sourceId);
    expect(pane.activeTabId).toBe(middle);
    expect(canvas.tilesByInstanceId[sourceId]).toBeUndefined();
    expect(canvas.tilesByInstanceId[middle]).toMatchObject({
      id: "chat-1",
      type: "chat",
      hostId: TARGET_HOST_ID,
      name: "Agent",
    });
    expect(state.closedTilePayloadsByTabId[tabId]).toBeUndefined();
  });

  it("replaces an inactive tab without stealing focus from the active tab", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const sourceId = openEpicWithChat("chat-1", SOURCE_HOST_ID, tabId);
    const otherId = openEpicWithChat("chat-other", SOURCE_HOST_ID, tabId);

    await pressContinue({
      kind: "ready",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });

    expect(harness.openTile).not.toHaveBeenCalled();
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const [pane] = collectPanes(canvas.root);
    expect(pane.tabInstanceIds).toHaveLength(2);
    expect(pane.tabInstanceIds[0]).not.toBe(sourceId);
    expect(pane.tabInstanceIds[1]).toBe(otherId);
    expect(pane.activeTabId).toBe(otherId);
    expect(canvas.tilesByInstanceId[pane.tabInstanceIds[0]]).toMatchObject({
      id: "chat-1",
      hostId: TARGET_HOST_ID,
    });
  });

  it("closes the old tab and keeps the existing destination tab when already open", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const sourceId = openEpicWithChat("chat-1", SOURCE_HOST_ID, tabId);
    const initialCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const [initialPane] = collectPanes(initialCanvas?.root ?? null);
    useEpicCanvasStore
      .getState()
      .splitPaneWithNode(tabId, initialPane.id, "right", {
        id: "chat-1",
        instanceId: "dest-chat-1",
        type: "chat",
        name: "Agent",
        hostId: TARGET_HOST_ID,
      });
    const beforeCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (beforeCanvas === undefined) throw new Error("expected canvas");
    const destTile = Object.values(beforeCanvas.tilesByInstanceId).find(
      (tile) => tile?.hostId === TARGET_HOST_ID,
    );
    if (destTile === undefined) throw new Error("expected destination tile");

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });

    expect(harness.openTile).not.toHaveBeenCalled();
    const afterCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (afterCanvas === undefined) throw new Error("expected canvas");
    const panes = collectPanes(afterCanvas.root);
    expect(panes).toHaveLength(1);
    expect(panes[0].tabInstanceIds).toEqual([destTile.instanceId]);
    expect(afterCanvas.tilesByInstanceId[sourceId]).toBeUndefined();
  });

  it("leaves a terminal tile with the same id untouched and falls back to openTile", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      id: "chat-1",
      instanceId: "term-1",
      type: "terminal",
      name: "Agent",
      hostId: SOURCE_HOST_ID,
      titleSource: "manual",
      cwd: "/tmp",
    });

    await pressContinue({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });

    expect(harness.openTile).toHaveBeenCalledTimes(1);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const [pane] = collectPanes(canvas.root);
    expect(canvas.tilesByInstanceId[pane.tabInstanceIds[0]]).toMatchObject({
      id: "chat-1",
      type: "terminal",
      hostId: SOURCE_HOST_ID,
    });
  });

  it.each<{
    readonly unnamed: string;
    readonly shows: string | null;
    readonly left: ReadonlyArray<ReadonlyArray<string>>;
  }>([
    {
      unnamed: "one that shows another owner's chat, which stays",
      shows: "owner-b",
      left: [
        ["Agent", TARGET_HOST_ID],
        ["Theirs", SOURCE_HOST_ID],
      ],
    },
    {
      unnamed: "one of which nothing is known, which goes along into it",
      shows: null,
      left: [["Agent", TARGET_HOST_ID]],
    },
  ])(
    "moves the mover's tab, and of tabs naming nobody $unnamed",
    async ({ shows, left }) => {
      onTestFinished(() => {
        useAuthStore.setState(useAuthStore.getInitialState(), true);
      });
      const store = useEpicCanvasStore.getState();
      const tabId = store.openEpicTab("epic-1", "Epic");
      const unnamed: EpicCanvasTileRef = {
        id: "chat-1",
        instanceId: "unnamed-tab",
        type: "chat",
        name: "Theirs",
        hostId: SOURCE_HOST_ID,
      };
      store.openTileInTab(tabId, {
        ...unnamed,
        instanceId: "movers-tab",
        name: "Agent",
        ownerUserId: "owner-a",
      });
      const canvasNow = () => {
        const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
        if (canvas === undefined) throw new Error("expected canvas");
        return canvas;
      };
      const [pane] = collectPanes(canvasNow().root);
      store.openTileInPane(tabId, pane.id, unnamed, {
        mode: "permanent",
        index: null,
      });
      if (shows !== null) {
        // The pane opener mints the tab's instance.
        const placed = Object.values(canvasNow().tilesByInstanceId).find(
          (tile) => tile?.name === "Theirs",
        );
        if (placed === undefined) throw new Error("expected their tab");
        const shown = showChatTabAs("epic-1", placed, shows);
        onTestFinished(() => shown.unmount());
      }
      harness.client = clientAnswering({
        kind: "accepted",
        operationId: OPERATION_ID,
        ownerHostId: TARGET_HOST_ID,
      });
      const { result } = renderHook(
        () =>
          useChatMove({
            epicId: "epic-1",
            chatId: "chat-1",
            sourceHostId: SOURCE_HOST_ID,
            ownerUserId: "owner-a",
            name: "Agent",
            target: TARGET,
            refusalMessage: refusalWords,
            onClose: harness.closed,
          }),
        { wrapper },
      );

      act(() => result.current.move());

      await waitFor(() => expect(harness.closed).toHaveBeenCalled());
      const hosts = Object.values(canvasNow().tilesByInstanceId).map((tile) =>
        tile?.type === "chat" ? [tile.name, tile.hostId] : null,
      );
      expect(hosts).toEqual(expect.arrayContaining([...left]));
      expect(hosts).toHaveLength(left.length);
    },
  );

  it("keeps the existing instance when the answer reports the chat is still on sourceHostId", async () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    const sourceId = openEpicWithChat("chat-1", SOURCE_HOST_ID, tabId);

    await pressContinue({
      kind: "refused",
      reason: "already-moved",
      ownerHostId: SOURCE_HOST_ID,
    });

    expect(harness.openTile).toHaveBeenCalledTimes(1);
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (canvas === undefined) throw new Error("expected canvas");
    const [pane] = collectPanes(canvas.root);
    expect(pane.tabInstanceIds).toEqual([sourceId]);
  });
});

describe("a move answered after the source's tab was closed, beside another person's chat of the same id", () => {
  afterEach(coolAllEpics);

  it("opens the moved chat's own copy at the destination", async () => {
    // The task's row at the destination is B's; A is recorded at the source.
    warmEpicAtHost(
      "epic-1",
      [
        chatProjection("chat-1", {
          userId: "owner-b",
          hostId: TARGET_HOST_ID,
          ownedByViewer: false,
        }),
      ],
      SOURCE_HOST_ID,
    );
    holdChatRecordRefs("epic-1", "chat-1", SOURCE_HOST_ID, ["owner-a"]);
    harness.openTile.mockImplementation((intent) => {
      openTileWithNavigation(intent, commitWithoutNavigation, {
        ...MANUAL_TILE_OPEN,
        provenance: "user",
      });
      return null;
    });
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic");
    store.openTileInTab(tabId, {
      id: "chat-1",
      instanceId: "source-tab",
      type: "chat",
      name: "Agent",
      hostId: SOURCE_HOST_ID,
      ownerUserId: "owner-a",
    });
    store.openTileInTab(tabId, {
      id: "chat-1",
      instanceId: "their-tab",
      type: "chat",
      name: "Theirs",
      hostId: TARGET_HOST_ID,
      ownerUserId: "owner-b",
    });
    const canvasNow = () => {
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (canvas === undefined) throw new Error("expected canvas");
      return canvas;
    };
    const theirs = canvasNow().tilesByInstanceId["their-tab"];
    const reply = Promise.withResolvers<ChatContinueHereResponse>();
    harness.client = chatMoveClient(() => reply.promise);
    const { result } = renderHook(
      () =>
        useChatMove({
          epicId: "epic-1",
          chatId: "chat-1",
          sourceHostId: SOURCE_HOST_ID,
          ownerUserId: "owner-a",
          name: "Agent",
          target: TARGET,
          refusalMessage: refusalWords,
          onClose: harness.closed,
        }),
      { wrapper },
    );
    act(() => result.current.move());
    const [pane] = collectPanes(canvasNow().root);
    act(() =>
      useEpicCanvasStore
        .getState()
        .closeCanvasTab(tabId, pane.id, "source-tab"),
    );

    reply.resolve({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });

    await waitFor(() => expect(harness.openTile).toHaveBeenCalledTimes(1));
    const [after] = collectPanes(canvasNow().root);
    expect(
      canvasNow().tilesByInstanceId[after.activeTabId ?? ""],
    ).toMatchObject({
      type: "published-chat",
      chatId: "chat-1",
      ownerUserId: "owner-a",
      ownerHostId: TARGET_HOST_ID,
    });
    expect(canvasNow().tilesByInstanceId["their-tab"]).toBe(theirs);
  });
});

describe("an answer whose move the tabs no longer have", () => {
  /**
   * The mover's copy of the chat on `copyHostId`, between two other tabs of the
   * task.
   */
  function openCopyOnHost(copyHostId: string) {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic");
    const copy = makePublishedChatTileRef({
      taskId: "epic-1",
      chatId: "chat-1",
      ownerUserId: VIEWER_ID,
      ownerHostId: copyHostId,
      name: "Agent",
      hostId: copyHostId,
    });
    const beside = (chatId: string): EpicCanvasTileRef => ({
      id: chatId,
      instanceId: `tile-${chatId}`,
      type: "chat",
      name: chatId,
      hostId: SOURCE_HOST_ID,
    });
    store.openTileInTab(tabId, beside("chat-before"));
    store.openTileInTab(tabId, copy);
    store.openTileInTab(tabId, beside("chat-after"));
    const canvas = () => {
      const held = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (held === undefined) throw new Error("expected canvas");
      return held;
    };
    return {
      tabId,
      /** The chat and computer of each tab, in the pane's order. */
      tabs: () =>
        collectPanes(canvas().root)[0].tabInstanceIds.map((instanceId) => {
          const tile = canvas().tilesByInstanceId[instanceId];
          return tile?.type === "published-chat"
            ? `copy of ${tile.chatId} on ${tile.ownerHostId}`
            : tile?.id;
        }),
    };
  }

  function openCopyOnSource() {
    return openCopyOnHost(SOURCE_HOST_ID);
  }

  function copyOn(hostId: string): ReadonlyArray<string> {
    return ["chat-before", `copy of chat-1 on ${hostId}`, "chat-after"];
  }

  /** Counts the writes of the task tab's canvas from now on. */
  function canvasWritesOf(tabId: string): () => number {
    let writes = 0;
    onTestFinished(
      useEpicCanvasStore.subscribe((state, before) => {
        if (state.canvasByTabId[tabId] !== before.canvasByTabId[tabId]) {
          writes += 1;
        }
      }),
    );
    return () => writes;
  }

  /** Ends the entry, as the mover's own tab does once it is live. */
  function endTheEntry(): void {
    const entry = moveOfSourceTab();
    if (entry === null) throw new Error("expected the move");
    act(() => clearChatLiveMove(entry));
  }

  it.each<{
    readonly answer: string;
    readonly response: ChatContinueHereResponse;
    readonly ownerHostId: string;
  }>([
    {
      answer: "accepted",
      response: {
        kind: "accepted",
        operationId: OPERATION_ID,
        ownerHostId: TARGET_HOST_ID,
      },
      ownerHostId: TARGET_HOST_ID,
    },
    {
      answer: "refused as already moved to a third computer",
      response: {
        kind: "refused",
        reason: "already-moved",
        ownerHostId: MOVED_TO_HOST_ID,
      },
      ownerHostId: MOVED_TO_HOST_ID,
    },
  ])(
    "moves the mover's copy when the move is $answer after its entry ended",
    async ({ response, ownerHostId }) => {
      const reply = Promise.withResolvers<ChatContinueHereResponse>();
      harness.client = chatMoveClient(() => reply.promise);
      const open = openCopyOnSource();
      const { result } = renderMove();
      act(() => result.current.move());
      endTheEntry();
      expect(open.tabs()).toEqual(copyOn(SOURCE_HOST_ID));
      const writes = canvasWritesOf(open.tabId);

      reply.resolve(response);

      await waitFor(() => {
        expect(open.tabs()).toEqual(copyOn(ownerHostId));
      });
      expect(writes()).toBe(1);
      expect(moveOfSourceTab()).toBeNull();
    },
  );

  it("leaves the copy where it is at the answer of a press that a second one has replaced", async () => {
    const first = Promise.withResolvers<ChatContinueHereResponse>();
    const second = Promise.withResolvers<ChatContinueHereResponse>();
    const replies = [first, second];
    harness.client = chatMoveClient(() => {
      const next = replies.shift();
      if (next === undefined) throw new Error("expected two presses");
      return next.promise;
    });
    const open = openCopyOnSource();
    const { result } = renderMove();
    act(() => result.current.move());
    act(() => result.current.move());
    const secondPress = moveOfSourceTab()?.operationId;

    first.resolve({
      kind: "accepted",
      operationId: OPERATION_ID,
      ownerHostId: TARGET_HOST_ID,
    });

    await waitFor(() => {
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .map((mutation) => mutation.state.status),
      ).toEqual(["success", "pending"]);
    });
    expect(open.tabs()).toEqual(copyOn(SOURCE_HOST_ID));
    expect(moveOfSourceTab()?.operationId).toBe(secondPress);
  });

  /** The status of each press's request, in the order pressed. */
  function requestStatuses(): ReadonlyArray<string> {
    return queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state.status);
  }

  /** A move of the same chat from the computer the first press was to reach. */
  function useMoveOn(): ChatMove {
    return useChatMove({
      epicId: "epic-1",
      chatId: "chat-1",
      sourceHostId: TARGET_HOST_ID,
      ownerUserId: VIEWER_ID,
      name: "Agent",
      target: hostScopeOptionFixture({
        hostId: MOVED_TO_HOST_ID,
        name: "Elsewhere",
      }),
      refusalMessage: refusalWords,
      onClose: harness.closed,
    });
  }

  const laterListKey = cloudChatListQueryKey({
    hostId: TARGET_HOST_ID,
    viewerUserId: VIEWER_ID,
    taskId: "epic-1",
  });

  function cachedHosts(): ReadonlyArray<string | null> | undefined {
    return queryClient
      .getQueryData<ListCloudChatsResponseV13>(laterListKey)
      ?.chats.map((chat) => chat.ownerHostId);
  }

  it.each<{
    readonly end: string;
    readonly settle: (
      reply: PromiseWithResolvers<ChatContinueHereResponse>,
    ) => void;
    readonly status: string;
  }>([
    {
      end: "an answer",
      settle: (reply) =>
        reply.resolve({
          kind: "accepted",
          operationId: OPERATION_ID,
          ownerHostId: TARGET_HOST_ID,
        }),
      status: "success",
    },
    {
      end: "an error",
      settle: (reply) => reply.reject(rpcError("RPC_ERROR")),
      status: "error",
    },
  ])(
    "takes nothing from $end of a press that ends after a newer move of the chat is over",
    async ({ settle, status }) => {
      const first = Promise.withResolvers<ChatContinueHereResponse>();
      const second = Promise.withResolvers<ChatContinueHereResponse>();
      const replies = [first, second];
      harness.client = chatMoveClient(() => {
        const next = replies.shift();
        if (next === undefined) throw new Error("expected two presses");
        return next.promise;
      });
      queryClient.setQueryData(laterListKey, {
        chats: [cloudChatOwnedBy(TARGET_HOST_ID)],
      });
      const open = openCopyOnHost(TARGET_HOST_ID);
      const writes = canvasWritesOf(open.tabId);
      const earlier = renderMove();
      act(() => earlier.result.current.move());
      const later = renderHook(useMoveOn, { wrapper });
      act(() => later.result.current.move());
      second.resolve({
        kind: "accepted",
        operationId: OPERATION_ID,
        ownerHostId: MOVED_TO_HOST_ID,
      });
      await waitFor(() => {
        expect(open.tabs()).toEqual(copyOn(MOVED_TO_HOST_ID));
      });
      // The tab of the computer the chat reached ends the newer press's entry.
      const newer = chatMoveOfTab({
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: MOVED_TO_HOST_ID,
        instanceId: null,
        ownerUserId: undefined,
      });
      if (newer === null) throw new Error("expected the newer move");
      act(() => clearChatLiveMove(newer));
      expect(cachedHosts()).toEqual([MOVED_TO_HOST_ID]);
      harness.openTile.mockClear();

      settle(first);

      await waitFor(() => {
        expect(requestStatuses()).toEqual([status, "success"]);
      });
      expect.soft(harness.toastFromHostError).not.toHaveBeenCalled();
      expect.soft(harness.toast).not.toHaveBeenCalled();
      expect.soft(harness.openTile).not.toHaveBeenCalled();
      expect.soft(moveOfSourceTab()).toBeNull();
      expect.soft(open.tabs()).toEqual(copyOn(MOVED_TO_HOST_ID));
      expect.soft(cachedHosts()).toEqual([MOVED_TO_HOST_ID]);
      expect.soft(writes()).toBe(1);
    },
  );

  describe("and the cloud's list of the task", () => {
    const chat = { epicId: "epic-1", chatId: "chat-1", ownerUserId: VIEWER_ID };

    /** An active read of the list; each request of it waits to be answered. */
    function watchCloudList() {
      const reads: PromiseWithResolvers<ListCloudChatsResponseV13>[] = [];
      const observer = new QueryObserver<ListCloudChatsResponseV13>(
        queryClient,
        {
          queryKey: laterListKey,
          queryFn: () => {
            const read = Promise.withResolvers<ListCloudChatsResponseV13>();
            reads.push(read);
            return read.promise;
          },
          staleTime: Infinity,
          retry: false,
        },
      );
      onTestFinished(observer.subscribe(() => undefined));
      return reads;
    }

    async function answerRead(
      reads: ReadonlyArray<PromiseWithResolvers<ListCloudChatsResponseV13>>,
      index: number,
      rows: CloudChatSummary[],
    ): Promise<void> {
      await act(async () => {
        reads[index].resolve({ chats: rows });
        await reads[index].promise;
      });
    }

    /** Presses the move to `TARGET_HOST_ID` and waits for its answer. */
    async function moveToTarget(): Promise<void> {
      await pressContinue({
        kind: "accepted",
        operationId: OPERATION_ID,
        ownerHostId: TARGET_HOST_ID,
      });
    }

    it.each<{
      readonly names: string;
      readonly rows: CloudChatSummary[];
      readonly copyHostId: string;
      readonly finished: string | null;
    }>([
      {
        names: "a third computer",
        rows: [cloudChatOwnedBy(MOVED_TO_HOST_ID)],
        copyHostId: MOVED_TO_HOST_ID,
        finished: null,
      },
      {
        names: "the computer the move reached",
        rows: [cloudChatOwnedBy(TARGET_HOST_ID)],
        copyHostId: TARGET_HOST_ID,
        finished: null,
      },
      {
        names: "a third computer for another person's chat of the id alone",
        rows: [
          {
            ...cloudChatOwnedBy(MOVED_TO_HOST_ID),
            identity: {
              taskId: "epic-1",
              chatId: "chat-1",
              ownerUserId: "viewer-2",
            },
            isOwnedByViewer: false,
          },
        ],
        copyHostId: TARGET_HOST_ID,
        finished: TARGET_HOST_ID,
      },
    ])(
      "places the moved copy by a list asked for after the answer that names $names",
      async ({ rows, copyHostId, finished }) => {
        const reads = watchCloudList();
        const open = openCopyOnSource();
        await moveToTarget();
        expect(open.tabs()).toEqual(copyOn(TARGET_HOST_ID));
        await waitFor(() => {
          expect(reads).toHaveLength(2);
        });

        await answerRead(reads, 1, rows);

        await waitFor(() => {
          expect(cachedHosts()).toEqual(rows.map((row) => row.ownerHostId));
        });
        expect(open.tabs()).toEqual(copyOn(copyHostId));
        expect(finishedChatMove(chat)?.hostId ?? null).toBe(finished);
      },
    );

    it("takes nothing from a list whose read was under way at the answer", async () => {
      const reads = watchCloudList();
      const open = openCopyOnSource();
      await moveToTarget();
      await waitFor(() => {
        expect(reads).toHaveLength(2);
      });

      await answerRead(reads, 0, [cloudChatOwnedBy(SOURCE_HOST_ID)]);

      expect(open.tabs()).toEqual(copyOn(TARGET_HOST_ID));
      expect(finishedChatMove(chat)?.hostId).toBe(TARGET_HOST_ID);
    });

    it("goes on waiting while the only change of the row is this window's own", async () => {
      warmEpicAtHost("epic-1", [], SOURCE_HOST_ID);
      onTestFinished(coolAllEpics);
      holdChatRecordRefs("epic-1", "chat-1", MOVED_TO_HOST_ID, [VIEWER_ID]);
      const handle = getOpenEpicRegistry().peek("epic-1");
      if (handle === null) throw new Error("the task has no session");
      const records = handle.store.getState().chatRecordRefs.byKey;
      const reads = watchCloudList();
      await answerRead(reads, 0, [cloudChatOwnedBy(SOURCE_HOST_ID)]);
      const open = openCopyOnSource();
      await moveToTarget();
      expect(cachedHosts()).toEqual([TARGET_HOST_ID]);
      await waitFor(() => {
        expect(reads).toHaveLength(2);
      });
      await act(async () => {
        reads[1].reject(rpcError("RPC_ERROR"));
        await reads[1].promise.catch(() => undefined);
      });
      await waitFor(() => {
        expect(queryClient.getQueryState(laterListKey)?.status).toBe("error");
      });

      act(() => {
        queryClient.setQueryData(laterListKey, {
          chats: [cloudChatOwnedBy(MOVED_TO_HOST_ID)],
        });
      });

      expect(finishedChatMove(chat)?.hostId).toBe(TARGET_HOST_ID);
      expect(open.tabs()).toEqual(copyOn(TARGET_HOST_ID));
      const copy = makePublishedChatTileRef({
        taskId: "epic-1",
        chatId: "chat-1",
        ownerUserId: VIEWER_ID,
        ownerHostId: TARGET_HOST_ID,
        name: "Agent",
        hostId: TARGET_HOST_ID,
      });
      expect(Object.keys(records)).toHaveLength(1);
      expect(copyMovedByRecords(copy, records, [])).toBeNull();
    });

    it("ends nothing by a read asked for after an earlier move's answer, once the chat has moved again", async () => {
      const reads = watchCloudList();
      const open = openCopyOnSource();
      await moveToTarget();
      await waitFor(() => {
        expect(reads).toHaveLength(2);
      });
      const later = renderHook(useMoveOn, { wrapper });
      await pressIn(
        later,
        clientAnswering({
          kind: "accepted",
          operationId: OPERATION_ID,
          ownerHostId: MOVED_TO_HOST_ID,
        }),
      );

      await answerRead(reads, 1, [cloudChatOwnedBy(SOURCE_HOST_ID)]);

      expect(open.tabs()).toEqual(copyOn(MOVED_TO_HOST_ID));
      expect(finishedChatMove(chat)?.hostId).toBe(MOVED_TO_HOST_ID);
    });
  });
});

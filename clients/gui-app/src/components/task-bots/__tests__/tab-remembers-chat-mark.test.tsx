import { Profiler, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  queryOptions,
} from "@tanstack/react-query";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { TabItemIcon } from "@/components/epic-canvas/canvas/tab-strip";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useResolvedTaskChatMark } from "@/components/task-bots/use-task-chat-mark";
import {
  BOT_ID,
  BOT_MARK,
  MARK_HOST_ID,
  NO_MARK,
  OWN_LOOK,
  SAVED_BOT_MARK,
  THREAD_ID,
  THREAD_MARK,
  WORKER_ID,
  WORKER_MARK,
  expectSavedLook,
  markChats,
  markCounts,
  mascotMarkup,
  savedMarkOf,
  tileSavedWithMark,
  warmTask,
  type MarkCounts,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { DesktopJsonValue } from "@/lib/windows/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { chatsAheadOf } from "@/stores/epics/open-epic/chats-ahead";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  chatRowAhead,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * A chat tab wears the mark saved on its tile until the task's lists decide,
 * and the tile remembers what they say.
 */

const EPIC_ID = "epic-remembered-mark";
const VIEW_TAB_ID = "view-tab-remembered";
const VIEWER_ID = "viewer";
const BUBBLE = ".lucide-message-square";
const NEW_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#30a46c",
};

beforeEach(() => {
  vi.useFakeTimers();
  useAuthStore.setState({
    profile: {
      userId: VIEWER_ID,
      userName: "Viewer",
      email: "viewer@example.test",
    },
  });
});

afterEach(() => {
  cleanup();
  // Runs the pending save, so no mark learnt here reaches the next case.
  act(() => {
    vi.runOnlyPendingTimers();
  });
  vi.useRealTimers();
  onlineManager.setOnline(true);
  useAuthStore.setState({ profile: null });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  coolAllEpics();
});

/** Lets the app go idle. */
function idle(): void {
  act(() => {
    vi.runOnlyPendingTimers();
  });
}

function chatTile(chatId: string): EpicCanvasTileRef {
  return {
    id: chatId,
    instanceId: `${chatId}-tile`,
    type: "chat",
    name: "Chat",
    hostId: MARK_HOST_ID,
  };
}

/** Opens one task tab holding each chat, its tile saved with the given mark. */
function openSavedTabs(
  tabs: ReadonlyArray<readonly [string, DesktopJsonValue | undefined]>,
): void {
  openTiles(
    tabs.map(([chatId, mark]) => tileSavedWithMark(chatTile(chatId), mark)),
  );
}

function openTiles(tiles: ReadonlyArray<EpicCanvasTileRef>): void {
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: EPIC_ID, name: "Task" },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        root: null,
        activePaneId: null,
        tilesByInstanceId: Object.fromEntries(
          tiles.map((tile) => [tile.instanceId, tile]),
        ),
        sizesByGroupId: {},
      },
    },
    openTabOrder: [VIEW_TAB_ID],
    activeTabId: VIEW_TAB_ID,
  });
}

function storedTile(chatId: string): EpicCanvasTileRef | undefined {
  return useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]
    ?.tilesByInstanceId[`${chatId}-tile`];
}

function watchCanvasWrites(): { readonly count: () => number } {
  let count = 0;
  useEpicCanvasStore.subscribe((state, previous) => {
    if (state.canvasByTabId !== previous.canvasByTabId) count += 1;
  });
  return { count: () => count };
}

/** The strip's icon for the stored tile of `chatId`, as the strip reads it. */
function TabIconOf(props: { readonly chatId: string }): ReactNode {
  const tile = useEpicCanvasStore(
    (state) =>
      state.canvasByTabId[VIEW_TAB_ID]?.tilesByInstanceId[
        `${props.chatId}-tile`
      ],
  );
  if (tile === undefined) return null;
  return (
    <div data-testid={`tab-${props.chatId}`}>
      <TabItemIcon
        epicId={EPIC_ID}
        tab={tile}
        titleGenerationPending={false}
        browserPresentation={null}
      />
    </div>
  );
}

interface Drawn {
  readonly container: HTMLElement;
  /** The markup of the first committed frame. */
  readonly firstFrame: () => HTMLElement;
  readonly frameCount: () => number;
}

function draw(
  handle: OpenEpicStoreHandle | null,
  queryClient: QueryClient,
  children: ReactNode,
): Drawn {
  const container = document.body.appendChild(document.createElement("div"));
  const frames: string[] = [];
  render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={handle}>
        <Profiler
          id="tab"
          onRender={() => {
            frames.push(container.innerHTML);
          }}
        >
          {children}
        </Profiler>
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
    { container },
  );
  return {
    container,
    firstFrame: () => {
      const frame = document.createElement("div");
      frame.innerHTML = frames[0] ?? "";
      return frame;
    },
    frameCount: () => frames.length,
  };
}

function drawTab(
  handle: OpenEpicStoreHandle | null,
  queryClient: QueryClient,
  chatId: string,
): Drawn {
  return draw(handle, queryClient, <TabIconOf chatId={chatId} />);
}

/** The task's chat rows and record list arrive. */
function landChats(
  handle: OpenEpicStoreHandle,
  chats: ReadonlyArray<ChatProjection>,
): void {
  act(() => {
    handle.store.setState({
      chats: {
        allIds: chats.map((chat) => chat.id),
        byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
      },
      chatRecordListAuthoritative: true,
    });
  });
}

function botRowWearing(
  appearance: ChatAppearance | undefined,
): ReadonlyArray<ChatProjection> {
  return markChats(MARK_HOST_ID).map((chat) =>
    chat.id === BOT_ID ? { ...chat, appearance } : chat,
  );
}

function cloudListKey() {
  return cloudChatListQueryKey({
    hostId: MARK_HOST_ID,
    viewerUserId: VIEWER_ID,
    taskId: EPIC_ID,
  });
}

function landCloudList(
  queryClient: QueryClient,
  chats: ReadonlyArray<CloudChatSummaryV16>,
): void {
  act(() => {
    queryClient.setQueryData(cloudListKey(), { chats });
  });
}

type CloudList = { readonly chats: ReadonlyArray<CloudChatSummaryV16> };

/** Reads the cloud list again, its answer given by `queryFn`. */
function readCloudListAgain(
  queryClient: QueryClient,
  queryFn: () => Promise<CloudList>,
): Promise<CloudList> {
  return queryClient.fetchQuery(
    queryOptions({
      queryKey: cloudListKey(),
      queryFn,
      staleTime: 0,
      retry: false,
    }),
  );
}

/** Ends a held refetch of the cloud list with a list naming no chat. */
type FinishRefetch = () => Promise<unknown>;

function cloudBotRow(chatId: string): CloudChatSummaryV16 {
  return {
    ...cloudRowOwnedBy({
      taskId: EPIC_ID,
      chatId,
      ownerUserId: VIEWER_ID,
      isOwnedByViewer: true,
      ownerHostId: MARK_HOST_ID,
    }),
    chatKind: "bot",
  };
}

/** A collaborator's published copy of the bot, saved from `host-b`. */
function collaboratorCopy(): EpicCanvasTileRef {
  return {
    ...makePublishedChatTileRef({
      taskId: EPIC_ID,
      chatId: BOT_ID,
      ownerUserId: "collaborator",
      ownerHostId: "host-b",
      name: "Copy",
      hostId: MARK_HOST_ID,
    }),
    instanceId: `${BOT_ID}-tile`,
  };
}

describe("a chat tab before the task's chat list lands", () => {
  it.each<{
    readonly kind: string;
    readonly chatId: string;
    readonly mark: DesktopJsonValue;
    readonly session: "open" | "none";
    readonly drawn: MarkCounts;
  }>([
    {
      kind: "bot",
      chatId: BOT_ID,
      mark: SAVED_BOT_MARK,
      session: "open",
      drawn: BOT_MARK,
    },
    {
      kind: "thread",
      chatId: THREAD_ID,
      mark: { kind: "thread" },
      session: "open",
      drawn: THREAD_MARK,
    },
    {
      kind: "agent",
      chatId: WORKER_ID,
      mark: { kind: "agent" },
      session: "open",
      drawn: WORKER_MARK,
    },
    {
      kind: "bot",
      chatId: BOT_ID,
      mark: SAVED_BOT_MARK,
      session: "none",
      drawn: BOT_MARK,
    },
  ])(
    "draws a remembered $kind in its first frame, task session $session",
    ({ chatId, mark, session, drawn }) => {
      openSavedTabs([[chatId, mark]]);
      const handle = session === "open" ? warmTask(EPIC_ID, []) : null;

      const frame = drawTab(handle, new QueryClient(), chatId).firstFrame();

      expect(markCounts(frame)).toEqual(drawn);
      expect(frame.querySelector(BUBBLE)).toBeNull();
      if (drawn === BOT_MARK) expectSavedLook(frame, "xs");
    },
  );

  it("draws the bubble, never a guessed kind, for a chat whose mark was never known", () => {
    openSavedTabs([[BOT_ID, undefined]]);

    const { container } = drawTab(
      warmTask(EPIC_ID, []),
      new QueryClient(),
      BOT_ID,
    );
    idle();

    expect(markCounts(container)).toEqual(NO_MARK);
    expect(container.querySelector(BUBBLE)).not.toBeNull();
    expect(savedMarkOf(storedTile(BOT_ID))).toBeUndefined();
  });

  it("keeps the remembered mark out of what the chat is taken to be", () => {
    openSavedTabs([[BOT_ID, SAVED_BOT_MARK]]);
    const handle = warmTask(EPIC_ID, []);
    function Classified(): ReactNode {
      const mark = useResolvedTaskChatMark(handle, {
        chatId: BOT_ID,
        ownerUserId: null,
        hostId: MARK_HOST_ID,
      });
      return <span data-testid="classified">{mark?.kind ?? "unplaced"}</span>;
    }

    const { container } = draw(
      handle,
      new QueryClient(),
      <>
        <TabIconOf chatId={BOT_ID} />
        <Classified />
      </>,
    );

    expect(markCounts(container)).toEqual(BOT_MARK);
    expect(
      container.querySelector('[data-testid="classified"]')?.textContent,
    ).toBe("unplaced");
  });
});

describe("a remembered chat tab once the lists answer", () => {
  it("does not change, and writes nothing, when the list says the same", () => {
    openSavedTabs([[BOT_ID, SAVED_BOT_MARK]]);
    const handle = warmTask(EPIC_ID, []);
    const { container } = drawTab(handle, new QueryClient(), BOT_ID);
    const before = container.innerHTML;
    const writes = watchCanvasWrites();

    landChats(handle, markChats(MARK_HOST_ID));
    idle();

    expect(container.innerHTML).toBe(before);
    expect(writes.count()).toBe(0);
  });

  it("wears what came ahead of the list at once, and remembers only what the list says", () => {
    openSavedTabs([[BOT_ID, undefined]]);
    const handle = warmTask(EPIC_ID, []);
    const { container } = drawTab(handle, new QueryClient(), BOT_ID);
    const ahead = chatsAheadOf(
      [
        chatRowAhead(
          listedChatRecord({
            chatId: BOT_ID,
            title: "Release helper",
            parentChatId: null,
            ownerUserId: VIEWER_ID,
            originHostId: MARK_HOST_ID,
            docResident: false,
          }),
          { appearance: OWN_LOOK },
        ),
      ],
      true,
      VIEWER_ID,
      MARK_HOST_ID,
    );
    if (ahead === null) throw new Error("the row is the viewer's own");

    act(() => {
      handle.store.getState().showChatsAhead(ahead, {
        word: () => "open",
        subscribe: () => () => undefined,
      });
    });
    idle();
    expectSavedLook(container, "xs");
    expect(savedMarkOf(storedTile(BOT_ID))).toBeUndefined();

    landChats(handle, botRowWearing(OWN_LOOK));
    idle();
    expect(savedMarkOf(storedTile(BOT_ID))).toMatchObject({
      kind: "bot",
      appearance: OWN_LOOK,
    });
  });

  it("does not draw a remembered bot again when its row comes to state the same look", () => {
    openSavedTabs([[BOT_ID, SAVED_BOT_MARK]]);
    const handle = warmTask(EPIC_ID, botRowWearing(undefined));
    const { container, frameCount } = draw(
      handle,
      new QueryClient(),
      <TaskChatMark
        chat={{ chatId: BOT_ID, ownerUserId: null, hostId: MARK_HOST_ID }}
        tile={storedTile(BOT_ID)}
        className="size-3.5"
        fallback={null}
      />,
    );
    expectSavedLook(container, "xs");
    const before = frameCount();

    landChats(handle, markChats(MARK_HOST_ID));

    expect(frameCount()).toBe(before);
  });

  it.each<{
    readonly said: string;
    readonly stated: ChatAppearance | undefined;
    readonly drawn: ChatAppearance | null;
    readonly remembered: DesktopJsonValue;
  }>([
    {
      said: "a changed look",
      stated: NEW_LOOK,
      drawn: NEW_LOOK,
      remembered: {
        kind: "bot",
        appearance: {
          mark: { kind: "mascot", shape: "cat" },
          color: "#30a46c",
          eyewear: null,
          accessory: null,
          createdColor: null,
        },
      },
    },
    {
      said: "a cleared look",
      stated: undefined,
      drawn: null,
      remembered: { kind: "bot", appearance: null },
    },
  ])("draws and remembers $said", ({ stated, drawn, remembered }) => {
    openSavedTabs([[BOT_ID, SAVED_BOT_MARK]]);
    const handle = warmTask(EPIC_ID, []);
    const { container } = drawTab(handle, new QueryClient(), BOT_ID);

    landChats(handle, botRowWearing(stated));
    idle();

    expect(
      container.querySelector('svg[data-slot="bot-mascot"]')?.innerHTML,
    ).toBe(mascotMarkup(BOT_ID, drawn, "xs"));
    expect(savedMarkOf(storedTile(BOT_ID))).toEqual(remembered);
  });

  it.each([
    {
      source: "only a cloud row says it is a bot",
      say: (_handle: OpenEpicStoreHandle, queryClient: QueryClient) => {
        landCloudList(queryClient, [cloudBotRow(BOT_ID)]);
      },
    },
    {
      source: "a row lacks it before the record list has answered",
      say: (handle: OpenEpicStoreHandle) => {
        const chats = botRowWearing(undefined);
        act(() => {
          handle.store.setState({
            chats: {
              allIds: chats.map((chat) => chat.id),
              byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
            },
          });
        });
      },
    },
  ])("keeps the remembered look when $source", ({ say }) => {
    openSavedTabs([[BOT_ID, SAVED_BOT_MARK]]);
    const handle = warmTask(EPIC_ID, []);
    const queryClient = new QueryClient();
    const { container } = drawTab(handle, queryClient, BOT_ID);
    const writes = watchCanvasWrites();

    say(handle, queryClient);
    idle();

    expectSavedLook(container, "xs");
    expect(writes.count()).toBe(0);
  });

  it.each([{ cloudList: "not arrived" }, { cloudList: "failed" }])(
    "keeps the remembered mark while the cloud list has $cloudList",
    async ({ cloudList }) => {
      openSavedTabs([[BOT_ID, SAVED_BOT_MARK]]);
      const handle = warmTask(EPIC_ID, []);
      const queryClient = new QueryClient();
      const { container } = drawTab(handle, queryClient, BOT_ID);
      const writes = watchCanvasWrites();

      landChats(handle, []);
      if (cloudList === "failed") {
        const failingList = queryOptions({
          queryKey: cloudListKey(),
          queryFn: () => Promise.reject(new Error("offline")),
          retry: false,
        });
        await act(() => queryClient.prefetchQuery(failingList));
        expect(queryClient.getQueryState(cloudListKey())?.status).toBe("error");
      }
      idle();

      expectSavedLook(container, "xs");
      expect(writes.count()).toBe(0);
    },
  );

  it.each<{
    readonly namedBy: string;
    readonly chats: ReadonlyArray<ChatProjection>;
    readonly cloudChats: ReadonlyArray<CloudChatSummaryV16>;
  }>([
    {
      namedBy: "the task's own row, on another computer",
      chats: markChats("host-b"),
      cloudChats: [],
    },
    {
      namedBy: "the cloud list alone, on another computer",
      chats: [],
      cloudChats: [{ ...cloudBotRow(BOT_ID), ownerHostId: "host-b" }],
    },
    {
      namedBy: "the task's own row, under a parent not listed yet",
      chats: [chatProjection(BOT_ID, { parentId: "unlisted-chat" })],
      cloudChats: [],
    },
    {
      namedBy: "the cloud list alone, under a parent not listed yet",
      chats: [],
      cloudChats: [
        {
          ...cloudBotRow(BOT_ID),
          chatKind: undefined,
          parentChatId: "unlisted-chat",
        },
      ],
    },
  ])(
    "keeps the remembered mark of a chat named by $namedBy",
    ({ chats, cloudChats }) => {
      openSavedTabs([[BOT_ID, SAVED_BOT_MARK]]);
      const handle = warmTask(EPIC_ID, []);
      const queryClient = new QueryClient();
      const { container } = drawTab(handle, queryClient, BOT_ID);
      const writes = watchCanvasWrites();

      landChats(handle, chats);
      landCloudList(queryClient, cloudChats);
      idle();

      expectSavedLook(container, "xs");
      expect(writes.count()).toBe(0);
    },
  );

  it("draws the bubble and forgets once both lists arrive without the chat", () => {
    openSavedTabs([[BOT_ID, SAVED_BOT_MARK]]);
    const handle = warmTask(EPIC_ID, []);
    const queryClient = new QueryClient();
    const { container } = drawTab(handle, queryClient, BOT_ID);
    landChats(handle, []);
    expectSavedLook(container, "xs");

    landCloudList(queryClient, []);
    idle();

    expect(markCounts(container)).toEqual(NO_MARK);
    expect(container.querySelector(BUBBLE)).not.toBeNull();
    expect(savedMarkOf(storedTile(BOT_ID))).toBeUndefined();
  });

  it.each<{
    readonly refetch: string;
    readonly hold: (queryClient: QueryClient) => Promise<FinishRefetch>;
    readonly left: {
      readonly status: "success" | "error";
      readonly fetchStatus: "fetching" | "paused" | "idle";
    };
  }>([
    {
      refetch: "is still being read",
      hold: (queryClient) => {
        const answer = Promise.withResolvers<CloudList>();
        const reading = readCloudListAgain(queryClient, () => answer.promise);
        return Promise.resolve(() => {
          answer.resolve({ chats: [] });
          return reading;
        });
      },
      left: { status: "success", fetchStatus: "fetching" },
    },
    {
      refetch: "failed",
      hold: async (queryClient) => {
        await expect(
          readCloudListAgain(queryClient, () =>
            Promise.reject(new Error("offline")),
          ),
        ).rejects.toThrow("offline");
        return () =>
          readCloudListAgain(queryClient, () => Promise.resolve({ chats: [] }));
      },
      left: { status: "error", fetchStatus: "idle" },
    },
    {
      refetch: "is paused offline",
      hold: (queryClient) => {
        onlineManager.setOnline(false);
        const reading = readCloudListAgain(queryClient, () =>
          Promise.resolve({ chats: [] }),
        );
        return Promise.resolve(() => {
          onlineManager.setOnline(true);
          return reading;
        });
      },
      left: { status: "success", fetchStatus: "paused" },
    },
  ])(
    "keeps the remembered mark while an earlier visit's cloud list $refetch",
    async ({ hold, left }) => {
      openSavedTabs([[BOT_ID, SAVED_BOT_MARK]]);
      const handle = warmTask(EPIC_ID, []);
      const queryClient = new QueryClient();
      landCloudList(queryClient, []);
      const finish = await hold(queryClient);
      expect(queryClient.getQueryState(cloudListKey())).toMatchObject(left);
      const { container } = drawTab(handle, queryClient, BOT_ID);

      landChats(handle, []);
      idle();
      expectSavedLook(container, "xs");

      await act(finish);
      idle();
      expect(container.querySelector(BUBBLE)).not.toBeNull();
      expect(savedMarkOf(storedTile(BOT_ID))).toBeUndefined();
    },
  );

  it("keeps a published copy's mark when its owner's chat is on a third computer", () => {
    openTiles([tileSavedWithMark(collaboratorCopy(), SAVED_BOT_MARK)]);
    const handle = warmTask(EPIC_ID, []);
    const queryClient = new QueryClient();
    const { container } = drawTab(handle, queryClient, BOT_ID);
    const writes = watchCanvasWrites();

    landChats(handle, []);
    landCloudList(queryClient, [
      {
        ...cloudRowOwnedBy({
          taskId: EPIC_ID,
          chatId: BOT_ID,
          ownerUserId: "collaborator",
          isOwnedByViewer: false,
          ownerHostId: "host-c",
        }),
        chatKind: "bot",
      },
    ]);
    idle();

    expectSavedLook(container, "xs");
    expect(writes.count()).toBe(0);
  });

  it("forgets a published copy's mark though the viewer's own chat has its id", () => {
    openTiles([tileSavedWithMark(collaboratorCopy(), SAVED_BOT_MARK)]);
    const handle = warmTask(EPIC_ID, []);
    const queryClient = new QueryClient();
    const { container } = drawTab(handle, queryClient, BOT_ID);
    expectSavedLook(container, "xs");

    landChats(
      handle,
      markChats(MARK_HOST_ID).map((chat) => ({ ...chat, userId: VIEWER_ID })),
    );
    landCloudList(queryClient, [cloudBotRow(BOT_ID)]);
    idle();

    expect(markCounts(container)).toEqual(NO_MARK);
    expect(savedMarkOf(storedTile(BOT_ID))).toBeUndefined();
  });

  it("does not draw a bot again when the record list only confirms its row", () => {
    const handle = warmTask(EPIC_ID, botRowWearing(undefined));
    const { container, frameCount } = draw(
      handle,
      new QueryClient(),
      <TaskChatMark
        chat={{ chatId: BOT_ID, ownerUserId: null, hostId: MARK_HOST_ID }}
        className="size-3.5"
        fallback={null}
      />,
    );
    expect(markCounts(container)).toEqual(BOT_MARK);
    const before = frameCount();

    act(() => {
      handle.store.setState({ chatRecordListAuthoritative: true });
    });

    expect(frameCount()).toBe(before);
  });

  it("draws the bubble and forgets as soon as the task retracts the chat", () => {
    openSavedTabs([[BOT_ID, SAVED_BOT_MARK]]);
    const handle = warmTask(EPIC_ID, []);
    const { container } = drawTab(handle, new QueryClient(), BOT_ID);
    expectSavedLook(container, "xs");

    act(() => {
      handle.store.setState({
        chatRetractions: {
          [BOT_ID]: { [MARK_HOST_ID]: { [VIEWER_ID]: "deleted" } },
        },
      });
    });
    expect(container.querySelector(BUBBLE)).not.toBeNull();
    idle();

    expect(savedMarkOf(storedTile(BOT_ID))).toBeUndefined();
  });

  it.each([
    { whose: "another owner's", retractedOwner: VIEWER_ID, kept: true },
    { whose: "its own owner's", retractedOwner: "collaborator", kept: false },
  ])(
    "a tab that names its owner reads the retraction of $whose chat of its id",
    ({ retractedOwner, kept }) => {
      openTiles([tileSavedWithMark(collaboratorCopy(), SAVED_BOT_MARK)]);
      const handle = warmTask(EPIC_ID, []);
      const { container } = drawTab(handle, new QueryClient(), BOT_ID);
      expectSavedLook(container, "xs");

      act(() => {
        handle.store.setState({
          chatRetractions: {
            [BOT_ID]: { "host-b": { [retractedOwner]: "deleted" } },
          },
        });
      });
      idle();

      expect(markCounts(container)).toEqual(kept ? BOT_MARK : NO_MARK);
      expect(savedMarkOf(storedTile(BOT_ID)) !== undefined).toBe(kept);
    },
  );

  it("saves what several tabs learn from one landing in one canvas write", () => {
    openSavedTabs([
      [BOT_ID, undefined],
      [THREAD_ID, undefined],
      [WORKER_ID, undefined],
    ]);
    const handle = warmTask(EPIC_ID, []);
    draw(
      handle,
      new QueryClient(),
      <>
        <TabIconOf chatId={BOT_ID} />
        <TabIconOf chatId={THREAD_ID} />
        <TabIconOf chatId={WORKER_ID} />
      </>,
    );
    const writes = watchCanvasWrites();

    landChats(handle, markChats(MARK_HOST_ID));
    idle();

    expect(writes.count()).toBe(1);
    expect(savedMarkOf(storedTile(BOT_ID))).toMatchObject({
      kind: "bot",
      appearance: OWN_LOOK,
    });
    expect(savedMarkOf(storedTile(THREAD_ID))).toEqual({ kind: "thread" });
    expect(savedMarkOf(storedTile(WORKER_ID))).toEqual({ kind: "agent" });
  });
});

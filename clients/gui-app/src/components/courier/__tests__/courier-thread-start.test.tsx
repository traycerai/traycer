import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { QueryClient } from "@tanstack/react-query";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  BOT_CHAT_ID,
  EPIC_ID,
  HOST_ID,
} from "@/components/courier/__tests__/courier-bot-session-fixture";
import {
  newThreadStartQueryClient,
  threadStartHost,
  type AnsweredThread,
} from "@/components/courier/__tests__/thread-start-host-fixture";
import { CourierThreadHeader } from "@/components/courier/courier-thread-header";
import { ThreadStartProviders } from "@/components/courier/__tests__/thread-start-providers";
import type { ThreadStartTile } from "@/components/courier/thread-start-tile-context";
import { CourierThreadStart } from "@/components/courier/courier-thread-start";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { paneLayout } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import {
  summarizeTaskBots,
  writtenThreadsOnly,
} from "@/components/task-bots/task-panel/task-bots-model";
import { threadDisplayRows } from "@/components/task-bots/task-panel/thread-display-rows";
import { taskChatRows } from "@/components/task-bots/task-panel/use-task-bots";
import { __resetChatOpenExpectationsForTests } from "@/lib/chats/chat-open-expectations";

const THREAD_ID = "thread-1";
const DELETED = "Started from a deleted message";
const NEUTRAL = "Started from a message";
const PRESENT_LINE = `Started by you from a message at ${courierClockLabel(1_700_000_000_000)}`;
const OWNER_ID = "owner-1";
const ANCHOR_BLOCK_ID = "anchor-block";
const ANCHOR_AT = 1_700_000_000_000;
const SCOPE_KEY = "courier-thread-start-test-scope";
const botTileOpen = vi.hoisted(() => ({ value: false }));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostBinding: () => null,
}));
vi.mock("@/lib/host/binding-host-client", async (importOriginal) => {
  const { threadStartHostClient } =
    await import("@/components/courier/__tests__/thread-start-host-fixture");
  return {
    ...(await importOriginal<object>()),
    resolveNamedHostClient: () => threadStartHostClient,
  };
});

vi.mock("@/hooks/host/use-reactive-host-readiness", async (importOriginal) => {
  const { threadStartReadinessModule } =
    await import("@/components/courier/__tests__/thread-start-host-fixture");
  return { ...(await importOriginal<object>()), ...threadStartReadinessModule };
});

// The registry test covers real canvas tile addresses. This suite controls
// only the open-tile answer so it can exercise sighting together with access.
vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useChatHasOpenTile: () => botTileOpen.value,
}));

type WindowedSnapshotFrame = Parameters<
  ChatStreamCallbacks["onWindowedSnapshot"]
>[0];

function botReply(messageId: string, blockId: string): OpenMessage {
  return {
    role: "assistant",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Bot",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId,
        status: "completed",
        timestamp: 1,
        text: "The deploy is green.",
        providerNotice: null,
      },
    ],
    startedAt: 1,
    timestamp: 1,
    turnId: null,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

/**
 * The bot's own chat, open in this window through the real registry and
 * loaded from a windowed snapshot whose last rows are `messages`, of
 * `rowCount` rows in all.
 */
function openBotChatSession(input: {
  readonly rowCount: number;
  readonly messages: ReadonlyArray<OpenMessage>;
}): void {
  const wired: { callbacks: ChatStreamCallbacks | null } = { callbacks: null };
  __getChatSessionRegistryForTests().acquire(
    {
      epicId: EPIC_ID,
      chatId: BOT_CHAT_ID,
      hostId: HOST_ID,
      scopeKey: SCOPE_KEY,
    },
    (epicId, chatId) =>
      createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: HOST_ID,
        epicId,
        chatId,
        userId: null,
        streamClientFactory: (_epicId, _chatId, callbacks) => {
          wired.callbacks = callbacks;
          return {
            sendAction: () => undefined,
            close: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
          };
        },
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
      }),
  );
  const callbacks = wired.callbacks;
  if (callbacks === null) throw new Error("chat stream callbacks not wired");
  const firstTailOrdinal = input.rowCount - input.messages.length;
  const frame: WindowedSnapshotFrame = {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: BOT_CHAT_ID,
    snapshot: {
      chat: {
        id: BOT_CHAT_ID,
        parentId: null,
        userId: "owner-1",
        hostId: HOST_ID,
        title: "Deploy bot",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: "owner-1", canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      pendingRequests: [],
      transcriptEpoch: 0,
      rowCount: input.rowCount,
      indexRevision: null,
      tail: {
        fromOrdinal: firstTailOrdinal,
        rowIds: input.messages.map((_message, index) => `row-${index}`),
        messages: [...input.messages],
        events: [],
      },
      derived: {
        latestAssistantUsage: null,
        pinnedTodo: null,
        pinnedTaskTodoItems: [],
        latestForkableAssistantMessageId: null,
        restorableSetupInterruption: null,
        interviewAnswerability: [],
        latestAssistantAuthFailureTurnKey: null,
        setupCardWindows: [],
      },
    },
  };
  act(() => {
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(frame);
  });
}

const LIVE_TILE: ThreadStartTile = {
  live: true,
  owner: { hostId: HOST_ID, userId: OWNER_ID },
  sessionHostId: HOST_ID,
  instanceId: "thread-start-tile",
};
const OTHER_HOST = "host-other";
const OLD_HEAD = "a".repeat(64);
const NEW_HEAD = "b".repeat(64);

interface ThreadSetup {
  /** The thread records in the task; each starts from the anchor unless `null`. */
  readonly threadIds: ReadonlyArray<string>;
  readonly anchorMessageId: string | null;
  readonly origins?: Readonly<Record<string, string>>;
  readonly archived?: ReadonlyArray<string>;
  readonly unwritten?: ReadonlyArray<string>;
  readonly titles?: Readonly<Record<string, string>>;
  /** The bot's record: `null` leaves it out of the task, as a hidden one is. */
  readonly bot: {
    readonly hostId: string | null;
    readonly userId: string | null;
  } | null;
}

const DEFAULT_SETUP: ThreadSetup = {
  threadIds: [THREAD_ID],
  anchorMessageId: ANCHOR_BLOCK_ID,
  bot: { hostId: HOST_ID, userId: OWNER_ID },
};

/** A task holding the bot and its threads, in the real registry. */
function warmThreads(setup: ThreadSetup): OpenEpicStoreHandle {
  warmEpic(EPIC_ID, [
    ...(setup.bot === null
      ? []
      : [
          chatProjection(BOT_CHAT_ID, {
            title: "Deploy bot",
            userId: setup.bot.userId,
            hostId: setup.bot.hostId,
            chatKind: "bot",
            updatedAt: 10,
          }),
        ]),
    ...setup.threadIds.map((id) =>
      chatProjection(id, {
        title: setup.titles?.[id] ?? "Thread",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "thread",
        threadOf: BOT_CHAT_ID,
        createdAt: ANCHOR_AT,
        originThreadId: setup.origins?.[id] ?? null,
        archivedAt: setup.archived?.includes(id) ? ANCHOR_AT : null,
        firstMessageAt: setup.unwritten?.includes(id) ? null : 1,
        ...(setup.anchorMessageId === null
          ? {}
          : { anchorMessageId: setup.anchorMessageId, anchorAt: ANCHOR_AT }),
      }),
    ),
  ]);
  const session = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (session === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(session, HOST_ID);
  return session;
}

/** Moves the bot's publication head in the record table, leaving its record as it was. */
function publishBotHead(
  session: OpenEpicStoreHandle,
  headSha256: string,
  publishedAt: number,
): void {
  act(() => {
    session.store.setState({
      chatRecordHeads: {
        [chatRecordKey(OWNER_ID, HOST_ID, BOT_CHAT_ID)]: {
          headSha256,
          throughRecordSeq: 1,
          publishedAt,
        },
      },
    });
  });
}

/**
 * One tile's header and opening line for each of `threadIds`, under `queryClient`,
 * as a chat tile draws them. The opening line is told apart from the header
 * by its own test id.
 */
function tilesTree(
  queryClient: QueryClient,
  session: OpenEpicStoreHandle,
  threadIds: ReadonlyArray<string>,
  tile: ThreadStartTile,
): ReactNode {
  return tilesTreeWithVisibility({
    queryClient,
    session,
    threadIds,
    tile,
    visible: true,
  });
}

function tilesTreeWithVisibility(input: {
  readonly queryClient: QueryClient;
  readonly session: OpenEpicStoreHandle;
  readonly threadIds: ReadonlyArray<string>;
  readonly tile: ThreadStartTile;
  readonly visible: boolean;
}): ReactNode {
  return (
    <EpicSessionContext value={input.session}>
      {input.threadIds.map((id) => (
        <ThreadStartProviders
          key={id}
          queryClient={input.queryClient}
          taskId={EPIC_ID}
          chatId={id}
          tile={input.tile}
          visible={input.visible}
        >
          <div data-testid={`tile-${id}`}>
            <CourierThreadHeader
              taskId={EPIC_ID}
              chatId={id}
              sessionHostId={HOST_ID}
              owner={input.tile.owner}
              instanceId={`tile-${id}`}
            />
            <div data-testid={`opening-${id}`}>
              <CourierThreadStart
                taskId={EPIC_ID}
                chatId={id}
                sessionHostId={HOST_ID}
                hasMessages
                tile={input.tile}
              />
            </div>
          </div>
        </ThreadStartProviders>
      ))}
    </EpicSessionContext>
  );
}

function mountTiles(
  session: OpenEpicStoreHandle,
  threadIds: ReadonlyArray<string>,
  tile: ThreadStartTile,
): void {
  render(tilesTree(newThreadStartQueryClient(), session, threadIds, tile));
}

function openTaskCanvas(): string {
  return useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
}

function canvasFor(tabId: string) {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected task canvas");
  return canvas;
}

function threadTile(
  id: string,
  hostId: string,
  ownerUserId: string,
  instanceId: string,
): EpicCanvasTileRef {
  return {
    id,
    instanceId,
    type: "chat",
    name: "Thread",
    hostId,
    ownerUserId,
  };
}

function openingTree(
  session: OpenEpicStoreHandle,
  chatId: string,
  tile: ThreadStartTile | null,
): ReactNode {
  return (
    <EpicSessionContext value={session}>
      <ThreadStartProviders
        queryClient={newThreadStartQueryClient()}
        taskId={EPIC_ID}
        chatId={chatId}
        tile={LIVE_TILE}
        visible
      >
        <CourierThreadStart
          taskId={EPIC_ID}
          chatId={chatId}
          sessionHostId={HOST_ID}
          hasMessages
          tile={tile}
        />
      </ThreadStartProviders>
    </EpicSessionContext>
  );
}

function renderOpening(
  session: OpenEpicStoreHandle,
  chatId: string,
  tile: ThreadStartTile | null,
): RenderResult {
  return render(openingTree(session, chatId, tile));
}

function baselineOpeningMarkup(): string {
  const mark = renderToStaticMarkup(<ThreadMark className="size-5" />);
  return `<div class="mx-auto w-full max-w-3xl px-4 pt-6 pb-4"><div class="flex flex-col items-start gap-1.5 border-b border-input pb-3.5"><span class="flex size-12 items-center justify-center rounded-full bg-foreground/6 text-muted-foreground">${mark}</span><h2 class="m-0 mt-1.5 text-title-md font-bold text-foreground">Rollback steps</h2><p class="m-0 text-ui-sm text-muted-foreground">Started by <b class="font-semibold text-foreground/80">you</b> at ${courierClockLabel(1_700_000_100_000)}</p></div></div>`;
}

/** Notes whether the deletion is drawn anywhere from now on, at any moment. */
function watchForDeleted(): { shown(): boolean; stop(): void } {
  let drawn = document.body.textContent.includes(DELETED);
  const observer = new MutationObserver(() => {
    if (document.body.textContent.includes(DELETED)) drawn = true;
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  return { shown: () => drawn, stop: () => observer.disconnect() };
}

function mountThread(
  setup: ThreadSetup,
  tile: ThreadStartTile,
): OpenEpicStoreHandle {
  const session = warmThreads(setup);
  mountTiles(session, setup.threadIds, tile);
  return session;
}

/** The thread's start before it holds a message, over the same task. */
function renderEmptyThreadStart(): void {
  const session = warmThreads({
    ...DEFAULT_SETUP,
    anchorMessageId: null,
  });
  render(
    <EpicSessionContext value={session}>
      <ThreadStartProviders
        queryClient={newThreadStartQueryClient()}
        taskId={EPIC_ID}
        chatId={THREAD_ID}
        tile={LIVE_TILE}
        visible
      >
        <CourierThreadStart
          taskId={EPIC_ID}
          chatId={THREAD_ID}
          sessionHostId={HOST_ID}
          hasMessages={false}
          tile={LIVE_TILE}
        />
      </ThreadStartProviders>
    </EpicSessionContext>,
  );
}

function opening(id: string): HTMLElement {
  return screen.getByTestId(`opening-${id}`);
}

function header(id: string): HTMLElement {
  return within(screen.getByTestId(`tile-${id}`)).getByTestId(
    "courier-thread-header",
  );
}

/** The opening line's words, as drawn. */
function openingLine(id: string): string | null {
  return within(opening(id)).getByText(/^Started /).textContent;
}

function headerHasNote(id: string): boolean {
  return within(header(id)).queryByText(DELETED) !== null;
}

/** Waits for `count` requests to have been sent, and for every reply to be drawn. */
async function repliesDrawn(count: number): Promise<void> {
  await vi.waitFor(() => {
    expect(threadStartHost.requests).toHaveLength(count);
  });
  await act(async () => {
    await Promise.all(threadStartHost.replies);
  });
}

const THREAD: AnsweredThread = { chatId: THREAD_ID, ownerUserId: OWNER_ID };

afterEach(() => {
  cleanup();
  botTileOpen.value = false;
  __getChatSessionRegistryForTests().disposeAll();
  coolAllEpics();
  __resetChatOpenExpectationsForTests();
});

beforeEach(() => {
  botTileOpen.value = false;
  threadStartHost.reset();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("how a thread's opening line and header say it started", () => {
  it("keeps main's opening markup for direct and vanished-source threads, with and without a tile", () => {
    warmEpic(EPIC_ID, [
      chatProjection("bot-1", {
        title: "Release helper",
        chatKind: "bot",
        hostId: HOST_ID,
        userId: OWNER_ID,
        createdAt: 1_700_000_000_000,
      }),
      chatProjection("thread-1", {
        title: "Rollback steps",
        chatKind: "thread",
        threadOf: "bot-1",
        parentId: "bot-1",
        hostId: HOST_ID,
        userId: OWNER_ID,
        createdAt: 1_700_000_100_000,
        originThreadId: null,
      }),
    ]);
    const session = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (session === null) throw new Error("expected the task session");
    handleHostIds.set(session, HOST_ID);
    const expected = baselineOpeningMarkup();
    const view = renderOpening(session, "thread-1", LIVE_TILE);
    expect(view.container.innerHTML).toBe(expected);

    act(() => {
      session.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            "thread-1": {
              ...state.chats.byId["thread-1"],
              originThreadId: "thread-gone",
            },
          },
        },
      }));
    });
    expect(view.container.innerHTML).toBe(expected);

    act(() => {
      session.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            "thread-1": {
              ...state.chats.byId["thread-1"],
              originThreadId: null,
            },
          },
        },
      }));
    });
    view.rerender(openingTree(session, "thread-1", null));
    expect(view.container.innerHTML).toBe(expected);

    act(() => {
      session.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            "thread-1": {
              ...state.chats.byId["thread-1"],
              originThreadId: "thread-gone",
            },
          },
        },
      }));
    });
    expect(view.container.innerHTML).toBe(expected);
  });

  it("renders a resolved path as an ordered sibling navigation", () => {
    const session = warmThreads({
      threadIds: ["ancestor", THREAD_ID],
      anchorMessageId: null,
      bot: { hostId: HOST_ID, userId: OWNER_ID },
      origins: { [THREAD_ID]: "ancestor" },
    });
    mountTiles(session, [THREAD_ID], LIVE_TILE);

    const container = opening(THREAD_ID);
    const paragraph = within(container)
      .getByText(/Started by/)
      .closest("p");
    const navigation = within(container).getByRole("navigation", {
      name: "Started from",
    });
    expect(paragraph?.nextElementSibling).toBe(navigation);
    expect(paragraph?.textContent).toContain(", from");
    expect(
      within(navigation)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Open bot Deploy bot", "Open thread Thread"]);
  });

  it("renders an archived ancestor as muted text with its accessible status", () => {
    const session = warmThreads({
      threadIds: ["ancestor", THREAD_ID],
      anchorMessageId: null,
      bot: { hostId: HOST_ID, userId: OWNER_ID },
      origins: { [THREAD_ID]: "ancestor" },
      archived: ["ancestor"],
    });
    mountTiles(session, [THREAD_ID], LIVE_TILE);

    const navigation = within(opening(THREAD_ID)).getByRole("navigation", {
      name: "Started from",
    });
    const archivedName = within(navigation).getByText("Thread", {
      exact: true,
    });
    expect(archivedName.parentElement?.textContent).toContain(", archived");
    expect(within(navigation).getAllByRole("button")).toHaveLength(1);
  });

  it("does not add a path to an anchored nested thread", () => {
    const session = warmThreads({
      threadIds: ["ancestor", THREAD_ID],
      anchorMessageId: ANCHOR_BLOCK_ID,
      bot: { hostId: HOST_ID, userId: OWNER_ID },
      origins: { [THREAD_ID]: "ancestor" },
    });
    mountTiles(session, [THREAD_ID], LIVE_TILE);
    expect(
      within(opening(THREAD_ID)).queryByRole("navigation", {
        name: "Started from",
      }),
    ).toBeNull();
  });

  it("opens the bot line in the task's bots pane", () => {
    const session = warmThreads({
      threadIds: ["ancestor", THREAD_ID],
      anchorMessageId: null,
      bot: { hostId: HOST_ID, userId: OWNER_ID },
      origins: { [THREAD_ID]: "ancestor" },
    });
    const tabId = openTaskCanvas();
    mountTiles(session, [THREAD_ID], LIVE_TILE);

    fireEvent.click(
      within(opening(THREAD_ID)).getByRole("button", {
        name: "Open bot Deploy bot",
      }),
    );

    expect(paneLayout(canvasFor(tabId))).toEqual([
      { role: "bots", tabs: [BOT_CHAT_ID] },
    ]);
  });

  it("opens a thread line with its projected host in the side pane", () => {
    const session = warmThreads({
      threadIds: ["ancestor", THREAD_ID],
      anchorMessageId: null,
      bot: { hostId: HOST_ID, userId: OWNER_ID },
      origins: { [THREAD_ID]: "ancestor" },
    });
    const tabId = openTaskCanvas();
    mountTiles(session, [THREAD_ID], LIVE_TILE);

    fireEvent.click(
      within(opening(THREAD_ID)).getByRole("button", {
        name: "Open thread Thread",
      }),
    );

    const canvas = canvasFor(tabId);
    expect(paneLayout(canvas)).toEqual([
      { role: "threads", tabs: ["ancestor"] },
    ]);
    expect(
      Object.values(canvas.tilesByInstanceId).some(
        (tile) => tile?.id === "ancestor" && tile.hostId === HOST_ID,
      ),
    ).toBe(true);
  });

  it("keeps the list's archived split while the path names its archived ancestor", () => {
    const session = warmThreads({
      threadIds: ["ancestor", THREAD_ID],
      anchorMessageId: null,
      bot: { hostId: HOST_ID, userId: OWNER_ID },
      origins: { [THREAD_ID]: "ancestor" },
      archived: ["ancestor"],
    });
    const state = session.store.getState();
    const rows = taskChatRows(state.chats, state.chatRecordStarters);
    const bots = writtenThreadsOnly(
      summarizeTaskBots({
        chats: rows,
        census: taskChatCensus(state),
        activity: EMPTY_EPIC_AGENT_ACTIVITY,
        needsYou: new Map(),
        failures: new Map(),
      }),
    );
    const displayed = threadDisplayRows(bots[0].threads);
    expect(
      displayed.map(({ thread, depth }) => ({ id: thread.chat.id, depth })),
    ).toEqual([{ id: THREAD_ID, depth: 1 }]);

    mountTiles(session, [THREAD_ID], LIVE_TILE);
    const nav = within(opening(THREAD_ID)).getByRole("navigation", {
      name: "Started from",
    });
    expect(
      within(nav)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Open bot Deploy bot"]);
    expect(
      within(nav).getByText("Thread", { exact: true }).parentElement
        ?.textContent,
    ).toContain(", archived");
  });

  it("omits a known-unwritten ancestor from a path read from live task rows", () => {
    const session = warmThreads({
      threadIds: ["unwritten", "written", "deepest"],
      anchorMessageId: null,
      bot: { hostId: HOST_ID, userId: OWNER_ID },
      origins: { written: "unwritten", deepest: "written" },
      unwritten: ["unwritten"],
    });
    mountTiles(session, ["deepest"], LIVE_TILE);

    const nav = within(opening("deepest")).getByRole("navigation", {
      name: "Started from",
    });
    expect(
      within(nav)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Open bot Deploy bot", "Open thread Thread"]);
  });

  it("does not draw a path for a teammate copy or a published copy without an owner", () => {
    const session = warmThreads({
      threadIds: ["ancestor", THREAD_ID],
      anchorMessageId: null,
      bot: { hostId: HOST_ID, userId: OWNER_ID },
      origins: { [THREAD_ID]: "ancestor" },
    });
    const view = render(
      tilesTree(newThreadStartQueryClient(), session, [THREAD_ID], {
        ...LIVE_TILE,
        owner: { hostId: HOST_ID, userId: "teammate" },
      }),
    );
    expect(
      within(opening(THREAD_ID)).queryByRole("navigation", {
        name: "Started from",
      }),
    ).toBeNull();

    view.unmount();
    mountTiles(session, [THREAD_ID], {
      ...LIVE_TILE,
      live: false,
      owner: { hostId: HOST_ID, userId: null },
    });
    expect(
      within(opening(THREAD_ID)).queryByRole("navigation", {
        name: "Started from",
      }),
    ).toBeNull();
  });

  it("does not draw a path without a projected thread", () => {
    const session = warmThreads({
      threadIds: ["ancestor", THREAD_ID],
      anchorMessageId: null,
      bot: { hostId: HOST_ID, userId: OWNER_ID },
      origins: { [THREAD_ID]: "ancestor" },
    });
    const view = render(
      tilesTree(
        newThreadStartQueryClient(),
        session,
        ["cloud-only"],
        LIVE_TILE,
      ),
    );
    expect(opening("cloud-only").childElementCount).toBe(0);
    view.unmount();
  });

  it.each([
    { kind: "host", hostId: OTHER_HOST, userId: OWNER_ID },
    { kind: "owner", hostId: HOST_ID, userId: "other-owner" },
  ])("handles a same-id $kind twin according to its address", (twin) => {
    const session = warmThreads({
      threadIds: ["ancestor", THREAD_ID],
      anchorMessageId: null,
      bot: { hostId: HOST_ID, userId: OWNER_ID },
      origins: { [THREAD_ID]: "ancestor" },
    });
    const tabId = openTaskCanvas();
    const twinTile = threadTile("ancestor", twin.hostId, twin.userId, "twin");
    useEpicCanvasStore.getState().openSidePaneTileInTab(tabId, twinTile);
    const before = canvasFor(tabId);
    const beforeInstances = Object.keys(before.tilesByInstanceId).sort();
    const beforeActive = collectPanes(before.root).map(
      (pane) => pane.activeTabId,
    );
    mountTiles(session, [THREAD_ID], LIVE_TILE);

    fireEvent.click(
      within(opening(THREAD_ID)).getByRole("button", {
        name: "Open thread Thread",
      }),
    );

    const after = canvasFor(tabId);
    if (twin.kind === "owner") {
      expect(Object.keys(after.tilesByInstanceId).sort()).toEqual(
        beforeInstances,
      );
      expect(collectPanes(after.root).map((pane) => pane.activeTabId)).toEqual(
        beforeActive,
      );
      return;
    }
    const matches = Object.values(after.tilesByInstanceId).filter(
      (tile) => tile?.id === "ancestor" && tile.hostId === HOST_ID,
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]?.instanceId).not.toBe("twin");
    expect(after.tilesByInstanceId.twin?.hostId).toBe(OTHER_HOST);
  });

  it.each(["another owner", "another host", "removed"] as const)(
    "does not open an ancestor changed to %s between render and press",
    (change) => {
      const session = warmThreads({
        threadIds: ["ancestor", THREAD_ID],
        anchorMessageId: null,
        bot: { hostId: HOST_ID, userId: OWNER_ID },
        origins: { [THREAD_ID]: "ancestor" },
      });
      const tabId = openTaskCanvas();
      mountTiles(session, [THREAD_ID], LIVE_TILE);
      const staleLine = within(opening(THREAD_ID)).getByRole("button", {
        name: "Open thread Thread",
      });

      act(() => {
        session.store.setState((state) => {
          const byId = { ...state.chats.byId };
          if (change === "removed") {
            delete byId.ancestor;
          } else {
            byId.ancestor = {
              ...byId.ancestor,
              hostId: change === "another host" ? OTHER_HOST : HOST_ID,
              userId: change === "another owner" ? "other-owner" : OWNER_ID,
            };
          }
          return {
            chats: {
              allIds: state.chats.allIds.filter(
                (id) => change !== "removed" || id !== "ancestor",
              ),
              byId,
            },
          };
        });
      });
      fireEvent.click(staleLine);

      expect(
        Object.values(canvasFor(tabId).tilesByInstanceId).filter(
          (tile) => tile?.id === "ancestor",
        ),
      ).toHaveLength(0);
    },
  );

  it("says deleted in both when the thread's computer says removed, from one request", async () => {
    threadStartHost.answerWith(THREAD, "removed");
    mountThread(DEFAULT_SETUP, LIVE_TILE);

    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(DELETED);
    });
    expect(headerHasNote(THREAD_ID)).toBe(true);
    expect(threadStartHost.requests).toEqual([
      {
        method: "epic.readThreadStarts",
        params: {
          epicId: EPIC_ID,
          threads: [{ chatId: THREAD_ID, ownerUserId: OWNER_ID }],
        },
      },
    ]);
  });

  it("keeps saying from a message, with its time, and no note, when the computer says present", async () => {
    threadStartHost.answerWith(THREAD, "present");
    mountThread(DEFAULT_SETUP, LIVE_TILE);

    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(PRESENT_LINE);
    });
    expect(headerHasNote(THREAD_ID)).toBe(false);
  });

  it.each(["unknown", "refuse"] as const)(
    "claims nothing when the computer answers %s",
    async (answer) => {
      threadStartHost.answerWith(THREAD, answer);
      mountThread(DEFAULT_SETUP, LIVE_TILE);

      await repliesDrawn(1);
      expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
      expect(headerHasNote(THREAD_ID)).toBe(false);
    },
  );

  it("uses the neutral opening line when an older host cannot answer", async () => {
    threadStartHost.answerWith(THREAD, "E_HOST_UNSUPPORTED");
    mountThread(DEFAULT_SETUP, LIVE_TILE);

    await repliesDrawn(1);
    expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
    expect(headerHasNote(THREAD_ID)).toBe(false);
  });

  it("does not count a warm bot chat session as an open tile", async () => {
    threadStartHost.answerWith(THREAD, "removed");
    openBotChatSession({
      rowCount: 1,
      messages: [botReply("reply", ANCHOR_BLOCK_ID)],
    });
    mountThread(DEFAULT_SETUP, LIVE_TILE);

    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(DELETED);
    });
    expect(headerHasNote(THREAD_ID)).toBe(true);
    expect(threadStartHost.requests).toHaveLength(1);
  });

  it("shows a sighted anchor while its bot tile is open, even on an older host", () => {
    threadStartHost.answerWith(THREAD, "E_HOST_UNSUPPORTED");
    openBotChatSession({
      rowCount: 1,
      messages: [botReply("reply", ANCHOR_BLOCK_ID)],
    });
    botTileOpen.value = true;
    mountThread(DEFAULT_SETUP, LIVE_TILE);

    expect(openingLine(THREAD_ID)).toBe(PRESENT_LINE);
    expect(headerHasNote(THREAD_ID)).toBe(false);
    expect(threadStartHost.requests).toEqual([]);
  });

  it("stops showing a sighting after access is lost", () => {
    threadStartHost.answerWith(THREAD, "E_HOST_UNSUPPORTED");
    openBotChatSession({
      rowCount: 1,
      messages: [botReply("reply", ANCHOR_BLOCK_ID)],
    });
    botTileOpen.value = true;
    const session = mountThread(DEFAULT_SETUP, LIVE_TILE);
    expect(openingLine(THREAD_ID)).toBe(PRESENT_LINE);

    act(() => {
      session.store.setState({ accessLost: true, permissionRole: null });
    });
    expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
    expect(headerHasNote(THREAD_ID)).toBe(false);
  });

  it("stops showing a sighting after the bot tile closes while its session stays warm", async () => {
    threadStartHost.answerWith(THREAD, "E_HOST_UNSUPPORTED");
    openBotChatSession({
      rowCount: 1,
      messages: [botReply("reply", ANCHOR_BLOCK_ID)],
    });
    botTileOpen.value = true;
    const session = warmThreads(DEFAULT_SETUP);
    const queryClient = newThreadStartQueryClient();
    const view = render(
      tilesTree(queryClient, session, [THREAD_ID], LIVE_TILE),
    );
    expect(openingLine(THREAD_ID)).toBe(PRESENT_LINE);

    botTileOpen.value = false;
    view.rerender(tilesTree(queryClient, session, [THREAD_ID], LIVE_TILE));
    expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
    expect(headerHasNote(THREAD_ID)).toBe(false);
    await repliesDrawn(1);
    expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
    expect(
      __getChatSessionRegistryForTests().peek(EPIC_ID, BOT_CHAT_ID, HOST_ID),
    ).not.toBeNull();
  });

  it("says when a fresh thread started, even with the bot's chat open and whole", () => {
    openBotChatSession({
      rowCount: 1,
      messages: [botReply("other", "other-block")],
    });
    mountThread({ ...DEFAULT_SETUP, anchorMessageId: null }, LIVE_TILE);

    expect(openingLine(THREAD_ID)).toBe(
      `Started by you at ${courierClockLabel(ANCHOR_AT)}`,
    );
    expect(threadStartHost.requests).toEqual([]);
  });
});

describe("the answer a thread's computer gives for the pair it was asked", () => {
  it("picks the pair's own answer when two owners share a chat id", async () => {
    threadStartHost.answerThreads([
      { chatId: THREAD_ID, ownerUserId: "owner-2", start: "present" },
      { chatId: THREAD_ID, ownerUserId: OWNER_ID, start: "removed" },
    ]);
    mountThread(DEFAULT_SETUP, LIVE_TILE);

    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(DELETED);
    });
  });

  it("claims nothing when the answer lacks the pair", async () => {
    threadStartHost.answerThreads([
      { chatId: THREAD_ID, ownerUserId: "owner-2", start: "removed" },
    ]);
    mountThread(DEFAULT_SETUP, LIVE_TILE);

    await repliesDrawn(1);
    expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
    expect(headerHasNote(THREAD_ID)).toBe(false);
  });

  it("claims nothing when the answer holds the pair twice", async () => {
    threadStartHost.answerThreads([
      { chatId: THREAD_ID, ownerUserId: OWNER_ID, start: "removed" },
      { chatId: THREAD_ID, ownerUserId: OWNER_ID, start: "removed" },
    ]);
    mountThread(DEFAULT_SETUP, LIVE_TILE);

    await repliesDrawn(1);
    expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
    expect(headerHasNote(THREAD_ID)).toBe(false);
  });
});

describe("a thread's start as the bot's chat moves", () => {
  it("reads again when the bot's head advances with its updated time unchanged", async () => {
    threadStartHost.answerWith(THREAD, "removed");
    const session = warmThreads(DEFAULT_SETUP);
    publishBotHead(session, OLD_HEAD, 1000);
    mountTiles(session, [THREAD_ID], LIVE_TILE);
    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(DELETED);
    });
    expect(threadStartHost.requests).toHaveLength(1);

    threadStartHost.answerWith(THREAD, "present");
    publishBotHead(session, NEW_HEAD, 2000);

    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(PRESENT_LINE);
    });
    expect(threadStartHost.requests).toHaveLength(2);
    expect(headerHasNote(THREAD_ID)).toBe(false);
  });

  it("keeps the host answer when a warm bot chat session closes", async () => {
    threadStartHost.answerWith(THREAD, "removed");
    mountThread(DEFAULT_SETUP, LIVE_TILE);
    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(DELETED);
    });

    openBotChatSession({
      rowCount: 1,
      messages: [botReply("reply", ANCHOR_BLOCK_ID)],
    });
    expect(openingLine(THREAD_ID)).toBe(DELETED);

    threadStartHost.answerWith(THREAD, "present");
    act(() => {
      __getChatSessionRegistryForTests().disposeAll();
    });
    expect(openingLine(THREAD_ID)).toBe(DELETED);
    expect(headerHasNote(THREAD_ID)).toBe(true);
    expect(threadStartHost.requests).toHaveLength(1);
  });
});

describe("a thread's start when the computer cannot be asked", () => {
  it("ignores a reply that lands after the endpoint was lost, and asks again on recovery", async () => {
    threadStartHost.answerWith(THREAD, "removed");
    threadStartHost.holding = true;
    mountThread(DEFAULT_SETUP, LIVE_TILE);
    await vi.waitFor(() => {
      expect(threadStartHost.requests).toHaveLength(1);
    });

    act(() => {
      threadStartHost.setEndpoint(false);
    });
    await act(async () => {
      threadStartHost.releaseHeld();
      await Promise.all(threadStartHost.replies);
    });
    expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
    expect(headerHasNote(THREAD_ID)).toBe(false);

    threadStartHost.holding = false;
    threadStartHost.answerWith(THREAD, "present");
    act(() => {
      threadStartHost.setEndpoint(true);
    });
    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(PRESENT_LINE);
    });
    expect(threadStartHost.requests).toHaveLength(2);
  });

  it("ignores a reply that lands after access was lost, and asks again on recovery", async () => {
    threadStartHost.answerWith(THREAD, "removed");
    threadStartHost.holding = true;
    const session = mountThread(DEFAULT_SETUP, LIVE_TILE);
    await vi.waitFor(() => {
      expect(threadStartHost.requests).toHaveLength(1);
    });

    act(() => {
      session.store.setState({ accessLost: true, permissionRole: null });
    });
    await act(async () => {
      threadStartHost.releaseHeld();
      await Promise.all(threadStartHost.replies);
    });
    expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
    expect(headerHasNote(THREAD_ID)).toBe(false);

    threadStartHost.holding = false;
    threadStartHost.answerWith(THREAD, "present");
    act(() => {
      session.store.setState({ accessLost: false, permissionRole: "editor" });
    });
    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(PRESENT_LINE);
    });
    expect(threadStartHost.requests).toHaveLength(2);
  });

  it("asks nothing and claims nothing for a published copy", () => {
    threadStartHost.answerWith(THREAD, "removed");
    mountThread(DEFAULT_SETUP, { ...LIVE_TILE, live: false });

    expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
    expect(headerHasNote(THREAD_ID)).toBe(false);
    expect(threadStartHost.requests).toEqual([]);
  });
});

describe("whose bot a thread's start is asked of", () => {
  it.each([
    ["another computer's", { hostId: OTHER_HOST, userId: OWNER_ID }],
    ["another person's", { hostId: HOST_ID, userId: "owner-2" }],
    [
      "another computer's (owner omitted)",
      { hostId: OTHER_HOST, userId: null },
    ],
    [
      "another person's (computer omitted)",
      { hostId: null, userId: "owner-2" },
    ],
  ])("asks nothing and claims nothing over %s bot record", (_name, bot) => {
    threadStartHost.answerWith(THREAD, "removed");
    mountThread({ ...DEFAULT_SETUP, bot }, LIVE_TILE);

    expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
    expect(headerHasNote(THREAD_ID)).toBe(false);
    expect(threadStartHost.requests).toEqual([]);
  });

  it("still answers when this window holds no record of the bot", async () => {
    threadStartHost.answerWith(THREAD, "removed");
    mountThread({ ...DEFAULT_SETUP, bot: null }, LIVE_TILE);

    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(DELETED);
    });
    expect(headerHasNote(THREAD_ID)).toBe(true);
  });

  it("still answers when the bot record names this computer and omits its owner", async () => {
    threadStartHost.answerWith(THREAD, "removed");
    mountThread(
      { ...DEFAULT_SETUP, bot: { hostId: HOST_ID, userId: null } },
      LIVE_TILE,
    );

    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(DELETED);
    });
    expect(headerHasNote(THREAD_ID)).toBe(true);
    expect(threadStartHost.requests).toHaveLength(1);
  });
});

describe("a deleted answer never returns on its own", () => {
  async function showDeleted(
    queryClient: QueryClient,
    tile: ThreadStartTile,
  ): Promise<{
    readonly session: OpenEpicStoreHandle;
    readonly view: RenderResult;
  }> {
    threadStartHost.answerWith(THREAD, "removed");
    const session = warmThreads(DEFAULT_SETUP);
    const view = render(tilesTree(queryClient, session, [THREAD_ID], tile));
    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(DELETED);
    });
    return { session, view };
  }

  it("uses the host's answer after the row returns, despite a warm bot chat", async () => {
    await showDeleted(newThreadStartQueryClient(), LIVE_TILE);
    act(() => {
      threadStartHost.setRow(false);
    });
    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
    });

    openBotChatSession({
      rowCount: 1,
      messages: [botReply("reply", ANCHOR_BLOCK_ID)],
    });
    const watch = watchForDeleted();
    threadStartHost.answerWith(THREAD, "present");
    act(() => {
      threadStartHost.setRow(true);
    });
    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(PRESENT_LINE);
    });
    act(() => {
      __getChatSessionRegistryForTests().disposeAll();
    });
    expect(openingLine(THREAD_ID)).toBe(PRESENT_LINE);
    expect(threadStartHost.requests).toHaveLength(2);
    expect(headerHasNote(THREAD_ID)).toBe(false);
    expect(watch.shown()).toBe(false);
    watch.stop();
  });

  it("does not come back when the thread returns from a published copy", async () => {
    const queryClient = newThreadStartQueryClient();
    const { session, view } = await showDeleted(queryClient, LIVE_TILE);
    threadStartHost.answerWith(THREAD, "present");
    view.rerender(
      tilesTree(queryClient, session, [THREAD_ID], {
        ...LIVE_TILE,
        live: false,
      }),
    );
    expect(openingLine(THREAD_ID)).toBe(NEUTRAL);

    const watch = watchForDeleted();
    view.rerender(tilesTree(queryClient, session, [THREAD_ID], LIVE_TILE));

    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(PRESENT_LINE);
    });
    expect(threadStartHost.requests).toHaveLength(2);
    expect(headerHasNote(THREAD_ID)).toBe(false);
    expect(watch.shown()).toBe(false);
    watch.stop();
  });

  it("does not come back when the tile is mounted again", async () => {
    const queryClient = newThreadStartQueryClient();
    const { session, view } = await showDeleted(queryClient, LIVE_TILE);
    threadStartHost.answerWith(THREAD, "present");
    view.unmount();

    const watch = watchForDeleted();
    render(tilesTree(queryClient, session, [THREAD_ID], LIVE_TILE));

    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(PRESENT_LINE);
    });
    expect(threadStartHost.requests).toHaveLength(2);
    expect(headerHasNote(THREAD_ID)).toBe(false);
    expect(watch.shown()).toBe(false);
    watch.stop();
  });
});

describe("another person's answer is never shown to the next viewer", () => {
  it.each(["removed", "present"] as const)(
    "does not show a %s read for the first viewer to the second, whose own read is still out",
    async (first) => {
      const queryClient = newThreadStartQueryClient();
      threadStartHost.answerWith(THREAD, first);
      const session = warmThreads(DEFAULT_SETUP);
      const view = render(
        tilesTree(queryClient, session, [THREAD_ID], LIVE_TILE),
      );
      await vi.waitFor(() => {
        expect(openingLine(THREAD_ID)).toBe(
          first === "removed" ? DELETED : PRESENT_LINE,
        );
      });

      view.unmount();
      act(() => {
        __getChatSessionRegistryForTests().disposeAll();
      });
      coolAllEpics();
      createHostQueryInvalidator(queryClient).invalidateHostScope(
        "fixture-host",
        { refetchActive: false },
      );
      await vi.waitFor(() => {
        expect(
          queryClient
            .getQueryCache()
            .findAll()
            .every((query) => query.state.isInvalidated),
        ).toBe(true);
      });

      threadStartHost.setViewer("viewer-2");
      threadStartHost.answerWith(THREAD, "unknown");
      threadStartHost.holding = true;
      const second = warmThreads(DEFAULT_SETUP);
      const watch = watchForDeleted();
      render(tilesTree(queryClient, second, [THREAD_ID], LIVE_TILE));
      await vi.waitFor(() => {
        expect(threadStartHost.requests).toHaveLength(2);
      });

      expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
      expect(headerHasNote(THREAD_ID)).toBe(false);
      await act(async () => {
        threadStartHost.releaseHeld();
        await Promise.all(threadStartHost.replies);
      });
      expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
      expect(watch.shown()).toBe(false);
      watch.stop();
    },
  );
});

describe("a failed new read never leaves the old deletion standing", () => {
  it.each(["FORBIDDEN", "E_HOST_UNSUPPORTED"] as const)(
    "shows neither notice when a read on focus ends %s",
    async (refusal) => {
      threadStartHost.answerWith(THREAD, "removed");
      mountThread(DEFAULT_SETUP, LIVE_TILE);
      await vi.waitFor(() => {
        expect(openingLine(THREAD_ID)).toBe(DELETED);
      });

      threadStartHost.answerWith(THREAD, refusal);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await repliesDrawn(2);

      await vi.waitFor(() => {
        expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
      });
      expect(headerHasNote(THREAD_ID)).toBe(false);
    },
  );
});

describe("what a thread's start costs", () => {
  it("makes one request for a tile's header and opening line together, and one more on focus", async () => {
    threadStartHost.answerWith(THREAD, "present");
    mountThread(DEFAULT_SETUP, LIVE_TILE);
    await repliesDrawn(1);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await repliesDrawn(2);
  });

  it("makes one request per mounted tile, and at most one more each on focus", async () => {
    const ids = Array.from(
      { length: 12 },
      (_unused, index) => `thread-${String(index)}`,
    );
    threadStartHost.answerThreads(
      ids.map((id) => ({
        chatId: id,
        ownerUserId: OWNER_ID,
        start: "removed" as const,
      })),
    );
    mountThread({ ...DEFAULT_SETUP, threadIds: ids }, LIVE_TILE);
    await vi.waitFor(() => {
      for (const id of ids) expect(openingLine(id)).toBe(DELETED);
    });
    expect(threadStartHost.requests).toHaveLength(12);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await vi.waitFor(() => {
      expect(threadStartHost.requests.length).toBeGreaterThan(12);
    });
    await act(async () => {
      await Promise.all(threadStartHost.replies);
    });
    expect(threadStartHost.requests.length).toBeLessThanOrEqual(24);
  });

  it("shares a completed removed answer with an opening line mounted later", async () => {
    threadStartHost.answerWith(THREAD, "removed");
    const session = warmThreads(DEFAULT_SETUP);
    const queryClient = newThreadStartQueryClient();
    const tree = (showOpening: boolean): ReactNode => (
      <EpicSessionContext value={session}>
        <ThreadStartProviders
          queryClient={queryClient}
          taskId={EPIC_ID}
          chatId={THREAD_ID}
          tile={LIVE_TILE}
          visible
        >
          <div data-testid={`tile-${THREAD_ID}`}>
            <CourierThreadHeader
              taskId={EPIC_ID}
              chatId={THREAD_ID}
              sessionHostId={HOST_ID}
              owner={LIVE_TILE.owner}
              instanceId={`tile-${THREAD_ID}`}
            />
            {showOpening ? (
              <div data-testid={`opening-${THREAD_ID}`}>
                <CourierThreadStart
                  taskId={EPIC_ID}
                  chatId={THREAD_ID}
                  sessionHostId={HOST_ID}
                  hasMessages
                  tile={LIVE_TILE}
                />
              </div>
            ) : null}
          </div>
        </ThreadStartProviders>
      </EpicSessionContext>
    );
    const view = render(tree(false));
    await vi.waitFor(() => {
      expect(headerHasNote(THREAD_ID)).toBe(true);
    });
    expect(threadStartHost.requests).toHaveLength(1);

    view.rerender(tree(true));
    expect(openingLine(THREAD_ID)).toBe(DELETED);
    expect(headerHasNote(THREAD_ID)).toBe(true);
    expect(threadStartHost.requests).toHaveLength(1);
  });
});

describe("a hidden bot's bounded re-asks", () => {
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function settleReads(): Promise<void> {
    await act(async () => {
      await Promise.resolve();
      await Promise.all(threadStartHost.replies);
    });
  }

  async function advance(milliseconds: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(milliseconds);
      await Promise.all(threadStartHost.replies);
    });
  }

  it.each(["removed", "unknown"] as const)(
    "stops after the initial read and three bounded re-asks for %s",
    async (start) => {
      vi.useFakeTimers();
      threadStartHost.answerWith(THREAD, start);
      const session = warmThreads({ ...DEFAULT_SETUP, bot: null });
      render(
        tilesTree(newThreadStartQueryClient(), session, [THREAD_ID], LIVE_TILE),
      );
      await settleReads();
      expect(threadStartHost.requests).toHaveLength(1);

      await advance(20_000);
      expect(threadStartHost.requests).toHaveLength(2);
      await advance(40_000);
      expect(threadStartHost.requests).toHaveLength(3);
      await advance(80_000);
      expect(threadStartHost.requests).toHaveLength(4);
      await advance(10 * 60_000);
      expect(threadStartHost.requests).toHaveLength(4);
    },
  );

  it.each(["FORBIDDEN", "E_HOST_UNSUPPORTED"] as const)(
    "does not re-ask after the host refuses with %s",
    async (refusal) => {
      vi.useFakeTimers();
      threadStartHost.answerWith(THREAD, refusal);
      const session = warmThreads({ ...DEFAULT_SETUP, bot: null });
      render(
        tilesTree(newThreadStartQueryClient(), session, [THREAD_ID], LIVE_TILE),
      );
      await settleReads();
      expect(threadStartHost.requests).toHaveLength(1);

      await advance(10 * 60_000);
      expect(threadStartHost.requests).toHaveLength(1);
    },
  );

  it("does not re-ask when its tile is not visible", async () => {
    vi.useFakeTimers();
    threadStartHost.answerWith(THREAD, "removed");
    const session = warmThreads({ ...DEFAULT_SETUP, bot: null });
    render(
      tilesTreeWithVisibility({
        queryClient: newThreadStartQueryClient(),
        session,
        threadIds: [THREAD_ID],
        tile: LIVE_TILE,
        visible: false,
      }),
    );
    await settleReads();
    await advance(10 * 60_000);
    expect(threadStartHost.requests).toHaveLength(1);
  });

  it("does not re-ask while the window is blurred", async () => {
    vi.useFakeTimers();
    threadStartHost.answerWith(THREAD, "removed");
    const session = warmThreads({ ...DEFAULT_SETUP, bot: null });
    render(
      tilesTree(newThreadStartQueryClient(), session, [THREAD_ID], LIVE_TILE),
    );
    await settleReads();

    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    await act(() => window.dispatchEvent(new Event("blur")));
    await advance(10 * 60_000);
    expect(threadStartHost.requests).toHaveLength(1);
  });

  it("restarts the bounded series after focus returns", async () => {
    vi.useFakeTimers();
    threadStartHost.answerWith(THREAD, "removed");
    const session = warmThreads({ ...DEFAULT_SETUP, bot: null });
    render(
      tilesTree(newThreadStartQueryClient(), session, [THREAD_ID], LIVE_TILE),
    );
    await settleReads();
    await advance(20_000);
    await advance(40_000);
    await advance(80_000);
    expect(threadStartHost.requests).toHaveLength(4);

    await act(() => window.dispatchEvent(new Event("focus")));
    await settleReads();
    expect(threadStartHost.requests).toHaveLength(5);
    await advance(20_000);
    expect(threadStartHost.requests).toHaveLength(6);
    await advance(40_000);
    expect(threadStartHost.requests).toHaveLength(7);
    await advance(80_000);
    expect(threadStartHost.requests).toHaveLength(8);
    await advance(10 * 60_000);
    expect(threadStartHost.requests).toHaveLength(8);
  });

  it("reads at once when the bot record appears and whenever its record advances", async () => {
    vi.useFakeTimers();
    threadStartHost.answerWith(THREAD, "removed");
    const session = warmThreads({ ...DEFAULT_SETUP, bot: null });
    render(
      tilesTree(newThreadStartQueryClient(), session, [THREAD_ID], LIVE_TILE),
    );
    await settleReads();
    await advance(20_000);
    await advance(40_000);
    await advance(80_000);
    expect(threadStartHost.requests).toHaveLength(4);

    act(() => {
      session.store.setState((state) => ({
        chats: {
          allIds: [...state.chats.allIds, BOT_CHAT_ID],
          byId: {
            ...state.chats.byId,
            [BOT_CHAT_ID]: chatProjection(BOT_CHAT_ID, {
              title: "Deploy bot",
              userId: OWNER_ID,
              hostId: HOST_ID,
              chatKind: "bot",
              updatedAt: 10,
            }),
          },
        },
      }));
    });
    await settleReads();
    expect(threadStartHost.requests).toHaveLength(5);

    act(() => {
      session.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            [BOT_CHAT_ID]: chatProjection(BOT_CHAT_ID, {
              title: "Deploy bot",
              userId: OWNER_ID,
              hostId: HOST_ID,
              chatKind: "bot",
              updatedAt: 11,
            }),
          },
        },
      }));
    });
    await settleReads();
    expect(threadStartHost.requests).toHaveLength(6);
    publishBotHead(session, OLD_HEAD, 1000);
    await settleReads();
    expect(threadStartHost.requests).toHaveLength(7);

    await advance(10 * 60_000);
    expect(threadStartHost.requests).toHaveLength(7);
  });

  it("restarts after the read goes off and on", async () => {
    vi.useFakeTimers();
    threadStartHost.answerWith(THREAD, "removed");
    const session = warmThreads({ ...DEFAULT_SETUP, bot: null });
    render(
      tilesTree(newThreadStartQueryClient(), session, [THREAD_ID], LIVE_TILE),
    );
    await settleReads();
    await advance(20_000);
    await advance(40_000);
    await advance(80_000);
    expect(threadStartHost.requests).toHaveLength(4);

    act(() => threadStartHost.setEndpoint(false));
    act(() => threadStartHost.setEndpoint(true));
    await settleReads();
    expect(threadStartHost.requests).toHaveLength(5);
    await advance(20_000);
    expect(threadStartHost.requests).toHaveLength(6);
    await advance(40_000);
    expect(threadStartHost.requests).toHaveLength(7);
    await advance(80_000);
    expect(threadStartHost.requests).toHaveLength(8);
  });
});

describe("the empty start of a new thread", () => {
  it("says it is the same bot in a side conversation that starts without the messages of the other threads", () => {
    renderEmptyThreadStart();

    expect(screen.getByText("New thread with Deploy bot")).not.toBeNull();
    expect(
      screen.getByText(
        "The same bot, in a side conversation. It starts without the messages from your other threads.",
      ),
    ).not.toBeNull();
  });

  it("says nothing of what the bot has learned or remembers", () => {
    renderEmptyThreadStart();

    expect(document.body.textContent).not.toMatch(/learned|memory|remember/i);
  });

  it("draws no start-of-thread header, which is for a thread that holds a message", () => {
    renderEmptyThreadStart();

    expect(screen.queryByText(/Started by/)).toBeNull();
    expect(
      screen.queryByRole("navigation", { name: "Started from" }),
    ).toBeNull();
  });
});

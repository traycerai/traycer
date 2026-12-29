import type { ChatOldHistory } from "@traycer/protocol/host/bot/schemas";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { use, type ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { INCIDENT } from "@/components/chat/__tests__/incident-fixtures";
import { ChatTimelineHeaderContext } from "@/components/chat/chat-timeline-header-context";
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
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { CourierThreadHeader } from "@/components/courier/courier-thread-header";
import { ThreadStartProviders } from "@/components/courier/__tests__/thread-start-providers";
import type { ThreadStartTile } from "@/components/courier/thread-start-tile-context";
import { CourierThreadStart } from "@/components/courier/courier-thread-start";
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
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import { renderedMessagesDisplayContext } from "@/lib/chat/sender-display";
import type { MemberResolver } from "@/lib/identity/member-directory";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useAuthStore, type AuthProfile } from "@/stores/auth/auth-store";
import {
  useRenderedMessages,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import {
  applyRangeResponse,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  hydratedRecords,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  __resetThreadStartMessagesForTests,
  keepThreadStartMessage,
} from "@/stores/courier/thread-start-message-store";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  personalSandboxEntry,
  poolEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  forgetListedSandboxStates,
  recordListedSandboxStates,
} from "@/stores/sandboxes/listed-sandbox-states-store";

const THREAD_ID = "thread-1";
const DELETED = "Started from a deleted message";
const NEUTRAL = "Started from a message";
const PRESENT_LINE = `Started by you from a message at ${courierClockLabel(1_700_000_000_000)}`;
const OWNER_ID = "owner-1";
/** The person signed in: not the account the threads run under. */
const READER: AuthProfile = {
  userId: "reader-1",
  userName: "Robin Reader",
  email: "robin@example.test",
  avatarUrl: null,
};
const ANCHOR_BLOCK_ID = "anchor-block";
const ANCHOR_AT = 1_700_000_000_000;
const SCOPE_KEY = "courier-thread-start-test-scope";
const botTileOpen = vi.hoisted(() => ({ value: false }));
/** The host list and the build: set only where the thread's computer is a sandbox. */
const hostList = vi.hoisted(
  (): {
    binding: {
      readonly directory: {
        findById(): HostDirectoryEntry;
        hasConcludedDiscovery(): boolean;
        awaitsFirstListing(): boolean;
        hasFailedDiscovery(): boolean;
        onChange(): { dispose(): void };
      };
    } | null;
  } => ({ binding: null }),
);

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostBinding: () => hostList.binding,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => hostList.binding?.directory.findById() ?? null,
}));
vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readHostDirectoryEntry: () =>
      hostList.binding?.directory.findById() ?? null,
  }),
);
vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        hostList.binding === null
          ? actual.readProcessHostRpcTierPlan()
          : actual.createHostRpcTierPlan(poolEntry),
    };
  },
);
// The only session is the pool's: the sandbox's chat is still connecting.
vi.mock(
  "@traycer-clients/shared/host-transport/remote",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    hasReadyRemoteSession: (hostId: string) =>
      hostList.binding !== null && hostId === POOL_HOST_ID,
  }),
);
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
};
const OTHER_HOST = "host-other";
const OLD_HEAD = "a".repeat(64);
const NEW_HEAD = "b".repeat(64);

interface ThreadSetup {
  /** The thread records in the task; each starts from the anchor unless `null`. */
  readonly threadIds: ReadonlyArray<string>;
  readonly anchorMessageId: string | null;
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

/** Records who started each of `threadIds`; `null` leaves them without a starter. */
function recordStarter(
  session: OpenEpicStoreHandle,
  threadIds: ReadonlyArray<string>,
  starterUserId: string | null,
): void {
  act(() => {
    session.store.setState({
      chatRecordStarters:
        starterUserId === null
          ? {}
          : Object.fromEntries(
              threadIds.map((id) => [
                chatRecordKey(OWNER_ID, HOST_ID, id),
                starterUserId,
              ]),
            ),
    });
  });
}

/** Puts `ownerUserId` on the thread's record, which names no starter. */
function ownWithNoStarter(
  session: OpenEpicStoreHandle,
  ownerUserId: string,
): void {
  act(() => {
    session.store.setState(({ chats }) => ({
      chatRecordStarters: {},
      chats: {
        ...chats,
        byId: {
          ...chats.byId,
          [THREAD_ID]: { ...chats.byId[THREAD_ID], userId: ownerUserId },
        },
      },
    }));
  });
}

/** A task holding the bot and its threads, which the reader started, in the real registry. */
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
        title: "Thread",
        userId: OWNER_ID,
        hostId: HOST_ID,
        chatKind: "thread",
        threadOf: BOT_CHAT_ID,
        createdAt: ANCHOR_AT,
        ...(setup.anchorMessageId === null
          ? {}
          : { anchorMessageId: setup.anchorMessageId, anchorAt: ANCHOR_AT }),
      }),
    ),
  ]);
  const session = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (session === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(session, HOST_ID);
  recordStarter(session, setup.threadIds, READER.userId);
  return session;
}

function seedHeaderPath(
  session: OpenEpicStoreHandle,
  origins: Readonly<Record<string, string | null>>,
  options: {
    readonly archived?: ReadonlyArray<string>;
    readonly unwritten?: ReadonlyArray<string>;
  },
): void {
  session.store.setState((state) => ({
    chatRecordListAuthoritative: true,
    chats: {
      ...state.chats,
      byId: Object.fromEntries(
        Object.entries(state.chats.byId).map(([id, chat]) => [
          id,
          {
            ...chat,
            ...(Object.hasOwn(origins, id)
              ? { originThreadId: origins[id] }
              : {}),
            ...(options.archived?.includes(id) ? { archivedAt: 99 } : {}),
            ...(options.unwritten?.includes(id)
              ? { firstMessageAt: null }
              : {}),
            ...(id === "ancestor-a" ? { title: "Ancestor A" } : {}),
            ...(id === "ancestor-b" ? { title: "Ancestor B" } : {}),
            ...(id === "source" ? { title: "Source thread" } : {}),
          },
        ]),
      ),
    },
  }));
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
              live={input.tile.live}
              sessionOwnerUserId={input.tile.owner.userId}
              readSessionOwnerUserId={() => input.tile.owner.userId}
            />
            <div data-testid={`opening-${id}`}>
              <CourierThreadStart
                taskId={EPIC_ID}
                chatId={id}
                sessionHostId={HOST_ID}
                hasMessages
                opener={null}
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
          opener={null}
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
  useAuthStore.setState({ profile: null });
});

beforeEach(() => {
  botTileOpen.value = false;
  threadStartHost.reset();
  useAuthStore.setState({ profile: READER });
});

describe("how a thread's opening line and header say it started", () => {
  it("renders the real header path after the authoritative thread projection", () => {
    const session = warmThreads({
      threadIds: ["ancestor", THREAD_ID],
      anchorMessageId: null,
      bot: { hostId: HOST_ID, userId: OWNER_ID },
    });
    act(() => {
      session.store.setState((state) => ({
        chatRecordListAuthoritative: true,
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            [THREAD_ID]: {
              ...state.chats.byId[THREAD_ID],
              originThreadId: "ancestor",
            },
          },
        },
      }));
    });
    mountTiles(session, [THREAD_ID], LIVE_TILE);

    const nav = screen.getByRole("navigation", { name: "Thread path" });
    expect(
      within(nav).getByRole("button", { name: "Open Deploy bot" }),
    ).toBeTruthy();
    expect(
      within(nav).getByRole("button", { name: "Open Thread" }),
    ).toBeTruthy();
    expect(
      within(nav)
        .getByText("Thread", { selector: "b" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("lists an archived ancestor in the folded path, open to choose like a live one", async () => {
    const session = warmThreads({
      threadIds: ["ancestor-a", "ancestor-b", "source", THREAD_ID],
      anchorMessageId: null,
      bot: { hostId: HOST_ID, userId: OWNER_ID },
    });
    act(() => {
      seedHeaderPath(
        session,
        {
          "ancestor-b": "ancestor-a",
          source: "ancestor-b",
          [THREAD_ID]: "source",
        },
        { archived: ["ancestor-a"] },
      );
    });
    mountTiles(session, [THREAD_ID], LIVE_TILE);

    const nav = screen.getByRole("navigation", { name: "Thread path" });
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Show 2 more threads" }),
    );
    for (const name of ["Ancestor A", "Ancestor B"]) {
      expect(
        screen.getByRole("menuitem", { name }).getAttribute("aria-disabled"),
      ).toBeNull();
    }
    expect(within(nav).getByText("Source thread")).toBeTruthy();
  });

  it("stops the stored path at a known-unwritten ancestor", () => {
    const session = warmThreads({
      threadIds: ["ancestor-a", "source", THREAD_ID],
      anchorMessageId: null,
      bot: { hostId: HOST_ID, userId: OWNER_ID },
    });
    act(() => {
      seedHeaderPath(
        session,
        { source: "ancestor-a", [THREAD_ID]: "source" },
        { unwritten: ["ancestor-a"] },
      );
    });
    mountTiles(session, [THREAD_ID], LIVE_TILE);

    const nav = screen.getByRole("navigation", { name: "Thread path" });
    expect(
      within(nav).queryByRole("button", { name: /Show .* more thread/ }),
    ).toBeNull();
    expect(within(nav).getByText("Source thread")).toBeTruthy();
  });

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

describe("the message a thread started from, at its top", () => {
  const REGION = { name: "Message this thread starts from" };
  const PAIR = { chatId: THREAD_ID, ownerUserId: OWNER_ID };
  const MESSAGE = { from: "bot", text: "The **deploy** is green." } as const;

  function region(): HTMLElement | null {
    return within(opening(THREAD_ID)).queryByRole("region", REGION);
  }

  beforeEach(() => {
    __resetThreadStartMessagesForTests();
    useAuthStore.setState({
      profile: {
        userId: OWNER_ID,
        userName: "Owner",
        email: "owner@example.test",
        avatarUrl: null,
      },
    });
  });
  it("shows what the computer answers, with text that can be quoted", async () => {
    threadStartHost.answerThreads([
      { ...PAIR, start: "present", message: MESSAGE },
    ]);
    mountThread(DEFAULT_SETUP, LIVE_TILE);

    await vi.waitFor(() =>
      expect(region()?.textContent).toBe("The deploy is green."),
    );
    expect(region()?.querySelector("[data-quotable]")).not.toBeNull();
  });

  it("goes on showing it while the bot is working and the computer cannot say", async () => {
    threadStartHost.answerThreads([
      { ...PAIR, start: "present", message: MESSAGE },
    ]);
    const session = mountThread(DEFAULT_SETUP, LIVE_TILE);
    await vi.waitFor(() => expect(region()).not.toBeNull());

    threadStartHost.answerWith(PAIR, "unknown");
    publishBotHead(session, NEW_HEAD, 20);
    await vi.waitFor(() => expect(threadStartHost.requests).toHaveLength(2));
    await act(() => Promise.all(threadStartHost.replies));

    expect(openingLine(THREAD_ID)).toBe("Started from a message");
    expect(region()?.textContent).toBe("The deploy is green.");
  });

  it("shows what the first Send kept, and drops it once the message is removed", async () => {
    keepThreadStartMessage(EPIC_ID, THREAD_ID, {
      from: "person",
      text: "Ship it",
    });
    threadStartHost.holding = true;
    threadStartHost.answerWith(PAIR, "removed");
    const session = mountThread(DEFAULT_SETUP, LIVE_TILE);
    expect(region()?.textContent).toBe("Ship it");

    await vi.waitFor(() => expect(threadStartHost.held).toHaveLength(1));
    act(() => threadStartHost.releaseHeld());
    await vi.waitFor(() => expect(openingLine(THREAD_ID)).toBe(DELETED));
    expect(region()).toBeNull();

    threadStartHost.holding = false;
    threadStartHost.answerWith(PAIR, "unknown");
    publishBotHead(session, NEW_HEAD, 20);
    await vi.waitFor(() => expect(openingLine(THREAD_ID)).toBe(NEUTRAL));
    expect(region()).toBeNull();
  });

  it("drops it when the computer refuses the viewer, and does not bring it back", async () => {
    keepThreadStartMessage(EPIC_ID, THREAD_ID, MESSAGE);
    threadStartHost.holding = true;
    threadStartHost.answerWith(PAIR, "FORBIDDEN");
    const session = mountThread(DEFAULT_SETUP, LIVE_TILE);
    expect(region()).not.toBeNull();

    await vi.waitFor(() => expect(threadStartHost.held).toHaveLength(1));
    act(() => threadStartHost.releaseHeld());
    await vi.waitFor(() => expect(region()).toBeNull());

    threadStartHost.holding = false;
    threadStartHost.answerWith(PAIR, "unknown");
    publishBotHead(session, NEW_HEAD, 20);
    await vi.waitFor(() => expect(threadStartHost.requests).toHaveLength(2));
    await act(() => Promise.all(threadStartHost.replies));
    expect(region()).toBeNull();
  });

  it("reads it from the bot's chat held in this window, with an older computer", () => {
    threadStartHost.answerWith(PAIR, "E_HOST_UNSUPPORTED");
    openBotChatSession({
      rowCount: 1,
      messages: [botReply("bot-message", ANCHOR_BLOCK_ID)],
    });
    mountThread(DEFAULT_SETUP, LIVE_TILE);

    expect(region()?.textContent).toBe("The deploy is green.");
  });

  it("does not show it to the next person signed in", () => {
    keepThreadStartMessage(EPIC_ID, THREAD_ID, MESSAGE);
    act(() => useAuthStore.setState({ profile: null }));
    threadStartHost.answerWith(PAIR, "unknown");
    mountThread(DEFAULT_SETUP, LIVE_TILE);

    expect(region()).toBeNull();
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

describe("a thread on a person's own sandbox", () => {
  afterEach(() => {
    hostList.binding = null;
    forgetListedSandboxStates();
  });

  function listSays(state: "awake" | "suspended"): void {
    recordListedSandboxStates([
      sandboxSummaryFixture({ hostId: HOST_ID, state }),
    ]);
  }

  function mountOnSandbox(): void {
    const row: HostDirectoryEntry = {
      ...personalSandboxEntry,
      hostId: HOST_ID,
    };
    hostList.binding = {
      directory: {
        findById: () => row,
        hasConcludedDiscovery: () => true,
        awaitsFirstListing: () => false,
        hasFailedDiscovery: () => false,
        onChange: () => ({ dispose: () => undefined }),
      },
    };
    mountThread(DEFAULT_SETUP, LIVE_TILE);
  }

  it("asks an awake sandbox while its chat is still connecting", async () => {
    threadStartHost.answerWith(THREAD, "present");
    listSays("awake");
    mountOnSandbox();

    await vi.waitFor(() => {
      expect(openingLine(THREAD_ID)).toBe(PRESENT_LINE);
    });
    expect(threadStartHost.requests).toHaveLength(1);
  });

  it("asks a sleeping sandbox nothing until it is awake", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    threadStartHost.answerWith(THREAD, "present");
    listSays("suspended");
    mountOnSandbox();

    // Past every repeat a thread's start is asked with.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200_000);
    });
    expect(openingLine(THREAD_ID)).toBe(NEUTRAL);
    expect(threadStartHost.requests).toEqual([]);

    await act(async () => {
      listSays("awake");
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(openingLine(THREAD_ID)).toBe(PRESENT_LINE);
    expect(threadStartHost.requests).toHaveLength(1);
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
              live={LIVE_TILE.live}
              sessionOwnerUserId={LIVE_TILE.owner.userId}
              readSessionOwnerUserId={() => LIVE_TILE.owner.userId}
            />
            {showOpening ? (
              <div data-testid={`opening-${THREAD_ID}`}>
                <CourierThreadStart
                  taskId={EPIC_ID}
                  chatId={THREAD_ID}
                  sessionHostId={HOST_ID}
                  hasMessages
                  opener={null}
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
  });
});

const COLLEAGUE_ID = "user-dana";
const STRANGER_ID = "user-unlisted";
const AT_START = `at ${courierClockLabel(ANCHOR_AT)}`;

/** The environment's directory, which knows one colleague. */
const KNOWS_DANA: MemberResolver = (userId) =>
  userId === COLLEAGUE_ID
    ? { displayName: "Dana Okafor", avatarUrl: null }
    : null;

describe("who the opening line says started a thread", () => {
  function openingWithStarter(
    setup: ThreadSetup,
    starterUserId: string | null,
  ): void {
    const session = warmThreads(setup);
    recordStarter(session, setup.threadIds, starterUserId);
    drawOpening(session, setup, LIVE_TILE);
  }

  function drawOpening(
    session: OpenEpicStoreHandle,
    setup: ThreadSetup,
    tile: ThreadStartTile,
  ): void {
    render(
      <PersonMembersContext value={KNOWS_DANA}>
        {tilesTree(newThreadStartQueryClient(), session, setup.threadIds, tile)}
      </PersonMembersContext>,
    );
  }

  it.each([
    ["the reader", READER.userId, `Started by you ${AT_START}`],
    ["a named colleague", COLLEAGUE_ID, `Started by Dana Okafor ${AT_START}`],
    ["the system", "system", `Started ${AT_START}`],
    ["a person nobody here can name", STRANGER_ID, `Started ${AT_START}`],
    ["no one its record names", null, `Started ${AT_START}`],
  ])("for %s", (_starter, starterUserId, line) => {
    openingWithStarter(
      { ...DEFAULT_SETUP, anchorMessageId: null },
      starterUserId,
    );

    expect(openingLine(THREAD_ID)).toBe(line);
  });

  it.each([
    [COLLEAGUE_ID, `Started by Dana Okafor from a message ${AT_START}`],
    [STRANGER_ID, `Started from a message ${AT_START}`],
  ])(
    "keeps the message it started from beside the starter %s",
    async (starterUserId, line) => {
      threadStartHost.answerWith(THREAD, "present");
      openingWithStarter(DEFAULT_SETUP, starterUserId);

      await vi.waitFor(() => expect(openingLine(THREAD_ID)).toBe(line));
    },
  );

  it("says you for the reader's own thread from a message, whose record names no starter", async () => {
    threadStartHost.answerWith(
      { chatId: THREAD_ID, ownerUserId: READER.userId },
      "present",
    );
    const setup = {
      ...DEFAULT_SETUP,
      bot: { hostId: HOST_ID, userId: READER.userId },
    };
    const session = warmThreads(setup);
    ownWithNoStarter(session, READER.userId);
    drawOpening(session, setup, {
      ...LIVE_TILE,
      owner: { hostId: HOST_ID, userId: READER.userId },
    });

    await vi.waitFor(() =>
      expect(openingLine(THREAD_ID)).toBe(
        `Started by you from a message ${AT_START}`,
      ),
    );
  });

  it.each<[string, ChatOldHistory]>([
    ["nobody has written in", { version: 1, state: "unfolded" }],
    [
      "the reader has written in",
      { version: 1, state: "folded", messageId: "first", at: ANCHOR_AT + 1 },
    ],
  ])("names nobody for a worker made a thread that %s", (_case, oldHistory) => {
    const setup = { ...DEFAULT_SETUP, anchorMessageId: null };
    const session = warmThreads(setup);
    session.store.setState(({ chats }) => ({
      chats: {
        ...chats,
        byId: {
          ...chats.byId,
          [THREAD_ID]: { ...chats.byId[THREAD_ID], oldHistory },
        },
      },
    }));
    drawOpening(session, setup, LIVE_TILE);

    expect(openingLine(THREAD_ID)).toBe(`Started ${AT_START}`);
  });

  it("says you while no starter is recorded for a thread this window created", () => {
    noteChatCreatedHere(THREAD_ID);
    onTestFinished(() => forgetChatCreatedHere(THREAD_ID));
    openingWithStarter({ ...DEFAULT_SETUP, anchorMessageId: null }, null);

    expect(openingLine(THREAD_ID)).toBe(`Started by you ${AT_START}`);
  });
});

type OutsideMessage = Extract<
  Extract<OpenMessage, { readonly role: "user" }>["message"],
  { readonly kind: "external" }
>;

const WORDS: OutsideMessage["content"] = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

/** A message from outside as the host stores it: under the thread's owner. */
function fromOutside(
  messageId: string,
  displayName: string | null,
  more: Partial<OutsideMessage>,
): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: {
      kind: "external",
      content: WORDS,
      sender: { displayName, provider: "slack", standing: "outside" },
      replyable: true,
      late: false,
      ...more,
    },
    timestamp: 1,
    sessionAnchor: null,
  };
}

function fromMember(messageId: string, userId: string): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId },
    message: { kind: "user", content: WORDS, browserAnnotations: [] },
    timestamp: 1,
    sessionAnchor: null,
  };
}

function fromAgent(messageId: string): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "worker-1",
      displayName: "Worker",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    message: { kind: "user", content: WORDS, browserAnnotations: [] },
    timestamp: 1,
    sessionAnchor: null,
  };
}

const REACTION: OpenMessage = fromOutside("reaction", "Omar Lee", {
  note: { kind: "reaction", emoji: "👍", removed: false },
});

const READER_DISPLAY = renderedMessagesDisplayContext(
  {
    profile: READER,
    collaborators: [],
    modelLabels: new Map(),
    modelReasoningLabels: new Map(),
    modelServiceTierLabels: new Map(),
  },
  () => null,
  null,
);

/** What the list draws above its first row. */
function ListTop(): ReactNode {
  return use(ChatTimelineHeaderContext);
}

/** The thread's conversation, its records drawn as the app draws them. */
function Conversation(props: {
  readonly records: ReadonlyArray<OpenMessage>;
  readonly transcriptWindow: TranscriptWindow | null;
}): ReactNode {
  const input: RenderedMessagesInput = {
    messages: props.records,
    events: [],
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    liveAssistantMessage: null,
    activeTurn: null,
    runStatus: "idle",
    setupCardWindows: [],
    epicId: EPIC_ID,
    ownerId: THREAD_ID,
    ownerKind: "chat",
    viewTabId: "tab-1",
  };
  const messages = useRenderedMessages(input, READER_DISPLAY);
  return (
    <CourierConversationScope
      taskId={EPIC_ID}
      chatId={THREAD_ID}
      sessionHostId={HOST_ID}
      messageInput
      loaded
      messages={messages}
      transcriptWindow={props.transcriptWindow}
    >
      <div data-testid={`opening-${THREAD_ID}`}>
        <ListTop />
      </div>
    </CourierConversationScope>
  );
}

/** A long thread's transcript, of which only its last three rows are loaded. */
function onlyTheEndOf(records: ReadonlyArray<OpenMessage>): TranscriptWindow {
  const tail = records.length - 3;
  return applyWindowedSnapshot(
    emptyTranscriptWindow(),
    {
      epoch: 1,
      rowCount: records.length,
      indexRevision: null,
      tail: {
        fromOrdinal: tail,
        rowIds: records.slice(tail).map(({ messageId }) => messageId),
        messages: records.slice(tail),
        events: [],
      },
    },
    null,
    null,
  );
}

/** The same once the index of every row has arrived. */
function withItsIndex(
  window: TranscriptWindow,
  records: ReadonlyArray<OpenMessage>,
): TranscriptWindow {
  return applySkeletonChunk(window, {
    epoch: 1,
    fromOrdinal: 0,
    entries: [
      ...buildRowSkeleton(
        {
          chatId: THREAD_ID,
          activeTurnId: null,
          messages: [...records],
          events: [],
        },
        () => "",
        null,
      ),
    ],
    isFinal: true,
  });
}

/** The same once its first `count` rows are read. */
function withItsStart(
  window: TranscriptWindow,
  records: ReadonlyArray<OpenMessage>,
  count: number,
): TranscriptWindow {
  const start = records.slice(0, count);
  return applyRangeResponse(
    window,
    {
      requestId: "start",
      epoch: 1,
      fromOrdinal: 0,
      rowIds: start.map(({ messageId }) => messageId),
      incompleteRowIds: [],
      messages: start,
      events: [],
      rowContext: {},
      reachedStart: true,
      reachedEnd: false,
    },
    null,
    null,
  );
}

describe("who the opening line says started a thread with a conversation outside", () => {
  /** Draws the thread's conversation, and draws it again as more of it loads. */
  function openThread(input: {
    readonly outside: boolean;
    /** `null`: the record names no starter, and the reader owns the thread. */
    readonly starterUserId: string | null;
  }): (
    records: ReadonlyArray<OpenMessage>,
    transcriptWindow: TranscriptWindow | null,
  ) => void {
    const session = warmThreads({ ...DEFAULT_SETUP, anchorMessageId: null });
    if (input.starterUserId === null) ownWithNoStarter(session, READER.userId);
    else recordStarter(session, [THREAD_ID], input.starterUserId);
    if (input.outside) {
      act(() => {
        session.store.setState(({ chats }) => ({
          chats: {
            ...chats,
            byId: {
              ...chats.byId,
              [THREAD_ID]: {
                ...chats.byId[THREAD_ID],
                external: {
                  provider: "slack",
                  conversationId: "C-eng",
                  title: "#eng",
                  url: null,
                },
              },
            },
          },
        }));
      });
    }
    const queryClient = newThreadStartQueryClient();
    const tree = (
      records: ReadonlyArray<OpenMessage>,
      transcriptWindow: TranscriptWindow | null,
    ): ReactNode => (
      <PersonMembersContext value={KNOWS_DANA}>
        <EpicSessionContext value={session}>
          <ThreadStartProviders
            queryClient={queryClient}
            taskId={EPIC_ID}
            chatId={THREAD_ID}
            tile={LIVE_TILE}
            visible
          >
            <Conversation
              records={records}
              transcriptWindow={transcriptWindow}
            />
          </ThreadStartProviders>
        </EpicSessionContext>
      </PersonMembersContext>
    );
    let view: RenderResult | null = null;
    return (records, transcriptWindow) => {
      if (view === null) view = render(tree(records, transcriptWindow));
      else view.rerender(tree(records, transcriptWindow));
    };
  }

  const OUTSIDE_READERS = { outside: true, starterUserId: READER.userId };

  it("names the outside writer, not the reader its record holds as its starter", () => {
    openThread(OUTSIDE_READERS)([fromOutside("m-0", "Priya Shah", {})], null);

    expect(openingLine(THREAD_ID)).toBe(`Started by Priya Shah ${AT_START}`);
  });

  it("names the outside writer where only the first message says it came from outside", () => {
    openThread({ ...OUTSIDE_READERS, outside: false })(
      [fromOutside("m-0", "Priya Shah", {})],
      null,
    );

    expect(openingLine(THREAD_ID)).toBe(`Started by Priya Shah ${AT_START}`);
  });

  it.each([
    ["you", READER.userId],
    ["Dana Okafor", COLLEAGUE_ID],
  ])(
    "keeps %s, who started it, when a webhook's request comes first",
    (name, starterUserId) => {
      const request = fromOutside("w-0", null, {
        sender: { displayName: null, provider: "webhook" },
        replyable: false,
        webhook: {
          bindingId: "44444444-4444-4444-8444-444444444444",
          name: "Alerts",
          title: "p95 latency above 2 s",
          fields: [],
          raw: "{}",
          cut: false,
          test: false,
        },
      });

      openThread({ outside: false, starterUserId })([request], null);

      expect(openingLine(THREAD_ID)).toBe(`Started by ${name} ${AT_START}`);
    },
  );

  it.each([
    ["you", READER.userId],
    ["Dana Okafor", COLLEAGUE_ID],
  ])(
    "names PagerDuty, not %s, where only its incident says it came from outside",
    (_name, starterUserId) => {
      const incident = fromOutside("m-0", null, {
        sender: { displayName: null, provider: "pagerduty" },
        event: INCIDENT,
      });

      openThread({ outside: false, starterUserId })([incident], null);

      expect(openingLine(THREAD_ID)).toBe(`Started by PagerDuty ${AT_START}`);
    },
  );

  it("names no one where the service gave the writer no name", () => {
    openThread(OUTSIDE_READERS)([fromOutside("m-0", null, {})], null);

    expect(openingLine(THREAD_ID)).toBe(`Started ${AT_START}`);
  });

  it.each([
    ["nobody caused", null, "pagerduty", "PagerDuty"],
    ["somebody caused", "Priya Shah", "github", "GitHub"],
  ])(
    "names the service of an event %s",
    (_who, displayName, provider, service) => {
      openThread(OUTSIDE_READERS)(
        [
          fromOutside("m-0", displayName, {
            sender: { displayName, provider },
            event: INCIDENT,
          }),
        ],
        null,
      );

      expect(openingLine(THREAD_ID)).toBe(`Started by ${service} ${AT_START}`);
    },
  );

  it.each([
    ["you to the person its record names", READER.userId, "you"],
    ["you to its owner where no starter is recorded", null, "you"],
    ["the outside writer to anyone else", COLLEAGUE_ID, "Priya Shah"],
  ])(
    "says %s, when that person wrote from their linked account",
    (_who, starterUserId, name) => {
      openThread({ outside: true, starterUserId })(
        [fromOutside("m-0", "Priya Shah", { fromCreator: true })],
        null,
      );

      expect(openingLine(THREAD_ID)).toBe(`Started by ${name} ${AT_START}`);
    },
  );

  it.each([
    ["the reader", READER.userId, "you"],
    ["a colleague", COLLEAGUE_ID, "Dana Okafor"],
  ])(
    "names %s who wrote its first message in Traycer",
    (_who, writerId, name) => {
      openThread({ outside: true, starterUserId: STRANGER_ID })(
        [fromMember("m-0", writerId), fromOutside("m-1", "Priya Shah", {})],
        null,
      );

      expect(openingLine(THREAD_ID)).toBe(`Started by ${name} ${AT_START}`);
    },
  );

  it.each([
    ["a note of what someone did", "whole", REACTION],
    ["a note of what someone did", "windowed", REACTION],
    ["another agent's message", "whole", fromAgent("agent")],
    ["another agent's message", "windowed", fromAgent("agent")],
  ])(
    "counts the first person's message after %s, in a %s transcript",
    (_first, transcript, first) => {
      const records = [
        first,
        fromOutside("m-1", "Priya Shah", {}),
        fromOutside("m-2", "Omar Lee", {}),
      ];
      openThread(OUTSIDE_READERS)(
        records,
        transcript === "whole"
          ? null
          : withItsIndex(onlyTheEndOf(records), records),
      );

      expect(openingLine(THREAD_ID)).toBe(`Started by Priya Shah ${AT_START}`);
    },
  );

  it("says you for the reader's own thread that they wrote first in, whose record names no starter", () => {
    openThread({ outside: false, starterUserId: null })(
      [fromMember("m-0", READER.userId)],
      null,
    );

    expect(openingLine(THREAD_ID)).toBe(`Started by you ${AT_START}`);
  });

  it("names no one for the reader's own thread that nothing marks as outside, until its first message loads", () => {
    const records = Array.from({ length: 30 }, (_unused, index) =>
      fromOutside(`m-${String(index)}`, "Priya Shah", {}),
    );
    const show = openThread({ outside: false, starterUserId: null });
    const end = onlyTheEndOf(records);
    show(hydratedRecords(end).messages, end);
    expect(openingLine(THREAD_ID)).toBe(`Started ${AT_START}`);

    show(records, null);
    expect(openingLine(THREAD_ID)).toBe(`Started by Priya Shah ${AT_START}`);
  });

  it("names no one until the first message of a long thread loads, and never a later writer", () => {
    const records = [
      fromOutside("m-0", "Priya Shah", {}),
      ...Array.from({ length: 29 }, (_unused, index) =>
        fromOutside(`m-${String(index + 1)}`, "Omar Lee", {}),
      ),
    ];
    const show = openThread(OUTSIDE_READERS);
    const end = onlyTheEndOf(records);
    show(hydratedRecords(end).messages, end);
    expect(openingLine(THREAD_ID)).toBe(`Started ${AT_START}`);

    const indexed = withItsIndex(end, records);
    show(hydratedRecords(indexed).messages, indexed);
    expect(openingLine(THREAD_ID)).toBe(`Started ${AT_START}`);

    const read = withItsStart(indexed, records, 3);
    show(hydratedRecords(read).messages, read);
    expect(openingLine(THREAD_ID)).toBe(`Started by Priya Shah ${AT_START}`);
  });
});

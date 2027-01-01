import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useA2AMessagePeer } from "@/hooks/agent/use-a2a-message-peer";
import { useEpicChatBackupStatus } from "@/components/epic-canvas/panels/epic-chat-backup-status";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useEpicRouteSynchronization } from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import { markChatLinkRequest } from "@/lib/chat-link-requests";
import {
  useRequireWholeChatList,
  wholeChatListDemand,
} from "@/hooks/chats/use-whole-chat-list-demand";
/**
 * The revision-GATING dispatch contract for `epic.listChatRecords`: what
 * goes out as `knownRevision`, when it moves, and when it resets to `null`.
 *
 * Mirrors `record-reads-per-session-generation.test.tsx`'s harness shape -
 * real `QueryClient`, real `HostClient` over `MockHostMessenger`, real
 * open-epic store handles via `openStoreForTest`, and the real chat record
 * hook. `MockHostMessenger` records every dispatch's params in its `calls`
 * array, which is how the wire payload is asserted rather than inferred from
 * store state.
 *
 * Refreshes use explicit invalidation or stream delivery so each dispatch has
 * an observable cause.
 *
 * R8 is the other half of the contract, and the one the rest of this
 * file cannot reach: what must NOT be sent. An answer whose rows the store's
 * request-time fence held back is not a description of what this client holds,
 * so its stamp may not go out - see `record-table.ts`'s "Declining a stamp".
 * It drives a real push delta into the store from inside the RPC handler, which
 * is the only place a write genuinely lands mid-flight.
 */
import { useRailTeammates } from "@/components/task-bots/task-panel/use-teammate-task-bots";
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
  createElement,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  focusManager,
  QueryClientProvider,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { useHoldChatsWithAncestors } from "@/hooks/chats/use-hold-task-chats";
import { useMentionNamesInText } from "@/hooks/composer/use-mention-names-in-text";
import { useTaskFeedChatIds } from "@/hooks/chats/use-task-feed-chat-ids";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import {
  useExplicitContinuedChat,
  useReopenContinuedChatTab,
} from "@/hooks/chats/use-continued-chat";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type {
  RecordListRecencyPatch,
  RecordListStamp,
} from "@traycer/protocol/host/epic/record-list-revision";
import {
  chatRecordSummaryStreamV112Schema,
  chatRecordSummaryV113Schema,
  type ChatRecordSummaryStreamV112,
  type ChatRecordSummaryV113,
  type ChatRecordSummaryV116,
  type ChatRecordWatermark,
} from "@traycer/protocol/host/epic/chat-records";
import { epicListChatRecordsV113 } from "@traycer/protocol/host/epic/contracts";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  RuntimeWorkerCallKind,
  RuntimeWorkerCallRequest,
  RuntimeWorkerCallResponse,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { RecordListRevision } from "@traycer/protocol/host/epic/record-list-revision";
import { recordStreamClientViewer } from "@/lib/host/stream-runtime-context";
import { ChatRecordsStreamMount } from "@/providers/chat-records-stream-mount";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { queryKeys } from "@/lib/query-keys";
import { resolveChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import { createAppQueryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { type OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneStatusSnapshot,
  laneTask,
  LIVE_TASK,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTestAtHost,
  openStoreForTestWithQueuedBridge,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  invalidateEpicChatRecords,
  useEpicSyncChatRecords,
} from "@/hooks/chats/use-epic-chat-records";
import {
  useEpicChatIds,
  useEpicChatPublicationRedirectRevision,
  useEpicChatPublicationRedirectRevisionSupported,
  useEpicChatRecordListAuthoritative,
  useEpicChatRecordListFailed,
} from "@/lib/epic-selectors";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  invalidateChatPublicationTargets,
  useChatPublicationTargets,
} from "@/hooks/chats/use-chat-publication-targets";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { publishRecordListDeltaStamp } from "@/lib/records/record-list-delta-stamps";
import {
  noteRecordListPositionLost,
  noteRecordStream,
} from "@/lib/chats/record-stream-coverage";
import {
  attachChatLookupSender,
  chatLookupVerdict,
  chatRecordReadState,
  ensureChatsHeld,
  holdChatForOpen,
} from "@/lib/chats/ensure-chats-held";
import {
  lookupComputer,
  rowsAnswer,
  type LookupComputer,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";

const EPIC_ID = "epic-revision-gating";
const VIEWER_ID = "viewer-1";
const HOST_ID = mockLocalHostEntry.hostId;

type ChatListRequest = RequestOfMethod<HostRpcRegistry, "epic.listChatRecords">;
type ChatListResponse = ResponseOfMethod<
  HostRpcRegistry,
  "epic.listChatRecords"
>;

// Same seam as `record-reads-per-session-generation.test.tsx`: both hooks
// read the EPIC SESSION's client via `EpicSessionHostClientContext`, but
// other host plumbing they touch indirectly still resolves through the
// app-wide runtime mock.
const runtime: { client: HostClient<HostRpcRegistry> | null } = vi.hoisted(
  () => ({ client: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => runtime.client,
  useHostRuntimeClient: () => runtime.client,
  useHostBinding: () =>
    runtime.client === null
      ? null
      : { hostClient: runtime.client, hostId: null },
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    runtime.client === null
      ? null
      : { hostClient: runtime.client, hostId: null },
  useHostClient: () => runtime.client,
  useHostRuntimeClient: () => runtime.client,
}));

// The record stream's mount, for the cases that mount it beside the list: its
// transport is supplied here (none unless a case names one) and its delta
// callback is captured, so a frame can be delivered by hand.
const recordStream: {
  client: IHostStreamClient<HostStreamRpcRegistry> | null;
  decodeLoss: (() => void) | null;
  deliver:
    | ((
        delta: ChatRecordDelta,
        listRevision: RecordListRevision | null,
        withoutAgentsRevision: RecordListRevision | null,
      ) => void)
    | null;
} = vi.hoisted(() => ({ client: null, decodeLoss: null, deliver: null }));
vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => recordStream.client,
  useStreamMethodSupport: () =>
    recordStream.client === null ? null : "supported",
  useStreamHostId: () => (recordStream.client === null ? null : HOST_ID),
}));
vi.mock(
  "@traycer-clients/shared/host-transport/chat-records-stream-client",
  () => ({
    ChatRecordsStreamClient: class {
      constructor(options: {
        readonly callbacks: {
          readonly onDelta: NonNullable<typeof recordStream.deliver>;
          readonly onDecodeLoss: () => void;
        };
      }) {
        recordStream.deliver = options.callbacks.onDelta;
        recordStream.decodeLoss = options.callbacks.onDecodeLoss;
      }
      close(): void {}
    },
  }),
);

type ChatRow = ChatRecordSummaryV116 & {
  readonly ownerEpoch: ChatRecordWatermark;
};

function chatRow(overrides: Partial<ChatRow>): ChatRow {
  const parentChatId = overrides.parentChatId ?? null;
  return {
    chatId: "chat-1",
    ownerUserId: VIEWER_ID,
    originHostId: HOST_ID,
    title: "",
    isTitleEditedByUser: false,
    parentChatId,
    parentKind: parentChatId === null ? "none" : "chat",
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    ownerEpoch: 0,
    ...overrides,
  };
}

/** What a `@1.13` host's row becomes at `@1.16`: its parent kind is unconfirmed. */
function upgradedFromV113(row: ChatRecordSummaryV113): ChatRecordSummaryV116 {
  return { ...row, parentKind: "unconfirmed" };
}

/** An open-epic session whose lanes are open but have served nothing yet. */
function openUnservedSession(
  queuedBridge: boolean,
  hostId: string,
): {
  readonly handle: OpenedStoreForTest;
  readonly lanes: LaneSessionDriver;
} {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Epic revision gating",
        permissionRole: "editor",
      }),
    ),
  });
  const options = {
    epicId: EPIC_ID,
    userId: VIEWER_ID,
    factories: lanes.factories,
    writeCommand: null,
  };
  const handle = queuedBridge
    ? openStoreForTestWithQueuedBridge(options)
    : openStoreForTestAtHost(options, hostId);
  return { handle, lanes };
}

/** A fresh open-epic session, one "generation", served on the lanes with no chats. */
function newSession(queuedBridge: boolean, hostId: string): OpenedStoreForTest {
  const { handle, lanes } = openUnservedSession(queuedBridge, hostId);
  lanes.serve(
    laneTask({ title: "Epic revision gating", permissionRole: "editor" }),
  );
  return handle;
}

interface HandlerBox<Req, Res> {
  // `| Promise<Res>` so a case can hold a dispatch in flight (R8's
  // in-flight-refetch case) without every other case's synchronous handler
  // having to wrap its answer.
  impl: (params: Req) => Res | Promise<Res>;
}

interface Fixture {
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly handle: OpenedStoreForTest;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly chatHandler: HandlerBox<ChatListRequest, ChatListResponse>;
  readonly targetRequests: Array<readonly string[]>;
  readonly targetRequestProjectedIds: Array<readonly string[]>;
  readonly targetRedirects: {
    value: Array<{ chatId: string; publicationChatId: string }>;
  };
  readonly targetFailure: { value: boolean };
  readonly targetBeforeReply: { run: (() => Promise<void>) | null };
  readonly targetUnsupported: { value: boolean };
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

function wrapperFor(
  queryClient: QueryClient,
  handle: OpenedStoreForTest,
  client: HostClient<HostRpcRegistry>,
): (props: { readonly children: ReactNode }) => ReactNode {
  return (props) =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        EpicSessionContext.Provider,
        { value: handle },
        createElement(
          EpicSessionHostClientContext.Provider,
          { value: client },
          props.children,
        ),
      ),
    );
}

/**
 * Like {@link wrapperFor}, but reads the session handle out of a mutable box
 * on every render instead of closing over a fixed one - so a caller can swap
 * `box.current` and `rerender()` the SAME mounted hook instance onto a new
 * store, exactly as a mid-life session rebuild (self-heal, clone-not-migrate)
 * re-points a mounted tab without unmounting its consumers. The box may also
 * hold no session at all (`null`), as for a tab that renders before its epic
 * session exists.
 */
function wrapperForHandleBox(
  queryClient: QueryClient,
  box: { current: OpenedStoreForTest | null },
  client: HostClient<HostRpcRegistry>,
): (props: { readonly children: ReactNode }) => ReactNode {
  return (props) =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        EpicSessionContext.Provider,
        { value: box.current },
        createElement(
          EpicSessionHostClientContext.Provider,
          { value: client },
          props.children,
        ),
      ),
    );
}

/** Mounts the chat record-sync hook, exactly as the composer does. */
function useBothRecordSyncHooks(): void {
  useEpicSyncChatRecords(EPIC_ID);
}

function requesterForList(
  queryClient: QueryClient,
  host: HostDirectoryEntry,
  messenger: MockHostMessenger<HostRpcRegistry>,
): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => {
      if (hostId === host.hostId) return host;
      if (host.hostId === POOL_HOST_ID && hostId === HOST_ID)
        return mockLocalHostEntry;
      return null;
    },
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return spine.createRequester(host);
}

function createFixture(
  queuedBridge: boolean,
  host: HostDirectoryEntry,
): Fixture {
  const chatHandler: HandlerBox<ChatListRequest, ChatListResponse> = {
    impl: () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: null,
      chats: [],
    }),
  };
  const requestSeq = { value: 0 };
  const targetRequests: Array<readonly string[]> = [];
  const targetRequestProjectedIds: Array<readonly string[]> = [];
  const targetRedirects: Fixture["targetRedirects"] = { value: [] };
  const targetFailure = { value: false };
  const targetBeforeReply: Fixture["targetBeforeReply"] = { run: null };
  const targetUnsupported = { value: false };
  let sessionHandle: OpenedStoreForTest | null = null;
  // Keep production freshness and focus behavior in this integration harness.
  const queryClient = createAppQueryClient();
  const appQueryDefaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    ...appQueryDefaults,
    queries: { ...appQueryDefaults.queries, retryDelay: 0 },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestSeq.value += 1;
      return `req-${String(requestSeq.value)}`;
    },
    handlers: {
      "epic.listChatRecords": (params) => chatHandler.impl(params),
      "epic.chatBackupStatus": () => ({
        chats: [
          {
            chatId: "recent-backup-worker",
            durableSeq: 2,
            publishedSeq: 1,
            lastPublishedAt: Date.now() - 86_400_000,
            updatedAt: Date.now() - 60_000,
            status: "behind",
            halted: null,
          },
        ],
      }),
      "epic.listChatPublicationTargets": (params) => {
        targetRequests.push([...params.chatIds]);
        targetRequestProjectedIds.push(
          sessionHandle?.store.getState().chats.allIds ?? [],
        );
        if (targetFailure.value || targetUnsupported.value) {
          throw new HostRpcError({
            code: targetUnsupported.value ? "E_HOST_UNSUPPORTED" : "RPC_ERROR",
            message: targetUnsupported.value
              ? "Publication targets are unsupported."
              : "Temporary target read failure.",
            requestId: `req-${String(requestSeq.value)}`,
            method: "epic.listChatPublicationTargets",
            fatalDetails: null,
          });
        }
        const beforeReply = targetBeforeReply.run;
        return beforeReply === null
          ? { redirected: targetRedirects.value }
          : beforeReply().then(() => ({ redirected: targetRedirects.value }));
      },
    },
  });
  const client = requesterForList(queryClient, host, messenger);
  runtime.client = client;
  const handle = newSession(queuedBridge, host.hostId);
  sessionHandle = handle;
  recordNegotiatedHostManifest(host.hostId, {
    "epic.listChatRecords": { major: 1, minor: 7 },
  });
  return {
    client,
    queryClient,
    handle,
    messenger,
    chatHandler,
    targetRequests,
    targetRequestProjectedIds,
    targetRedirects,
    targetFailure,
    targetBeforeReply,
    targetUnsupported,
    Wrapper: wrapperFor(queryClient, handle, client),
  };
}

/**
 * The list poll's refetch: the list read again with no mutation behind it, so
 * a held stamp goes out. A mutation's invalidation
 * (`invalidateEpicChatRecords`) asks for a snapshot instead.
 */
function repollChatRecords(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    queryKey: hostQueryKeys.methodScope(HOST_ID, "epic.listChatRecords"),
  });
}

function chatCalls(
  messenger: MockHostMessenger<HostRpcRegistry>,
): ChatListRequest[] {
  return messenger.calls
    .filter((call) => call.method === "epic.listChatRecords")
    .map((call) => call.params as ChatListRequest);
}

let fixture: Fixture;
const targetRenderListeners = new Set<() => void>();

/** Await a request or a projection update while retaining the caller's assertions. */
async function waitForRecordEvent(assertion: () => void): Promise<void> {
  await waitForRecordEventOn(assertion, fixture.handle);
}

async function waitForRecordEventOn(
  assertion: () => void,
  handle: OpenedStoreForTest,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let lastError = new Error("no record event satisfied the assertion");
    const check = (): void => {
      try {
        assertion();
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        return;
      }
      clearTimeout(timeout);
      stopStore();
      stopAnswers();
      stopRequests();
      stopQueries();
      targetRenderListeners.delete(check);
      resolve();
    };
    const stopStore = handle.store.subscribe(check);
    const stopAnswers = handle.store
      .getState()
      .chatRecordListAnswerSequence.subscribe(check);
    const stopRequests = fixture.messenger.subscribe(check);
    const stopQueries = fixture.queryClient.getQueryCache().subscribe(check);
    targetRenderListeners.add(check);
    const timeout = setTimeout(() => {
      stopStore();
      stopAnswers();
      stopRequests();
      stopQueries();
      targetRenderListeners.delete(check);
      reject(lastError);
    }, 1_000);
    check();
  });
}

/** Short of the list poll's cadence, and past any shorter wait a request could ride on. */
const QUIET_WINDOW_MS = 10_000;

/**
 * How many list requests `step` causes: the `expected` ones are awaited, then a
 * fake clock runs through a window a further one would arrive in. Nothing
 * signals "no further request".
 */
async function askedInTheWindowAfter(
  step: () => void,
  expected: number,
): Promise<number> {
  const before = chatCalls(fixture.messenger).length;
  const caused = (): number => chatCalls(fixture.messenger).length - before;
  vi.useFakeTimers();
  try {
    step();
    await act(async () => {
      await vi.waitFor(() => {
        expect(caused()).toBeGreaterThanOrEqual(expected);
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUIET_WINDOW_MS);
    });
  } finally {
    vi.useRealTimers();
  }
  return caused();
}

/**
 * Runs `step` under a fake clock started before it, awaits `settled` (the
 * observable effect the step causes), then advances the clock through the quiet
 * window so work the step scheduled has run before the caller asserts nothing
 * further happened.
 */
async function quietWindowAfter(
  step: () => void,
  settled: () => void,
): Promise<void> {
  vi.useFakeTimers();
  try {
    act(() => {
      step();
    });
    await act(async () => {
      await vi.waitFor(settled);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUIET_WINDOW_MS);
    });
  } finally {
    vi.useRealTimers();
  }
}

function useFixturePublicationTargets() {
  const handle = useOpenEpicHandle();
  const chatIds = useEpicChatIds();
  const chatIdsAuthoritative = useEpicChatRecordListAuthoritative();
  const chatRecordListFailed = useEpicChatRecordListFailed();
  const publicationRedirectRevision = useEpicChatPublicationRedirectRevision();
  const publicationRedirectRevisionSupported =
    useEpicChatPublicationRedirectRevisionSupported();
  const result = useChatPublicationTargets({
    client: fixture.client,
    epicId: EPIC_ID,
    chatIds,
    chatIdsAuthoritative,
    chatRecordListFailed,
    publicationRedirectRevision,
    publicationRedirectRevisionSupported,
    recordListStore: handle.store,
    enabled: true,
  });
  useEffect(() => {
    const listeners = [...targetRenderListeners];
    queueMicrotask(() => {
      for (const listener of listeners) {
        if (targetRenderListeners.has(listener)) listener();
      }
    });
  });
  return result;
}

beforeEach(() => {
  focusManager.setFocused(undefined);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
    profile: {
      userId: VIEWER_ID,
      userName: VIEWER_ID,
      email: "viewer@example.com",
    },
  });
  fixture = createFixture(false, mockLocalHostEntry);
});

afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  cleanup();
  fixture.handle.store.getState().dispose();
  runtime.client = null;
  recordStream.client = null;
  recordStream.deliver = null;
  recordStream.decodeLoss = null;
  noteRecordStream(HOST_ID, false, false);
  getOpenEpicRegistry().disposeAll();
  resetHostConnectionRegistryForTest();
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("R1 - the first dispatch holds nothing, and a snapshot's stamp is sent back verbatim", () => {
  it("sends knownRevision: null first, then the exact listStamp a snapshot carried", async () => {
    const chatStamp: RecordListStamp = {
      epoch: "E",
      revision: 7,
      touchRevision: 3,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: chatStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });

    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });

    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
      expect(
        fixture.handle.store.getState()
          .chatPublicationRedirectRevisionSupported,
      ).toBe(true);
    });
    expect(chatCalls(fixture.messenger)[0]?.knownRevision).toBeNull();

    // Wait for the FIRST answer to actually be APPLIED - not merely
    // dispatched - before invalidating: `stamp.hold` runs in the same effect
    // as the apply, and a dispatch racing ahead of it would still read `null`
    // and falsify the very claim this case exists to pin.
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain("chat-a");
    });

    repollChatRecords(fixture.queryClient);

    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(chatStamp);

    view.unmount();
  });

  it("does not publish store state for an identical snapshot while recording its separate answer identity", async () => {
    const rows = [
      chatRow({
        chatId: "chat-a",
        docResident: true,
        revision: 2,
        updatedAt: 10,
        publicId: "public-a",
        head: {
          headSha256: "a".repeat(64),
          throughRecordSeq: 3,
          publishedAt: 20,
        },
      }),
    ];
    const chatStamp: RecordListStamp = {
      epoch: "E",
      revision: 4,
      touchRevision: 1,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp: chatStamp,
      chats: rows,
    });

    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    const headKey = chatRecordKey(VIEWER_ID, HOST_ID, "chat-a");
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chatRecordHeads[headKey]).toEqual(
        rows[0]?.head,
      );
      expect(
        fixture.handle.store.getState().chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(0);
    });
    await fixture.handle.flush();

    const stateAfterFirstSnapshot = fixture.handle.store.getState();
    const answerAfterFirstSnapshot =
      stateAfterFirstSnapshot.chatRecordListAnswerSequence.getState();
    let notifications = 0;
    const unsubscribe = fixture.handle.store.subscribe(() => {
      notifications += 1;
    });

    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
      expect(
        fixture.handle.store.getState().chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(answerAfterFirstSnapshot);
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    await fixture.handle.flush();

    expect(fixture.handle.store.getState()).toBe(stateAfterFirstSnapshot);
    expect(notifications).toBe(0);

    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r2",
      listStamp: chatStamp,
      chats: rows,
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(3);
      expect(
        fixture.handle.store.getState().chatPublicationRedirectRevision,
      ).toBe("redirect-r2");
    });
    await fixture.handle.flush();

    const after = fixture.handle.store.getState();
    expect(notifications).toBe(1);
    expect(after.chats).toBe(stateAfterFirstSnapshot.chats);
    expect(after.chatRecordHeads).toBe(stateAfterFirstSnapshot.chatRecordHeads);
    expect(after.chatRecordRefs).toBe(stateAfterFirstSnapshot.chatRecordRefs);
    expect(after.chatRecordStarters).toBe(
      stateAfterFirstSnapshot.chatRecordStarters,
    );
    expect(after.chatRecordInitialPermissionModes).toBe(
      stateAfterFirstSnapshot.chatRecordInitialPermissionModes,
    );
    expect(after.evictedChatIds).toBe(stateAfterFirstSnapshot.evictedChatIds);
    expect(after.chatPublicationTargetCoverage).toBe(
      stateAfterFirstSnapshot.chatPublicationTargetCoverage,
    );

    unsubscribe();
    view.unmount();
  });
});

describe("R2 - an unchanged answer's patches move only the rows they name", () => {
  it("moves the touched rows' updatedAt, retracts nothing, and leaves other rows' identity untouched", async () => {
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: { epoch: "E", revision: 1, touchRevision: 1 },
      chats: [
        chatRow({ chatId: "chat-a", revision: 1, updatedAt: 10 }),
        chatRow({ chatId: "chat-b", revision: 1, updatedAt: 10 }),
        chatRow({ chatId: "chat-c", revision: 1, updatedAt: 10 }),
      ],
    });

    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });

    await waitForRecordEvent(() => {
      expect(
        Object.keys(fixture.handle.store.getState().chats.byId).sort(),
      ).toEqual(["chat-a", "chat-b", "chat-c"]);
    });
    const untouchedChat = fixture.handle.store.getState().chats.byId["chat-c"];

    const chatPatches: RecordListRecencyPatch[] = [
      { id: "chat-a", ownerUserId: VIEWER_ID, updatedAt: 55, revision: 2 },
      { id: "chat-b", ownerUserId: VIEWER_ID, updatedAt: 66, revision: 2 },
    ];
    fixture.chatHandler.impl = () => ({
      kind: "unchanged",
      publicationRedirectRevision: null,
      listStamp: { epoch: "E", revision: 1, touchRevision: 2 },
      touched: chatPatches,
    });
    repollChatRecords(fixture.queryClient);

    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chats.byId["chat-a"]?.updatedAt,
      ).toBe(55);
    });
    expect(
      fixture.handle.store.getState().chats.byId["chat-b"]?.updatedAt,
    ).toBe(66);
    expect(
      Object.keys(fixture.handle.store.getState().chats.byId).sort(),
    ).toEqual(["chat-a", "chat-b", "chat-c"]);
    // The untouched rows' projections are the IDENTICAL objects, not merely
    // deep-equal - an `unchanged` answer names nothing about them.
    expect(fixture.handle.store.getState().chats.byId["chat-c"]).toBe(
      untouchedChat,
    );

    view.unmount();
  });
});

describe("full record-list snapshots", () => {
  it("replaces changed rows, preserves untouched rows and clears metadata on an owner transfer", async () => {
    const head = {
      headSha256: "a".repeat(64),
      throughRecordSeq: 2,
      publishedAt: 20,
    };
    const transferring = chatRow({
      chatId: "chat-a",
      head,
      starterUserId: "starter-a",
      initialPermissionMode: "full_access",
    });
    const renamed = chatRow({ chatId: "chat-b" });
    const stable = chatRow({ chatId: "chat-c", head: { ...head } });
    const headKeyA = chatRecordKey(VIEWER_ID, HOST_ID, "chat-a");
    const headKeyB = chatRecordKey(VIEWER_ID, HOST_ID, "chat-b");
    const headKeyC = chatRecordKey(VIEWER_ID, HOST_ID, "chat-c");
    const snapshot = (chats: ChatRow[]): ChatListResponse => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp: null,
      chats,
    });
    fixture.chatHandler.impl = () => snapshot([transferring, renamed, stable]);
    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toEqual([
        "chat-a",
        "chat-b",
        "chat-c",
      ]);
    });
    await fixture.handle.flush();
    const before = fixture.handle.store.getState();
    expect(before.chatRecordHeads[headKeyA]).toEqual(head);
    expect(before.chatRecordHeads[headKeyC]).toEqual(head);
    expect(before.chatRecordStarters[headKeyA]).toBe("starter-a");
    expect(before.chatRecordInitialPermissionModes[headKeyA]).toBe(
      "full_access",
    );

    fixture.chatHandler.impl = () =>
      snapshot([
        chatRow({ chatId: "chat-a", title: "A after transfer", ownerEpoch: 1 }),
        { ...renamed, title: "B after update", revision: 2 },
        { ...stable, head: { ...head } },
      ]);
    repollChatRecords(fixture.queryClient);

    await waitForRecordEvent(() => {
      const rows = fixture.handle.store.getState().chats.byId;
      expect(rows["chat-a"]?.title).toBe("A after transfer");
      expect(rows["chat-b"]?.title).toBe("B after update");
    });
    await fixture.handle.flush();

    const after = fixture.handle.store.getState();
    expect(after.chats.allIds).toBe(before.chats.allIds);
    expect(after.chats.byId["chat-a"]).not.toBe(before.chats.byId["chat-a"]);
    expect(after.chats.byId["chat-b"]).not.toBe(before.chats.byId["chat-b"]);
    expect(after.chats.byId["chat-c"]).toBe(before.chats.byId["chat-c"]);
    expect(after.chatRecordRefs.byKey[headKeyA]).not.toBe(
      before.chatRecordRefs.byKey[headKeyA],
    );
    expect(after.chatRecordRefs.byKey[headKeyB]).not.toBe(
      before.chatRecordRefs.byKey[headKeyB],
    );
    expect(after.chatRecordRefs.byKey[headKeyC]).toBe(
      before.chatRecordRefs.byKey[headKeyC],
    );
    expect(after.chatRecordHeads[headKeyA]).toBeUndefined();
    expect(after.chatRecordStarters[headKeyA]).toBeUndefined();
    expect(after.chatRecordInitialPermissionModes[headKeyA]).toBeUndefined();
    expect(after.chatRecordHeads[headKeyC]).toBe(
      before.chatRecordHeads[headKeyC],
    );
    expect(after.chatPublicationTargetCoverage).toBe(
      before.chatPublicationTargetCoverage,
    );
    expect(after.evictedChatIds).toBe(before.evictedChatIds);
    view.unmount();
  });
});

describe("R3 - a new touchRevision is what the next dispatch carries", () => {
  it("sends the stamp from the LATEST unchanged answer, not a stale held one", async () => {
    const chatStampV1: RecordListStamp = {
      epoch: "E",
      revision: 1,
      touchRevision: 1,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: chatStampV1,
      chats: [chatRow({ chatId: "chat-a" })],
    });

    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
    });
    // Wait for the first answer to be APPLIED (see R1) before invalidating,
    // or the second dispatch can race ahead of `stamp.hold` and read `null`.
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain("chat-a");
    });

    const chatStampV2: RecordListStamp = {
      epoch: "E",
      revision: 1,
      touchRevision: 2,
    };
    // Carries a patch too, so the answer's APPLICATION (not just its
    // dispatch) is independently observable through the store - needed to
    // sequence the THIRD invalidate below after this answer actually landed.
    fixture.chatHandler.impl = () => ({
      kind: "unchanged",
      publicationRedirectRevision: null,
      listStamp: chatStampV2,
      touched: [
        { id: "chat-a", ownerUserId: VIEWER_ID, updatedAt: 123, revision: 2 },
      ],
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(chatStampV1);
    // Wait for the SECOND answer to be applied before invalidating a third
    // time, for the same race reason as above.
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chats.byId["chat-a"]?.updatedAt,
      ).toBe(123);
    });

    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(3);
    });
    expect(chatCalls(fixture.messenger)[2]?.knownRevision).toEqual(chatStampV2);

    view.unmount();
  });
});

describe("R4 - a snapshot with no revision to report keeps the client on knownRevision: null", () => {
  it("holds null after a snapshot whose listStamp is null (the @1.2 upgrade path)", async () => {
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" })],
    });

    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
      expect(fixture.handle.store.getState().chats.allIds).toContain("chat-a");
    });
    expect(chatCalls(fixture.messenger)[0]?.knownRevision).toBeNull();

    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    // Still `null`: the `@1.2` peer never gave this client a revision to
    // hold, so every dispatch keeps asking for a full snapshot - today's
    // behaviour, preserved.
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();

    view.unmount();
  });
});

describe("R5 - an epic reopen starts the new generation on knownRevision: null", () => {
  it("does not carry the previous generation's held stamp into a fresh store", async () => {
    const chatStamp: RecordListStamp = {
      epoch: "E",
      revision: 9,
      touchRevision: 1,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: chatStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });

    const viewA = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
      expect(
        fixture.handle.store.getState()
          .chatPublicationRedirectRevisionSupported,
      ).toBe(true);
    });
    expect(chatCalls(fixture.messenger)[0]?.knownRevision).toBeNull();

    // Park: unmount and release generation A's session.
    viewA.unmount();
    fixture.handle.store.getState().dispose();

    // Show: generation B, a brand-new session/store.
    const handleB = newSession(false, HOST_ID);
    expect(handleB.store.getState().chatPublicationRedirectRevision).toBeNull();
    expect(
      handleB.store.getState().chatPublicationRedirectRevisionSupported,
    ).toBeNull();
    const WrapperB = wrapperFor(fixture.queryClient, handleB, fixture.client);
    renderHook(useBothRecordSyncHooks, { wrapper: WrapperB });

    await waitForRecordEventOn(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
      expect(handleB.store.getState().chatRecordListAuthoritative).toBe(true);
      expect(
        handleB.store.getState().chatPublicationRedirectRevisionSupported,
      ).toBe(true);
    }, handleB);
    // Generation B's cache entry is fresh (a different `fenceIdentity`), so
    // its first dispatch must not inherit generation A's held stamp.
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();

    handleB.store.getState().dispose();
  });
});

describe("R7 - a session-handle swap under a MOUNTED hook also resets to null", () => {
  it("drops the previous handle's held stamp when EpicSessionContext re-points the same hook instance, with no remount", async () => {
    // Distinct from R5: R5 proves a FRESH hook instance starts at `null`,
    // which a plain ref (no identity check at all) would also satisfy. This
    // case exercises the identity comparison itself, inside a hook instance
    // that never unmounts - the self-heal / clone-not-migrate re-point that
    // swaps a mounted tab's session handle out from under its consumers.
    const stamp: RecordListStamp = {
      epoch: "E",
      revision: 5,
      touchRevision: 1,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: stamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });

    const handleBox: { current: OpenedStoreForTest } = {
      current: fixture.handle,
    };
    const WrapperBox = wrapperForHandleBox(
      fixture.queryClient,
      handleBox,
      fixture.client,
    );

    const view = renderHook(useBothRecordSyncHooks, { wrapper: WrapperBox });

    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
    });
    expect(chatCalls(fixture.messenger)[0]?.knownRevision).toBeNull();

    // Wait for the snapshot to be APPLIED (see R1) before swapping the
    // handle, so the swap cannot race ahead of `stamp.hold`.
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain("chat-a");
      expect(
        fixture.handle.store.getState()
          .chatPublicationRedirectRevisionSupported,
      ).toBe(true);
    });

    // Re-point the SAME mounted hooks onto a brand-new store - no unmount,
    // no fresh `renderHook`. The new generation's `fenceIdentity` differs, so
    // the cache key changes and TanStack mounts a fresh query on its own -
    // exactly as generation B's first read in R5 needs no explicit
    // invalidation either.
    const newHandle = newSession(false, HOST_ID);
    expect(
      newHandle.store.getState().chatPublicationRedirectRevisionSupported,
    ).toBeNull();
    handleBox.current = newHandle;
    view.rerender();

    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    // The new store generation's rows are not the ones the OLD handle's held
    // stamp describes, so the next dispatch must ask for a snapshot again -
    // this is the identity check inside `useRecordListStamp.read()`, not
    // merely "a fresh ref starts empty".
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();

    view.unmount();
    newHandle.store.getState().dispose();
  });
});

describe("external metadata waits for a revision-confirmable B list", () => {
  it("keeps B's r6 stream fact masked across a sequence-fresh r5 list and requests a full confirmation", async () => {
    const stampA: RecordListStamp = {
      epoch: "E",
      revision: 4,
      touchRevision: 1,
    };
    const stampBFirst: RecordListStamp = {
      epoch: "E",
      revision: 5,
      touchRevision: 1,
    };
    const externalA = {
      provider: "slack",
      conversationId: "conversation-a",
      title: "A's external fact",
      url: "https://app.slack.com/archives/A/p1",
    } as const;
    const externalB = {
      provider: "slack",
      conversationId: "conversation-b",
      title: "B's current external fact",
      url: "https://app.slack.com/archives/B/p2",
    } as const;
    const h1A = chatRecordSummaryV113Schema.parse({
      ...chatRow({
        chatId: "chat-seed",
        ownerUserId: "env_team",
        originHostId: HOST_ID,
        origin: "own",
        visibility: "task",
        revision: 4,
        parentChatId: "bot-chat",
        title: "A's H1",
      }),
      threadOf: "bot-chat",
      chatKind: "thread",
      external: externalA,
    });
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: stampA,
      chats: [upgradedFromV113(h1A)],
    });
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.listChatRecords": epicListChatRecordsV113.schemaVersion,
    });

    const store = fixture.handle.store;
    const bList = Promise.withResolvers<ChatListResponse>();
    const bDispatchSeq = { value: -1 };
    const h1B = chatRecordSummaryV113Schema.parse({
      ...h1A,
      revision: 6,
      title: "B H1 r6 stream",
      external: externalB,
    });
    const { docResident: _home, evicted: _evicted, ...streamFields } = h1B;
    const bH1Delta: ChatRecordSummaryStreamV112 =
      chatRecordSummaryStreamV112Schema.parse({
        ...streamFields,
        head: null,
      });
    const streamSeq = { value: -1 };
    const beforeBDeltaSeq = { value: -1 };
    const bDeltaFired = { value: false };
    const useHookWithBDelta = (): void => {
      useEpicSyncChatRecords(EPIC_ID);
      const viewerId = useAuthStore((state) => state.profile?.userId);
      useLayoutEffect(() => {
        if (viewerId !== "viewer-b" || bDeltaFired.value) return;
        bDeltaFired.value = true;
        beforeBDeltaSeq.value = store.getState().peekChatIngestSeq();
        store.getState().applyChatRecordDeltas([
          {
            kind: "upsert",
            epicId: EPIC_ID,
            record: bH1Delta,
          },
        ]);
        streamSeq.value = store.getState().peekChatIngestSeq();
      }, [viewerId]);
    };
    const view = renderHook(useHookWithBDelta, {
      wrapper: fixture.Wrapper,
    });

    try {
      await waitForRecordEvent(() => {
        expect(store.getState().chats.byId["chat-seed"]?.external).toEqual(
          externalA,
        );
        expect(chatCalls(fixture.messenger)).toHaveLength(1);
      });

      // The same live store moves A→B. Deliver B's current r6 fact inside the
      // auth transition, before React can dispatch B's first list request.
      fixture.chatHandler.impl = () => {
        bDispatchSeq.value = store.getState().peekChatIngestSeq();
        return bList.promise;
      };
      act(() => {
        useAuthStore.setState({
          contextMetadata: { userId: "viewer-b", username: "viewer-b" },
          profile: {
            userId: "viewer-b",
            userName: "viewer-b",
            email: "viewer-b@example.com",
          },
        });
      });

      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(2);
      });
      expect(bDeltaFired.value).toBe(true);
      expect(streamSeq.value).toBeGreaterThan(beforeBDeltaSeq.value);
      expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();
      expect(bDispatchSeq.value).toBe(streamSeq.value);
      // An environment-owned own row is not visible to B until B's first full
      // list answers; its stream fact cannot bypass answeredForViewer.
      expect(store.getState().chats.byId["chat-seed"]).toBeUndefined();

      // B's first GET is sequence-fresh, but its compatible legacy H1/r5 row
      // is rejected by the registry revision guard because the store holds r6.
      const h1B5Legacy = chatRecordSummaryV113Schema.parse({
        ...h1B,
        revision: 5,
        title: "B H1 r5 legacy list",
        external: undefined,
      });
      bList.resolve({
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: stampBFirst,
        chats: [upgradedFromV113(h1B5Legacy)],
      });
      await waitForRecordEvent(() => {
        expect(store.getState().chatSnapshotIncompleteSeq).toBe(1);
        expect(store.getState().chats.byId["chat-seed"]).toMatchObject({
          title: "B H1 r6 stream",
          hostId: HOST_ID,
          parentId: "bot-chat",
          external: undefined,
        });
      });
      expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();

      // A push stamp arriving after the incomplete list cannot launder its
      // rejected row. The next actual B poll must still request a full list.
      publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 6 }, null);
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
      fixture.chatHandler.impl = () => ({
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: { epoch: "E", revision: 6, touchRevision: 1 },
        chats: [
          upgradedFromV113(
            chatRecordSummaryV113Schema.parse({
              ...h1B,
              title: "B H1 r6 stream",
            }),
          ),
        ],
      });
      repollChatRecords(fixture.queryClient);
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(3);
      });
      expect(chatCalls(fixture.messenger)[2]?.knownRevision).toBeNull();
      await waitForRecordEvent(() => {
        expect(store.getState().chats.byId["chat-seed"]).toMatchObject({
          title: "B H1 r6 stream",
          hostId: HOST_ID,
          parentId: "bot-chat",
          external: externalB,
        });
      });
    } finally {
      view.unmount();
      bList.resolve({
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: null,
        chats: [],
      });
    }
  });
});

describe("R8 - an answer the store did not take whole does not license `unchanged`", () => {
  it("returns to knownRevision: null after a delta fence-skips the answer's copy of a row", async () => {
    // THE MOST REACHABLE VARIANT, end to end: one push delta racing one
    // in-flight poll, no lost frame and no unusual timing. The delta renames a
    // chat the store already holds with its home stated, so it is a COMPLETE
    // apply (the home rides forward) and nothing repairs it at once. The answer
    // carries the row at the SAME revision the delta did - a fresher read of the
    // same registry row, not a staler one - so rule 1's carried half skips it.
    //
    // What must NOT happen: the stamp being held anyway. The skipped copy was
    // never applied, so a later `unchanged` would vouch for rows this client
    // does not hold.
    const stampBefore: RecordListStamp = {
      epoch: "E",
      revision: 4,
      touchRevision: 1,
    };
    const stampAfter: RecordListStamp = {
      epoch: "E",
      revision: 5,
      touchRevision: 1,
    };
    const stampRepaired: RecordListStamp = {
      epoch: "E",
      revision: 6,
      touchRevision: 1,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: stampBefore,
      chats: [chatRow({ chatId: "chat-seed", docResident: false })],
    });

    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain(
        "chat-seed",
      );
    });

    // The second dispatch: a rename of the held chat lands IN FLIGHT (applied
    // from inside the handler, which runs after `captureRequestContext` has
    // read the fence). The stream row cannot state the home, and nothing needs
    // it to: the held row's home is carried forward.
    const deltaSent = { value: false };
    fixture.chatHandler.impl = () => {
      if (!deltaSent.value) {
        deltaSent.value = true;
        const {
          docResident: _home,
          evicted: _evicted,
          ...streamRow
        } = chatRow({
          chatId: "chat-seed",
          revision: 9,
          title: "renamed",
        });
        fixture.handle.store.getState().applyChatRecordDeltas([
          {
            kind: "upsert",
            epicId: EPIC_ID,
            record: streamRow,
          },
        ]);
      }
      return {
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: stampAfter,
        chats: [
          chatRow({
            chatId: "chat-seed",
            revision: 9,
            title: "renamed",
            docResident: false,
          }),
        ],
      };
    };
    repollChatRecords(fixture.queryClient);
    // The barrier, and a claim in its own right: waiting on the projected
    // INCOMPLETE counter is what proves the second answer was applied (a title
    // wait would be satisfied by the delta alone, and the invalidate below
    // would then cancel the very answer this case is about).
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chatSnapshotIncompleteSeq).toBe(1);
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(stampBefore);

    // THE CLAIM. This answer's rows are not the rows the store holds, so its
    // stamp is not this client's to send.
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: stampRepaired,
      chats: [
        chatRow({
          chatId: "chat-seed",
          revision: 9,
          title: "renamed",
          docResident: false,
        }),
      ],
    });
    const beforeRepair = fixture.handle.store
      .getState()
      .chatRecordListAnswerSequence.getState();
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(3);
    });
    expect(chatCalls(fixture.messenger)[2]?.knownRevision).toBeNull();

    // Self-healing ONCE. A complete apply is held again, so the gating that
    // costs this one extra snapshot is not disabled for the session.
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chats.byId["chat-seed"]?.title,
      ).toBe("renamed");
      expect(
        fixture.handle.store.getState().chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(beforeRepair);
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(4);
    });
    expect(chatCalls(fixture.messenger)[3]?.knownRevision).toEqual(
      stampRepaired,
    );

    view.unmount();
  });
});

/**
 * `useRecordListStreamStamp` keeps a held stamp current from the PUSH
 * channel (`publishRecordListDeltaStamp`), so an ordinary change stops costing
 * a snapshot. These cases publish directly on the per-epic channel
 * because the harness has no ChatRecordsStreamMount.
 *
 * Downstream of R8, and the pairing is the point: R8 decides when a stamp may
 * be HELD at all, and this one advances a held stamp without a read.
 * A stamp this client should have dropped is a stamp the push channel would
 * then keep alive indefinitely.
 */
describe("R10 - the push stream's stamp", () => {
  it("keeps a stream successor and an unchanged answer's touch after an in-flight poll", async () => {
    const stampS5: RecordListStamp = {
      epoch: "E",
      revision: 5,
      touchRevision: 5,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: stampS5,
      chats: [
        chatRow({ chatId: "chat-a", revision: 1, updatedAt: 10 }),
        chatRow({ chatId: "chat-b", revision: 1, title: "Before delta" }),
      ],
    });
    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain("chat-b");
    });
    await fixture.handle.flush();

    const reply = Promise.withResolvers<ChatListResponse>();
    fixture.chatHandler.impl = () => reply.promise;
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(stampS5);

    const {
      docResident: _home,
      evicted: _evicted,
      ...streamRow
    } = chatRow({ chatId: "chat-b", revision: 2, title: "From the stream" });
    const delta: ChatRecordDelta = {
      kind: "upsert",
      epicId: EPIC_ID,
      record: streamRow,
    };
    fixture.handle.store.getState().applyChatRecordDeltas([delta]);
    fixture.handle.store
      .getState()
      .applyChatRecordRefDeltas([delta], VIEWER_ID);
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 6 }, null);
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.byId["chat-b"]?.title).toBe(
        "From the stream",
      );
    });
    reply.resolve({
      kind: "unchanged",
      publicationRedirectRevision: null,
      listStamp: { epoch: "E", revision: 5, touchRevision: 6 },
      touched: [
        { id: "chat-a", ownerUserId: VIEWER_ID, updatedAt: 55, revision: 2 },
      ],
    });
    await waitForRecordEvent(() => {
      const state = fixture.handle.store.getState();
      expect(state.chats.byId["chat-a"]?.updatedAt).toBe(55);
      expect(state.chats.byId["chat-b"]?.title).toBe("From the stream");
    });
    await fixture.handle.flush();

    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(3);
    });
    expect(chatCalls(fixture.messenger)[2]?.knownRevision).toEqual({
      epoch: "E",
      revision: 6,
      touchRevision: 6,
    });

    view.unmount();
  });

  it("re-asks without a stamp when a non-contiguous push overtakes an unchanged poll", async () => {
    const stampS5: RecordListStamp = {
      epoch: "E",
      revision: 5,
      touchRevision: 5,
    };
    const initialAnswer: ChatListResponse = {
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: stampS5,
      chats: [chatRow({ chatId: "chat-a", revision: 1, updatedAt: 10 })],
    };
    fixture.chatHandler.impl = () => initialAnswer;
    const firstView = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    const lateAnswer = Promise.withResolvers<ChatListResponse>();
    const heldRepair = Promise.withResolvers<ChatListResponse>();
    const repairAnswer: ChatListResponse = {
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: { epoch: "E", revision: 7, touchRevision: 6 },
      chats: [
        chatRow({
          chatId: "chat-a",
          revision: 3,
          updatedAt: 55,
          title: "Recovered at E7",
        }),
      ],
    };
    const secondQueryClient = createAppQueryClient();
    let unmountSecond = (): void => undefined;

    try {
      await waitForRecordEvent(() => {
        expect(fixture.handle.store.getState().chats.allIds).toContain(
          "chat-a",
        );
        expect(chatCalls(fixture.messenger)).toHaveLength(1);
      });
      await fixture.handle.flush();

      fixture.chatHandler.impl = (params) =>
        params.knownRevision === null ? heldRepair.promise : lateAnswer.promise;
      const secondView = renderHook(useBothRecordSyncHooks, {
        wrapper: wrapperFor(secondQueryClient, fixture.handle, fixture.client),
      });
      unmountSecond = secondView.unmount;
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(2);
      });
      expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(stampS5);

      // A distinct cache lets the first tab's corrective refetch leave this
      // already-dispatched E5 answer in flight for the second tab.
      publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 7 }, null);
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(3);
      });
      expect(chatCalls(fixture.messenger)[2]?.knownRevision).toBeNull();

      lateAnswer.resolve({
        kind: "unchanged",
        publicationRedirectRevision: null,
        listStamp: { epoch: "E", revision: 5, touchRevision: 6 },
        touched: [
          { id: "chat-a", ownerUserId: VIEWER_ID, updatedAt: 55, revision: 2 },
        ],
      });
      await waitForRecordEvent(() => {
        expect(
          fixture.handle.store.getState().chats.byId["chat-a"]?.updatedAt,
        ).toBe(55);
      });

      // Both caches share a HostClient. Its request queue can send the
      // second unstamped read only after the first one settles.
      heldRepair.resolve(repairAnswer);
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(4);
        expect(
          fixture.handle.store.getState().chats.byId["chat-a"]?.title,
        ).toBe("Recovered at E7");
      });
      expect(chatCalls(fixture.messenger)[3]?.knownRevision).toBeNull();
    } finally {
      lateAnswer.resolve(repairAnswer);
      heldRepair.resolve(repairAnswer);
      firstView.unmount();
      unmountSecond();
      secondQueryClient.clear();
    }
  });

  it("does not carry a held revision into an unchanged answer from another epoch", async () => {
    const stampE5: RecordListStamp = {
      epoch: "E",
      revision: 5,
      touchRevision: 5,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: stampE5,
      chats: [chatRow({ chatId: "chat-a", revision: 1, updatedAt: 10 })],
    });
    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chats.byId["chat-a"]?.updatedAt,
      ).toBe(10);
    });
    await fixture.handle.flush();

    const reply = Promise.withResolvers<ChatListResponse>();
    fixture.chatHandler.impl = () => reply.promise;
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(stampE5);

    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 6 }, null);
    // A real host must answer with a snapshot when the request's epoch is
    // obsolete. This defensive unchanged answer checks that the client never
    // compares or carries a revision across epochs.
    reply.resolve({
      kind: "unchanged",
      publicationRedirectRevision: null,
      listStamp: { epoch: "F", revision: 5, touchRevision: 6 },
      touched: [
        { id: "chat-a", ownerUserId: VIEWER_ID, updatedAt: 55, revision: 2 },
      ],
    });
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chats.byId["chat-a"]?.updatedAt,
      ).toBe(55);
    });
    await fixture.handle.flush();

    publishRecordListDeltaStamp(EPIC_ID, { epoch: "F", revision: 7 }, null);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(3);
    });
    expect(chatCalls(fixture.messenger)[2]?.knownRevision).toBeNull();

    view.unmount();
  });

  it("advances the held stamp on the immediate successor, with no refetch, and the next dispatch carries it", async () => {
    const chatStamp: RecordListStamp = {
      epoch: "E",
      revision: 1,
      touchRevision: 3,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: chatStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });

    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain("chat-a");
    });

    // The immediate successor: same epoch, `held.revision + 1`.
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 2 }, null);
    // No refetch fires from the publish alone - `publish` is synchronous, so
    // if a refetch had been queued it would already have been dispatched by
    // the time this assertion runs.
    expect(chatCalls(fixture.messenger)).toHaveLength(1);

    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    // The advanced revision, with `touchRevision` carried through UNCHANGED -
    // the delta reports a list change, never a quiet write.
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual({
      epoch: "E",
      revision: 2,
      touchRevision: 3,
    });

    view.unmount();
  });

  it("triggers exactly one refetch for a delta at held + 2 - a gap, not a jump to follow", async () => {
    const chatStamp: RecordListStamp = {
      epoch: "E",
      revision: 1,
      touchRevision: 1,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: chatStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });

    renderHook(useBothRecordSyncHooks, { wrapper: fixture.Wrapper });
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain("chat-a");
    });

    // A gap: `held.revision + 2`, not the immediate successor. The in-between
    // change is exactly what this client has no other way to learn about, so
    // the rule must re-read rather than silently skip it.
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 3 }, null);

    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    // Settle and assert no THIRD dispatch follows from the same publish.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(chatCalls(fixture.messenger)).toHaveLength(2);
  });

  it("triggers exactly one refetch when the epoch differs, even though the revision happens to equal held + 1", async () => {
    const chatStamp: RecordListStamp = {
      epoch: "E",
      revision: 1,
      touchRevision: 1,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: chatStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });

    renderHook(useBothRecordSyncHooks, { wrapper: fixture.Wrapper });
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain("chat-a");
    });

    // Revisions from two epochs do not compare - this is a host restart or a
    // re-hydrate, not "the very next change", however the bare number reads.
    publishRecordListDeltaStamp(
      EPIC_ID,
      { epoch: "OTHER-EPOCH", revision: 2 },
      null,
    );

    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();
  });

  it("a plane holding null ignores a delta entirely: no refetch, nothing held", async () => {
    // The `@1.2` upgrade path (R4): a snapshot with no revision to report
    // leaves the plane on `knownRevision: null`, which already asks for a
    // snapshot on every dispatch - a delta has nothing to tell it.
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" })],
    });

    renderHook(useBothRecordSyncHooks, { wrapper: fixture.Wrapper });
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain("chat-a");
    });

    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 2 }, null);
    // Settle any microtask a (wrongly) queued refetch would need.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(chatCalls(fixture.messenger)).toHaveLength(1);

    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();
  });

  it("a second delta arriving while the gap's refetch is still in flight triggers no further refetch - the stamp was dropped", async () => {
    const chatStamp: RecordListStamp = {
      epoch: "E",
      revision: 1,
      touchRevision: 1,
    };
    const refetchLatch: { resolve: (() => void) | null } = { resolve: null };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: chatStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });

    renderHook(useBothRecordSyncHooks, { wrapper: fixture.Wrapper });
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain("chat-a");
    });

    // The refetch this gap triggers will hang until `refetchLatch.resolve` runs.
    fixture.chatHandler.impl = () =>
      new Promise((resolve) => {
        refetchLatch.resolve = () => {
          resolve({
            kind: "snapshot",
            publicationRedirectRevision: null,
            listStamp: { epoch: "E", revision: 3, touchRevision: 1 },
            chats: [chatRow({ chatId: "chat-a" })],
          });
        };
      });

    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 3 }, null);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    expect(refetchLatch.resolve).not.toBeNull();

    // A second delta lands while the first refetch is still in flight. The
    // stamp was already dropped to `null` by the first one, so this must find
    // `currentStamp === null` and do nothing - no third dispatch.
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 4 }, null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(chatCalls(fixture.messenger)).toHaveLength(2);

    refetchLatch.resolve?.();
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chats.byId["chat-a"],
      ).toBeDefined();
    });
    // Still exactly two dispatches once the in-flight refetch resolves.
    expect(chatCalls(fixture.messenger)).toHaveLength(2);
  });

  it("does not advance a stamp the store's incomplete apply already invalidated - the push channel cannot launder a dropped stamp", async () => {
    // THE SEAM BETWEEN R8 AND THIS SUITE, and the one neither covers alone.
    // R8 proves an incomplete apply makes the next DISPATCH send `null`. This
    // proves the push channel cannot undo that: a delta arriving in between
    // finds `read()` already refusing the stamp and so has nothing to move,
    // and the snapshot R8's decline buys is still asked for.
    //
    // Without it the two mechanisms compose into the failure neither has on
    // its own - a stamp dropped for an incomplete apply, then re-advanced by
    // the very next delta and sent as though it described rows this client
    // holds. Ablating the counter check in `read` fails exactly here, with
    // `{E, 6}` going out in place of `null`.
    const stampBefore: RecordListStamp = {
      epoch: "E",
      revision: 4,
      touchRevision: 1,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: stampBefore,
      chats: [chatRow({ chatId: "chat-seed", docResident: false })],
    });

    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain(
        "chat-seed",
      );
    });

    // Same race as R8: a rename of the held chat lands from inside the
    // handler, so the answer's copy of the row is held back by the
    // request-time fence.
    const deltaSent = { value: false };
    fixture.chatHandler.impl = () => {
      if (!deltaSent.value) {
        deltaSent.value = true;
        const { docResident: _home, ...streamRow } = chatRow({
          chatId: "chat-seed",
          revision: 9,
          title: "renamed",
        });
        fixture.handle.store.getState().applyChatRecordDeltas([
          {
            kind: "upsert",
            epicId: EPIC_ID,
            record: streamRow,
          },
        ]);
      }
      return {
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: { epoch: "E", revision: 5, touchRevision: 1 },
        chats: [
          chatRow({
            chatId: "chat-seed",
            revision: 9,
            title: "renamed",
            docResident: false,
          }),
        ],
      };
    };
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chatSnapshotIncompleteSeq).toBe(1);
    });

    // The immediate successor of the stamp that answer carried. Under a
    // re-binding `advance` this would be held as `{E, 6}` and sent.
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 6 }, null);

    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(3);
    });
    // THE CLAIM: still `null`. The delta moved nothing, because there was no
    // valid stamp for it to move.
    expect(chatCalls(fixture.messenger)[2]?.knownRevision).toBeNull();

    view.unmount();
  });
});

describe("publication targets follow the real chat-record revision", () => {
  it("refetches a stale supported target answer when the record revision is null", async () => {
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    fixture.targetRedirects.value = [
      { chatId: "chat-a", publicationChatId: "published-null-revision" },
    ];
    const recordView = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    const sidebarTargets = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });

    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toEqual(["chat-a"]);
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
      expect(
        fixture.handle.store.getState().chatPublicationRedirectRevision,
      ).toBeNull();
      expect(
        fixture.handle.store.getState()
          .chatPublicationRedirectRevisionSupported,
      ).toBe(true);
      expect(fixture.targetRequests).toEqual([["chat-a"]]);
      expect(sidebarTargets.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-null-revision" },
      ]);
      expect(sidebarTargets.result.current.isFetching).toBe(false);
    });
    const stableTargetKey = [
      ...queryKeys.hostMethod<
        HostRpcRegistry,
        "epic.listChatPublicationTargets"
      >(HOST_ID, "epic.listChatPublicationTargets", {
        epicId: EPIC_ID,
        chatIds: [],
      }),
      VIEWER_ID,
    ] as const;
    expect(
      fixture.queryClient.getQueryState(stableTargetKey)?.dataUpdateCount,
    ).toBe(1);

    vi.useFakeTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_001);
    });
    const paletteTargets = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });
    await vi.waitFor(() => {
      expect(fixture.targetRequests).toEqual([["chat-a"], ["chat-a"]]);
      expect(paletteTargets.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-null-revision" },
      ]);
      expect(paletteTargets.result.current.isFetching).toBe(false);
      expect(
        fixture.queryClient.getQueryState(stableTargetKey)?.fetchStatus,
      ).toBe("idle");
      expect(
        fixture.queryClient.getQueryState(stableTargetKey)?.dataUpdateCount,
      ).toBe(2);
    });

    paletteTargets.unmount();
    sidebarTargets.unmount();
    recordView.unmount();
  });

  it("refetches a stale supported target answer after a record-list failure", async () => {
    vi.useFakeTimers();
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    fixture.targetRedirects.value = [
      { chatId: "chat-a", publicationChatId: "published-r1" },
    ];
    const recordView = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    const sidebarTargets = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });

    await vi.waitFor(() => {
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
      expect(
        fixture.handle.store.getState().chatPublicationRedirectRevision,
      ).toBe("redirect-r1");
      expect(
        fixture.handle.store.getState()
          .chatPublicationRedirectRevisionSupported,
      ).toBe(true);
      expect(fixture.targetRequests).toEqual([["chat-a"]]);
      expect(sidebarTargets.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-r1" },
      ]);
      expect(sidebarTargets.result.current.isFetching).toBe(false);
    });
    const stableTargetKey = [
      ...queryKeys.hostMethod<
        HostRpcRegistry,
        "epic.listChatPublicationTargets"
      >(HOST_ID, "epic.listChatPublicationTargets", {
        epicId: EPIC_ID,
        chatIds: [],
      }),
      VIEWER_ID,
    ] as const;
    expect(
      fixture.queryClient.getQueryState(stableTargetKey)?.dataUpdateCount,
    ).toBe(1);

    fixture.chatHandler.impl = () => {
      throw new HostRpcError({
        code: "RPC_ERROR",
        message: "The record list is temporarily unavailable.",
        requestId: "req-record-list-failure-after-target-answer",
        method: "epic.listChatRecords",
        fatalDetails: null,
      });
    };
    repollChatRecords(fixture.queryClient);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(chatCalls(fixture.messenger)).toHaveLength(4);
    expect(fixture.handle.store.getState().chatRecordListFailed).toBe(true);
    expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
      true,
    );
    expect(
      fixture.handle.store.getState().chatPublicationRedirectRevision,
    ).toBe("redirect-r1");
    expect(
      fixture.handle.store.getState().chatPublicationRedirectRevisionSupported,
    ).toBe(true);
    recordView.unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_001);
    });
    const paletteTargets = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });
    await vi.waitFor(() => {
      expect(fixture.targetRequests).toEqual([["chat-a"], ["chat-a"]]);
      expect(paletteTargets.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-r1" },
      ]);
      expect(paletteTargets.result.current.isFetching).toBe(false);
      expect(
        fixture.queryClient.getQueryState(stableTargetKey)?.fetchStatus,
      ).toBe("idle");
      expect(
        fixture.queryClient.getQueryState(stableTargetKey)?.dataUpdateCount,
      ).toBe(2);
    });

    paletteTargets.unmount();
    sidebarTargets.unmount();
  });

  it("reuses the supported target answer after same-revision chat adoption and a late palette mount", async () => {
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    fixture.targetRedirects.value = [
      { chatId: "chat-a", publicationChatId: "published-r1" },
    ];
    const recordView = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    const sidebarTargets = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });

    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toEqual(["chat-a"]);
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
      expect(
        fixture.handle.store.getState().chatPublicationRedirectRevision,
      ).toBe("redirect-r1");
      expect(
        fixture.handle.store.getState()
          .chatPublicationRedirectRevisionSupported,
      ).toBe(true);
      expect(fixture.targetRequests).toEqual([["chat-a"]]);
      expect(sidebarTargets.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-r1" },
      ]);
      expect(sidebarTargets.result.current.isFetching).toBe(false);
    });

    const stableTargetKey = [
      ...queryKeys.hostMethod<
        HostRpcRegistry,
        "epic.listChatPublicationTargets"
      >(HOST_ID, "epic.listChatPublicationTargets", {
        epicId: EPIC_ID,
        chatIds: [],
      }),
      VIEWER_ID,
    ] as const;
    expect(
      fixture.queryClient.getQueryState(stableTargetKey)?.dataUpdateCount,
    ).toBe(1);
    expect(
      fixture.queryClient.getDefaultOptions().queries?.refetchOnWindowFocus,
    ).toBe(false);
    expect(
      fixture.queryClient.getDefaultOptions().queries?.refetchOnReconnect,
    ).toBe(false);

    vi.useFakeTimers();
    const firstAnswerAt = Date.now();
    act(() => focusManager.setFocused(false));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(65_000);
    });
    const callsBeforeAdoption = chatCalls(fixture.messenger).length;
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" }), chatRow({ chatId: "chat-b" })],
    });
    repollChatRecords(fixture.queryClient);
    await vi.waitFor(() => {
      expect(chatCalls(fixture.messenger).length).toBeGreaterThan(
        callsBeforeAdoption,
      );
      expect(fixture.handle.store.getState().chats.allIds).toEqual([
        "chat-a",
        "chat-b",
      ]);
      expect(
        fixture.handle.store.getState().chatPublicationRedirectRevision,
      ).toBe("redirect-r1");
    });
    expect(fixture.targetRequests).toEqual([["chat-a"]]);

    const remainingTimeToPaletteMount = 458_540 - (Date.now() - firstAnswerAt);
    expect(remainingTimeToPaletteMount).toBeGreaterThan(300_000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(remainingTimeToPaletteMount);
    });
    const paletteMountAt = Date.now();
    expect(paletteMountAt - firstAnswerAt).toBe(458_540);
    expect(fixture.handle.store.getState().chats.allIds).toEqual([
      "chat-a",
      "chat-b",
    ]);
    expect(
      fixture.handle.store.getState().chatPublicationRedirectRevision,
    ).toBe("redirect-r1");

    const paletteTargets = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });
    await vi.waitFor(() => {
      expect(paletteTargets.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-r1" },
      ]);
      expect(paletteTargets.result.current.isFetching).toBe(false);
      expect(
        fixture.queryClient.getQueryState(stableTargetKey)?.fetchStatus,
      ).toBe("idle");
      expect(
        fixture.queryClient.getQueryState(stableTargetKey)?.dataUpdateCount,
      ).toBe(1);
    });
    expect(fixture.targetRequests).toEqual([["chat-a"]]);

    act(() => {
      window.dispatchEvent(new Event("focus"));
      focusManager.setFocused(true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_001);
    });
    expect(focusManager.isFocused()).toBe(true);
    expect(fixture.targetRequests).toEqual([["chat-a"]]);
    expect(
      fixture.queryClient.getQueryState(stableTargetKey)?.fetchStatus,
    ).toBe("idle");
    expect(
      fixture.queryClient.getQueryState(stableTargetKey)?.dataUpdateCount,
    ).toBe(1);

    paletteTargets.unmount();
    sidebarTargets.unmount();
    recordView.unmount();
  });

  it("lists a migrated document-resident chat and gates its registry writes", async () => {
    const chatId = "chat-doc-resident";
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: null,
      chats: [chatRow({ chatId, revision: 0, docResident: true })],
    });
    renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });

    await waitForRecordEvent(() => {
      const state = fixture.handle.store.getState();
      expect(state.chatRecordListAuthoritative).toBe(true);
      expect(state.chats.byId[chatId]).toMatchObject({
        docResident: true,
        settings: null,
      });
    });
    expect(chatCalls(fixture.messenger)).toMatchObject([
      { epicId: EPIC_ID, hasDocReplica: false },
    ]);
    expect(
      resolveChatWriteRoute({
        chatsById: fixture.handle.store.getState().chats.byId,
        isChatRow: true,
        nodeId: chatId,
      }),
    ).toBe("unavailable");
  });

  it("keeps the listed rows and their redirect slot when a later list refresh is unsupported", async () => {
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    fixture.targetRedirects.value = [
      { chatId: "chat-a", publicationChatId: "published-stable" },
    ];
    const recordAndTargets = renderHook(
      () => {
        useEpicSyncChatRecords(EPIC_ID);
        return useFixturePublicationTargets();
      },
      { wrapper: fixture.Wrapper },
    );
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
      expect(
        fixture.handle.store.getState()
          .chatPublicationRedirectRevisionSupported,
      ).toBe(true);
      expect(fixture.targetRequests).toEqual([["chat-a"]]);
      expect(recordAndTargets.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-stable" },
      ]);
      expect(recordAndTargets.result.current.isFetching).toBe(false);
    });

    const stableTargetKey = [
      ...queryKeys.hostMethod<
        HostRpcRegistry,
        "epic.listChatPublicationTargets"
      >(HOST_ID, "epic.listChatPublicationTargets", {
        epicId: EPIC_ID,
        chatIds: [],
      }),
      VIEWER_ID,
    ] as const;
    expect(fixture.queryClient.getQueryData(stableTargetKey)).toBeDefined();

    fixture.targetRedirects.value = [
      { chatId: "chat-a", publicationChatId: "published-legacy" },
    ];
    fixture.chatHandler.impl = () => {
      throw new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "This host no longer serves the record list.",
        requestId: "req-unsupported-chat-refresh",
        method: "epic.listChatRecords",
        fatalDetails: null,
      });
    };
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
      const state = fixture.handle.store.getState();
      expect(state.chatRecordListAuthoritative).toBe(true);
      expect(state.chatRecordListFailed).toBe(true);
      expect(state.chatPublicationRedirectRevisionSupported).toBe(true);
      expect(state.chats.allIds).toEqual(["chat-a"]);
      expect(fixture.targetRequests).toEqual([["chat-a"]]);
      expect(recordAndTargets.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-stable" },
      ]);
      expect(recordAndTargets.result.current.isFetching).toBe(false);
    });
    expect(fixture.queryClient.getQueryData(stableTargetKey)).toBeDefined();
    recordAndTargets.unmount();
  });

  it("keeps negotiated redirect support when a transient list failure settles", async () => {
    vi.useFakeTimers();
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    const recordView = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    await vi.waitFor(() => {
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
      expect(
        fixture.handle.store.getState()
          .chatPublicationRedirectRevisionSupported,
      ).toBe(true);
    });
    const answerSequence = fixture.handle.store
      .getState()
      .chatRecordListAnswerSequence.getState();

    fixture.chatHandler.impl = () => {
      throw new HostRpcError({
        code: "RPC_ERROR",
        message: "A transient record-list failure.",
        requestId: "req-transient-chat-list",
        method: "epic.listChatRecords",
        fatalDetails: null,
      });
    };
    repollChatRecords(fixture.queryClient);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(chatCalls(fixture.messenger)).toHaveLength(4);
    expect(fixture.handle.store.getState().chatRecordListFailed).toBe(true);
    expect(
      fixture.handle.store.getState().chatPublicationRedirectRevisionSupported,
    ).toBe(true);
    expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
      true,
    );
    expect(
      fixture.handle.store.getState().chatRecordListAnswerSequence.getState(),
    ).toBe(answerSequence);
    recordView.unmount();
  });

  it("settles a returning viewer's cached terminal error after resetting the store", async () => {
    vi.useFakeTimers();
    const snapshot: ChatListResponse = {
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: null,
      chats: [],
    };
    const listError = new HostRpcError({
      code: "RPC_ERROR",
      message: "The record list is unavailable.",
      requestId: "req-returning-viewer",
      method: "epic.listChatRecords",
      fatalDetails: null,
    });
    const switchViewer = (userId: string): void => {
      act(() => {
        useAuthStore.setState({
          contextMetadata: { userId, username: userId },
          profile: { userId, userName: userId, email: "viewer@example.com" },
        });
        expect(fixture.handle.store.getState().chatRecordListFailed).toBe(
          false,
        );
        expect(
          fixture.handle.store.getState()
            .chatPublicationRedirectRevisionSupported,
        ).toBeNull();
      });
    };
    const store = fixture.handle.store;
    const listKey = queryKeys.hostMethodScope(HOST_ID, "epic.listChatRecords");
    fixture.chatHandler.impl = () => snapshot;
    const view = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    for (const viewer of [VIEWER_ID, "viewer-b"]) {
      fixture.chatHandler.impl = () => snapshot;
      if (viewer !== VIEWER_ID) switchViewer(viewer);
      await vi.waitFor(() => {
        expect(store.getState().chatRecordListAuthoritative).toBe(true);
        expect(
          store.getState().chatRecordListAnswerSequence.getState(),
        ).toBeGreaterThan(0);
      });

      fixture.chatHandler.impl = () => {
        throw listError;
      };
      repollChatRecords(fixture.queryClient);
      await vi.waitFor(() => {
        expect(store.getState().chatRecordListFailed).toBe(true);
        expect(store.getState().chatPublicationRedirectRevisionSupported).toBe(
          true,
        );
      });
    }
    const cachedLists = fixture.queryClient.getQueryCache().findAll({
      queryKey: listKey,
    });
    expect(cachedLists).toHaveLength(2);
    for (const { state } of cachedLists) {
      expect(state.status).toBe("error");
      expect(state.data).toBeDefined();
    }

    const pending = Promise.withResolvers<ChatListResponse>();
    fixture.chatHandler.impl = () => pending.promise;
    try {
      switchViewer(VIEWER_ID);
      // The new fetch can neither clear nor re-settle the cached error before
      // this assertion. Both viewers have the same terminal status and data.
      await vi.waitFor(() => {
        expect(store.getState().chatRecordListFailed).toBe(true);
        expect(store.getState().chatPublicationRedirectRevisionSupported).toBe(
          true,
        );
      });
    } finally {
      view.unmount();
      pending.resolve(snapshot);
    }
  });

  const QUIET_STAMP: RecordListStamp = {
    epoch: "E",
    revision: 7,
    touchRevision: 3,
  };

  it("applies snapshots through repeated decode losses and clears the position on the next poll", async () => {
    const pending: Array<(answer: ChatListResponse) => void> = [];
    fixture.chatHandler.impl = () =>
      new Promise<ChatListResponse>((resolve) => pending.push(resolve));
    const store = fixture.handle.store;
    renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    const snapshot = (chatId: string): ChatListResponse => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: QUIET_STAMP,
      chats: [chatRow({ chatId })],
    });
    for (const [index, id] of ["first", "second", "third"].entries()) {
      await waitForRecordEvent(() => expect(pending).toHaveLength(1));
      expect(chatCalls(fixture.messenger)[index]?.knownRevision).toBeNull();
      if (index < 2) noteRecordListPositionLost(HOST_ID);
      pending.shift()?.(snapshot(id));
      await waitForRecordEvent(() => {
        expect(store.getState().chats.allIds).toContain(id);
        expect(store.getState().chatRecordListAuthoritative).toBe(true);
      });
      expect(chatCalls(fixture.messenger)).toHaveLength(index + 1);
      repollChatRecords(fixture.queryClient);
    }
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)[3]?.knownRevision).toEqual(
        QUIET_STAMP,
      );
    });
  });

  /** A host answers by what the request holds: the stamp earns `unchanged`, nothing earns the rows. */
  const hostAnswerByStamp = (params: ChatListRequest): ChatListResponse =>
    params.knownRevision === null
      ? {
          kind: "snapshot",
          publicationRedirectRevision: null,
          listStamp: QUIET_STAMP,
          chats: [chatRow({ chatId: "chat-a" })],
        }
      : {
          kind: "unchanged",
          publicationRedirectRevision: null,
          listStamp: QUIET_STAMP,
          touched: [],
        };

  function viewChangesTo(userId: string): void {
    useAuthStore.setState({
      contextMetadata: { userId, username: userId },
      profile: { userId, userName: userId, email: "viewer@example.com" },
    });
  }

  /**
   * A first answer applied, then a quiet conditional poll the host answers
   * `unchanged`: the viewer's latest cached answer carries no rows.
   */
  async function mountWithQuietPollCached(): Promise<{
    readonly unmount: () => void;
  }> {
    const store = fixture.handle.store;
    fixture.chatHandler.impl = hostAnswerByStamp;
    const view = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(store.getState().chats.allIds).toContain("chat-a");
    });
    const answered = store.getState().chatRecordListAnswerSequence.getState();
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
      expect(
        store.getState().chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(answered);
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(QUIET_STAMP);
    return view;
  }

  it("completes the pool bot list from the task snapshot without a computer", async () => {
    const pool = poolHostDirectoryEntry("wss://pool.example.test");
    if (pool === null) throw new Error("expected the pool requester");
    fixture.handle.dispose();
    fixture = createFixture(false, pool);
    handleHostIds.set(fixture.handle, pool.hostId);
    const thread = (fields: Partial<ChatRow>) =>
      chatRow({
        chatKind: "thread",
        threadOf: "shared",
        parentChatId: "shared",
        ownerUserId: "teammate",
        origin: "foreign",
        visibility: "task",
        ...fields,
      });
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: null,
      chats: [
        chatRow({ chatId: "mine", chatKind: "bot" }),
        chatRow({
          chatId: "shared",
          chatKind: "bot",
          visibility: "task",
          ownerUserId: "teammate",
          origin: "foreign",
        }),
        thread({ chatId: "empty", firstMessageAt: null }),
        thread({ chatId: "written", firstMessageAt: 2 }),
        thread({
          chatId: "anchored",
          firstMessageAt: null,
          anchorMessageId: "message",
          anchorAt: 1,
        }),
        thread({ chatId: "legacy" }),
        thread({ chatId: "time-only", firstMessageAt: null, anchorAt: 1 }),
      ],
    });
    const { result } = renderHook(
      () => {
        const records = useEpicSyncChatRecords(EPIC_ID);
        const team = useRailTeammates(EPIC_ID, undefined);
        return { records, team };
      },
      { wrapper: fixture.Wrapper },
    );
    await vi.waitFor(() => {
      expect(result.current.records).toHaveLength(7);
      expect(result.current.team.status).not.toBe("pending");
    });
    expect(
      fixture.messenger.calls.filter((c) => c.method === "epic.listCloudChats"),
    ).toHaveLength(0);
    expect(result.current.team.status).toBe("complete");
    expect(
      result.current.team.bots.map((bot) => bot.chat.identity.chatId),
    ).toEqual(["shared"]);
    expect(
      result.current.team.bots[0]?.threads
        .map((row) => row.identity.chatId)
        .sort(),
    ).toEqual(["anchored", "legacy", "time-only", "written"]);
  });

  it("withholds the cached pool rows after a viewer change and failed refresh", async () => {
    const pool = poolHostDirectoryEntry("wss://pool.example.test");
    if (pool === null) throw new Error("expected the pool requester");
    fixture.handle.dispose();
    fixture = createFixture(false, pool);
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: null,
      chats: [chatRow({ chatId: "former-pool-row", ownerUserId: VIEWER_ID })],
    });
    const view = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    const store = fixture.handle.store;
    await waitForRecordEvent(() => {
      expect(store.getState().chats.allIds).toContain("former-pool-row");
    });
    expect(view.result.current?.map((row) => row.identity.chatId)).toEqual([
      "former-pool-row",
    ]);

    fixture.chatHandler.impl = () => {
      throw new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "The record list is unsupported.",
        requestId: "refused-list",
        method: "epic.listChatRecords",
        fatalDetails: null,
      });
    };
    act(() => {
      viewChangesTo("viewer-b");
      viewChangesTo(VIEWER_ID);
    });
    expect(store.getState().poolChatList).toBeNull();
    expect(view.result.current).toBeNull();
    await waitForRecordEvent(() => {
      expect(store.getState().chatRecordListFailed).toBe(true);
    });
    expect(store.getState().chatRecordRefs.byKey).toEqual({});
    expect(view.result.current).toBeNull();
  });

  it("says who started a team's chat the pool lists as another's", async () => {
    const pool = poolHostDirectoryEntry("wss://pool.example.test");
    if (pool === null) throw new Error("expected the pool requester");
    fixture.handle.dispose();
    fixture = createFixture(false, pool);
    handleHostIds.set(fixture.handle, pool.hostId);
    const starters = { mine: VIEWER_ID, theirs: "teammate", nobody: "system" };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: null,
      chats: Object.entries(starters).map(([chatId, starterUserId]) => ({
        ...chatRow({ chatId, ownerUserId: "env_team" }),
        origin: "foreign" as const,
        visibility: "task" as const,
        starterUserId,
      })),
    });
    const view = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    await vi.waitFor(() => {
      expect(view.result.current).toHaveLength(3);
    });

    expect(
      view.result.current?.map((row) => [
        row.identity.chatId,
        row.creatorUserId,
      ]),
    ).toEqual([
      ["mine", VIEWER_ID],
      ["theirs", "teammate"],
      ["nobody", undefined],
    ]);
  });

  it("asks for a snapshot, and gets the chat refs back, when the viewer changes and changes back within the stale time with the first viewer's cached answer still held", async () => {
    const store = fixture.handle.store;
    const view = await mountWithQuietPollCached();
    const heldForB = Promise.withResolvers<ChatListResponse>();
    fixture.chatHandler.impl = () => heldForB.promise;
    try {
      act(() => {
        viewChangesTo("viewer-b");
      });
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(3);
      });
      expect(store.getState().chats.allIds).not.toContain("chat-a");

      fixture.chatHandler.impl = hostAnswerByStamp;
      act(() => {
        viewChangesTo(VIEWER_ID);
      });
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(4);
      });
      expect(chatCalls(fixture.messenger)[3]?.knownRevision).toBeNull();
      await waitForRecordEvent(() => {
        expect(Object.keys(store.getState().chatRecordRefs.byKey)).not.toEqual(
          [],
        );
      });
    } finally {
      view.unmount();
      heldForB.resolve({
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: null,
        chats: [],
      });
    }
  });

  it("with two tabs, restores a returning viewer with one read, and the tab that stays sends the stamp that read returned", async () => {
    const store = fixture.handle.store;
    const RESTORED_STAMP: RecordListStamp = {
      epoch: "E",
      revision: 5,
      touchRevision: 2,
    };
    const first = await mountWithQuietPollCached();
    const second = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    const heldForB = Promise.withResolvers<ChatListResponse>();
    fixture.chatHandler.impl = () => heldForB.promise;
    try {
      act(() => {
        viewChangesTo("viewer-b");
      });
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(3);
      });

      fixture.chatHandler.impl = () => ({
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: RESTORED_STAMP,
        chats: [chatRow({ chatId: "chat-a" })],
      });
      act(() => {
        viewChangesTo(VIEWER_ID);
      });
      await quietWindowAfter(
        () => undefined,
        () => {
          expect(
            Object.keys(store.getState().chatRecordRefs.byKey),
          ).not.toEqual([]);
        },
      );
      expect(chatCalls(fixture.messenger)).toHaveLength(4);
      expect(chatCalls(fixture.messenger)[3]?.knownRevision).toBeNull();

      fixture.chatHandler.impl = () => ({
        kind: "unchanged",
        publicationRedirectRevision: null,
        listStamp: RESTORED_STAMP,
        touched: [],
      });
      first.unmount();
      repollChatRecords(fixture.queryClient);
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(5);
        expect(fixture.queryClient.isFetching()).toBe(0);
      });
      expect(chatCalls(fixture.messenger)[4]?.knownRevision).toEqual(
        RESTORED_STAMP,
      );
    } finally {
      second.unmount();
      heldForB.resolve({
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: null,
        chats: [],
      });
    }
  });

  it("asks for a snapshot, and gets the chat refs back, when two viewer changes land in one render and the hook only ever sees the first viewer", async () => {
    const store = fixture.handle.store;
    const view = await mountWithQuietPollCached();

    act(() => {
      viewChangesTo("viewer-b");
      viewChangesTo(VIEWER_ID);
    });
    // The references were emptied for each of the two viewers.
    expect(store.getState().chatRecordRefs.viewerGeneration).toBe(2);
    expect(store.getState().chatRecordRefs.byKey).toEqual({});

    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(3);
    });
    expect(chatCalls(fixture.messenger)[2]?.knownRevision).toBeNull();
    await waitForRecordEvent(() => {
      expect(Object.keys(store.getState().chatRecordRefs.byKey)).not.toEqual(
        [],
      );
    });
    view.unmount();
  });

  /** The viewer's chat references as the store holds them now, by chat id. */
  function heldRefChatIds(): string[] {
    return Object.values(fixture.handle.store.getState().chatRecordRefs.byKey)
      .map((ref) => ref.chatId)
      .sort();
  }

  function snapshotOf(chatId: string): ChatListResponse {
    return {
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: QUIET_STAMP,
      chats: [chatRow({ chatId })],
    };
  }

  it("applies nothing from an answer when the chat references are emptied for the viewer twice between the render that showed it and its effect", async () => {
    const asked = { count: 0 };
    const repair = Promise.withResolvers<ChatListResponse>();
    fixture.chatHandler.impl = () => {
      asked.count += 1;
      return asked.count === 1 ? snapshotOf("chat-old") : repair.promise;
    };
    const listCache = fixture.queryClient.getQueryCache();
    const fired = { done: false };
    const view = renderHook(
      () => {
        useEpicSyncChatRecords(EPIC_ID);
        const answered = useSyncExternalStore(
          (notify) => listCache.subscribe(notify),
          () =>
            listCache
              .findAll({
                queryKey: hostQueryKeys.methodScope(
                  HOST_ID,
                  "epic.listChatRecords",
                ),
              })
              .some((entry) => entry.state.status === "success"),
        );
        // The commit that shows the answer: its layout phase runs before the
        // list's passive effect applies it.
        useLayoutEffect(() => {
          if (!answered || fired.done) return;
          fired.done = true;
          viewChangesTo("viewer-b");
          viewChangesTo(VIEWER_ID);
        }, [answered]);
      },
      { wrapper: fixture.Wrapper },
    );
    try {
      await waitForRecordEvent(() => {
        expect(fired.done).toBe(true);
        expect(chatCalls(fixture.messenger).length).toBeGreaterThanOrEqual(2);
      });
      // Every request after the first answer asks for rows.
      const repairs = chatCalls(fixture.messenger).slice(1);
      expect(repairs.map((call) => call.knownRevision)).toEqual(
        repairs.map(() => null),
      );
      expect(
        fixture.handle.store.getState().chatRecordRefs.viewerGeneration,
      ).toBe(2);
      // The repair has not answered: nothing of the first answer is held.
      expect(heldRefChatIds()).toEqual([]);
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        false,
      );

      repair.resolve(snapshotOf("chat-new"));
      await waitForRecordEvent(() => {
        expect(heldRefChatIds()).toEqual(["chat-new"]);
      });
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
    } finally {
      view.unmount();
      repair.resolve(snapshotOf("chat-new"));
    }
  });

  it("leaves a refused list non-authoritative without applying the earlier cached answer", async () => {
    const store = fixture.handle.store;
    const asked = { count: 0 };
    fixture.chatHandler.impl = () => {
      asked.count += 1;
      if (asked.count === 3) {
        throw new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          message: "The record list is unsupported.",
          requestId: "req-unsupported-after-reset",
          method: "epic.listChatRecords",
          fatalDetails: null,
        });
      }
      return asked.count === 2
        ? { ...snapshotOf("chat-b"), chats: [] }
        : snapshotOf("chat-old");
    };
    const view = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    try {
      await waitForRecordEvent(() => {
        expect(heldRefChatIds()).toEqual(["chat-old"]);
      });

      act(() => {
        viewChangesTo("viewer-b");
      });
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(2);
      });
      await quietWindowAfter(
        () => {
          viewChangesTo(VIEWER_ID);
        },
        () => {
          expect(chatCalls(fixture.messenger)).toHaveLength(3);
          expect(store.getState().chatRecordListAuthoritative).toBe(false);
          expect(store.getState().chatRecordListFailed).toBe(true);
        },
      );

      expect(heldRefChatIds()).toEqual([]);
      // Nothing was asked again because of the kept data.
      expect(chatCalls(fixture.messenger)).toHaveLength(3);
      // No stamp was held for it: the next request asks for rows.
      fixture.chatHandler.impl = () => snapshotOf("chat-new");
      repollChatRecords(fixture.queryClient);
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(4);
      });
      expect(chatCalls(fixture.messenger)[3]?.knownRevision).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it("writes none of the first viewer's unsupported verdict into the second viewer's reset store when the viewer changes in the layout phase of the commit that renders it", async () => {
    const store = fixture.handle.store;
    const asked = { count: 0 };
    const heldForB = Promise.withResolvers<ChatListResponse>();
    fixture.chatHandler.impl = () => {
      asked.count += 1;
      if (asked.count === 1) return snapshotOf("chat-a");
      if (asked.count === 2) {
        throw new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          message: "The record list is unsupported.",
          requestId: "req-unsupported-in-layout",
          method: "epic.listChatRecords",
          fatalDetails: null,
        });
      }
      return heldForB.promise;
    };
    const listCache = fixture.queryClient.getQueryCache();
    const fired = { done: false };
    const view = renderHook(
      () => {
        useEpicSyncChatRecords(EPIC_ID);
        const refused = useSyncExternalStore(
          (notify) => listCache.subscribe(notify),
          () =>
            listCache
              .findAll({
                queryKey: hostQueryKeys.methodScope(
                  HOST_ID,
                  "epic.listChatRecords",
                ),
              })
              .some((entry) => entry.state.status === "error"),
        );
        // The commit that renders the first viewer's refusal: its layout
        // phase runs before that render's passive effects write.
        useLayoutEffect(() => {
          if (!refused || fired.done) return;
          fired.done = true;
          viewChangesTo("viewer-b");
        }, [refused]);
      },
      { wrapper: fixture.Wrapper },
    );
    try {
      await waitForRecordEvent(() => {
        expect(heldRefChatIds()).toEqual(["chat-a"]);
      });
      await quietWindowAfter(
        () => {
          repollChatRecords(fixture.queryClient);
        },
        () => {
          expect(fired.done).toBe(true);
          expect(chatCalls(fixture.messenger)).toHaveLength(3);
        },
      );

      // The second viewer's request is held: nothing about its list is
      // settled, and the first viewer's verdict is not on its store.
      expect(store.getState().chatRecordListAuthoritative).toBe(false);
      expect(store.getState().chatRecordListFailed).toBe(false);
      expect(
        store.getState().chatPublicationRedirectRevisionSupported,
      ).toBeNull();

      heldForB.resolve(snapshotOf("chat-b"));
      await waitForRecordEvent(() => {
        expect(store.getState().chatRecordListAuthoritative).toBe(true);
        expect(heldRefChatIds()).toEqual(["chat-b"]);
      });
      expect(store.getState().chatPublicationRedirectRevisionSupported).toBe(
        true,
      );
    } finally {
      view.unmount();
      heldForB.resolve(snapshotOf("chat-b"));
    }
  });

  it("applies nothing from a first answer that is delivered after the viewer changed and changed back in one batch, and asks for a snapshot at once", async () => {
    const first = Promise.withResolvers<ChatListResponse>();
    const second = Promise.withResolvers<ChatListResponse>();
    const asked = { count: 0 };
    fixture.chatHandler.impl = () => {
      asked.count += 1;
      return asked.count === 1 ? first.promise : second.promise;
    };
    const view = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    try {
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(1);
      });
      // The hook only ever sees the first viewer: the key never changes.
      act(() => {
        viewChangesTo("viewer-b");
        viewChangesTo(VIEWER_ID);
      });
      expect(chatCalls(fixture.messenger)).toHaveLength(1);

      await act(async () => {
        first.resolve(snapshotOf("chat-old"));
        await first.promise;
      });
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(2);
      });
      expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();
      expect(heldRefChatIds()).toEqual([]);
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        false,
      );

      second.resolve(snapshotOf("chat-new"));
      await waitForRecordEvent(() => {
        expect(heldRefChatIds()).toEqual(["chat-new"]);
      });
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
    } finally {
      view.unmount();
      first.resolve(snapshotOf("chat-new"));
      second.resolve(snapshotOf("chat-new"));
    }
  });

  it("retries a same-revision partial map only after another record answer", async () => {
    vi.useFakeTimers();
    const store = fixture.handle.store;
    store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: EPIC_ID,
        record: chatRow({ chatId: "chat-a" }),
      },
    ]);
    fixture.chatHandler.impl = () => {
      throw new HostRpcError({
        code: "RPC_ERROR",
        message: "The record list is unavailable.",
        requestId: "req-partial-target-recovery",
        method: "epic.listChatRecords",
        fatalDetails: null,
      });
    };
    const view = renderHook(
      () => {
        useEpicSyncChatRecords(EPIC_ID);
        return useFixturePublicationTargets();
      },
      { wrapper: fixture.Wrapper },
    );
    await vi.waitFor(() => {
      expect(store.getState().chatRecordListFailed).toBe(true);
      expect(store.getState().chatRecordListAuthoritative).toBe(false);
      expect(view.result.current.isSuccess).toBe(true);
      expect(fixture.targetRequests).toEqual([["chat-a"]]);
    });

    fixture.targetFailure.value = true;
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" }), chatRow({ chatId: "chat-b" })],
    });
    repollChatRecords(fixture.queryClient);
    const expectedRequests = [
      ["chat-a"],
      ["chat-a", "chat-b"],
      ["chat-a", "chat-b"],
      ["chat-a", "chat-b"],
    ];
    await vi.waitFor(() => {
      expect(view.result.current.error?.code).toBe("RPC_ERROR");
      expect(view.result.current.isFetching).toBe(false);
      expect(fixture.targetRequests).toEqual(expectedRequests);
    });
    // Advance through the retry delay with no fresh record answer.
    const answerSequence = store
      .getState()
      .chatRecordListAnswerSequence.getState();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(store.getState().chatRecordListAnswerSequence.getState()).toBe(
      answerSequence,
    );
    expect(fixture.targetRequests).toEqual(expectedRequests);

    fixture.targetFailure.value = false;
    fixture.targetRedirects.value = [
      { chatId: "chat-b", publicationChatId: "published-b" },
    ];
    repollChatRecords(fixture.queryClient);
    await vi.waitFor(() => {
      expect(
        store.getState().chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(answerSequence);
      expect(store.getState().chatPublicationRedirectRevision).toBeNull();
      expect(view.result.current.data?.redirected).toEqual([
        { chatId: "chat-b", publicationChatId: "published-b" },
      ]);
      expect(view.result.current.isFetching).toBe(false);
    });
    expect(fixture.targetRequests).toEqual([
      ...expectedRequests,
      ["chat-a", "chat-b"],
    ]);
  });

  it("re-arms an initial no-data target failure on a later null-revision list answer", async () => {
    vi.useFakeTimers();
    const store = fixture.handle.store;
    store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: EPIC_ID,
        record: chatRow({ chatId: "chat-a" }),
      },
    ]);
    fixture.targetFailure.value = true;
    fixture.chatHandler.impl = () => {
      throw new HostRpcError({
        code: "RPC_ERROR",
        message: "The record list is unavailable.",
        requestId: "req-target-failure-without-data",
        method: "epic.listChatRecords",
        fatalDetails: null,
      });
    };
    const view = renderHook(
      () => {
        useEpicSyncChatRecords(EPIC_ID);
        return useFixturePublicationTargets();
      },
      { wrapper: fixture.Wrapper },
    );
    await vi.waitFor(() => {
      expect(store.getState().chatRecordListFailed).toBe(true);
      expect(store.getState().chatRecordListAuthoritative).toBe(false);
      expect(view.result.current.error?.code).toBe("RPC_ERROR");
      expect(view.result.current.isFetching).toBe(false);
    });
    expect(view.result.current.data).toBeUndefined();
    expect(fixture.targetRequests).toEqual([
      ["chat-a"],
      ["chat-a"],
      ["chat-a"],
    ]);
    const answerSequence = store
      .getState()
      .chatRecordListAnswerSequence.getState();
    fixture.targetFailure.value = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(fixture.targetRequests).toHaveLength(3);

    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    repollChatRecords(fixture.queryClient);
    await vi.waitFor(() => {
      expect(
        store.getState().chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(answerSequence);
      expect(store.getState().chatRecordListAuthoritative).toBe(true);
      expect(view.result.current.data?.redirected).toEqual([]);
      expect(view.result.current.isFetching).toBe(false);
    });
    expect(fixture.targetRequests).toEqual([
      ["chat-a"],
      ["chat-a"],
      ["chat-a"],
      ["chat-a"],
    ]);
  });

  it("uses a record answer received during a failed target fetch once across observers", async () => {
    vi.useFakeTimers();
    const store = fixture.handle.store;
    const poll = (revision: string): void => {
      fixture.chatHandler.impl = () => ({
        kind: "snapshot",
        publicationRedirectRevision: revision,
        listStamp: null,
        chats: [chatRow({ chatId: "chat-a" })],
      });
    };
    poll("redirect-r1");
    renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    const sidebar = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });
    const palette = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });
    await vi.waitFor(() => {
      expect(sidebar.result.current.isSuccess).toBe(true);
      expect(palette.result.current.isSuccess).toBe(true);
      expect(fixture.targetRequests).toEqual([["chat-a"]]);
    });

    const held = Promise.withResolvers<void>();
    const error = new HostRpcError({
      code: "RPC_ERROR",
      message: "The targets read failed.",
      requestId: "req-targets-answer-during-flight",
      method: "epic.listChatPublicationTargets",
      fatalDetails: null,
    });
    // Exhaust the three requests of both admitted fetches. A third fetch
    // would succeed and expose an unauthorized retry on the same answer.
    let failuresRemaining = 6;
    fixture.targetBeforeReply.run = async () => {
      if (failuresRemaining === 6) await held.promise;
      if (failuresRemaining === 0) return;
      failuresRemaining -= 1;
      throw error;
    };
    try {
      poll("redirect-r2");
      repollChatRecords(fixture.queryClient);
      await vi.waitFor(() => {
        expect(store.getState().chatPublicationRedirectRevision).toBe(
          "redirect-r2",
        );
        expect(fixture.targetRequests).toHaveLength(2);
        expect(sidebar.result.current.isFetching).toBe(true);
      });

      poll("redirect-r3");
      repollChatRecords(fixture.queryClient);
      await vi.waitFor(() => {
        expect(store.getState().chatPublicationRedirectRevision).toBe(
          "redirect-r3",
        );
      });
      expect(fixture.targetRequests).toHaveLength(2);
      held.resolve();

      await vi.waitFor(() => {
        expect(fixture.targetRequests).toHaveLength(7);
        expect(sidebar.result.current.error?.code).toBe("RPC_ERROR");
        expect(palette.result.current.isFetching).toBe(false);
      });
      const answerSequence = store
        .getState()
        .chatRecordListAnswerSequence.getState();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(store.getState().chatRecordListAnswerSequence.getState()).toBe(
        answerSequence,
      );
      expect(fixture.targetRequests).toHaveLength(7);
      expect(sidebar.result.current.data?.redirected).toEqual([]);
      expect(palette.result.current.data?.redirected).toEqual([]);
    } finally {
      held.resolve();
    }
  });

  it("does not credit a new list answer to refetch options from the old render", async () => {
    vi.useFakeTimers();
    const store = fixture.handle.store;
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    const recordView = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    const targets = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });
    await vi.waitFor(() => {
      expect(targets.result.current.isSuccess).toBe(true);
      expect(fixture.targetRequests).toHaveLength(1);
    });
    recordView.unmount();

    const error = new HostRpcError({
      code: "RPC_ERROR",
      message: "The old-options target read failed.",
      requestId: "req-targets-old-options",
      method: "epic.listChatPublicationTargets",
      fatalDetails: null,
    });
    let failuresRemaining = 3;
    fixture.targetBeforeReply.run = () => {
      if (failuresRemaining === 0) return Promise.resolve();
      failuresRemaining -= 1;
      return Promise.reject(error);
    };
    fixture.targetRedirects.value = [
      { chatId: "chat-a", publicationChatId: "published-r2" },
    ];
    const previousSequence = store
      .getState()
      .chatRecordListAnswerSequence.getState();
    act(() => {
      // Invalidation starts the fetch before React can replace the R1 options.
      store
        .getState()
        .recordChatPublicationRedirectRevision(
          "redirect-r2",
          true,
          previousSequence + 1,
          null,
        );
      invalidateChatPublicationTargets(fixture.queryClient, HOST_ID);
    });
    await vi.waitFor(() => {
      expect(targets.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-r2" },
      ]);
      expect(targets.result.current.isFetching).toBe(false);
    });
    expect(fixture.targetRequests).toHaveLength(5);
    expect(store.getState().chatRecordListAnswerSequence.getState()).toBe(
      previousSequence + 1,
    );
  });

  it("recovers retained targets when a returning viewer's list cache was evicted", async () => {
    vi.useFakeTimers();
    const store = fixture.handle.store;
    const queryCache = fixture.queryClient.getQueryCache();
    const listKey = queryKeys.hostMethodScope(HOST_ID, "epic.listChatRecords");
    const viewerATargets = {
      queryKey: queryKeys.hostMethodScope(
        HOST_ID,
        "epic.listChatPublicationTargets",
      ),
      exact: false,
      predicate: (entry: Query) => entry.queryKey[4] === VIEWER_ID,
    };
    const viewerAList = {
      queryKey: listKey,
      exact: false,
      predicate: (entry: Query) => entry.queryKey[4] === VIEWER_ID,
    };
    const snapshot = (revision: string): ChatListResponse => ({
      kind: "snapshot",
      publicationRedirectRevision: revision,
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    const switchViewer = (userId: string): void => {
      act(() => {
        useAuthStore.setState({
          contextMetadata: { userId, username: userId },
          profile: { userId, userName: userId, email: "viewer@example.com" },
        });
        expect(store.getState().chatRecordListAnswerSequence.getState()).toBe(
          0,
        );
      });
    };
    fixture.chatHandler.impl = () => snapshot("redirect-r1");
    renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    const targets = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });
    await vi.waitFor(() => {
      expect(targets.result.current.isSuccess).toBe(true);
      expect(fixture.targetRequests).toHaveLength(1);
    });

    fixture.targetFailure.value = true;
    fixture.chatHandler.impl = () => snapshot("redirect-r2");
    repollChatRecords(fixture.queryClient);
    await vi.waitFor(() => {
      expect(fixture.targetRequests).toHaveLength(4);
      expect(targets.result.current.error?.code).toBe("RPC_ERROR");
      expect(targets.result.current.isFetching).toBe(false);
    });
    const oldSequence = store
      .getState()
      .chatRecordListAnswerSequence.getState();
    const oldList = queryCache.find(viewerAList);
    expect(oldList?.state.dataUpdateCount).toBe(2);
    const retained = queryCache.find(viewerATargets);
    expect(retained?.state.data).toBeDefined();

    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: null,
      chats: [],
    });
    switchViewer("viewer-b");
    await vi.waitFor(() => {
      expect(oldList?.getObserversCount()).toBe(0);
      expect(
        store.getState().chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(0);
    });
    fixture.queryClient.removeQueries(viewerAList);
    expect(queryCache.find(viewerAList)).toBeUndefined();
    expect(queryCache.find(viewerATargets)).toBe(retained);

    const returningList = Promise.withResolvers<ChatListResponse>();
    fixture.chatHandler.impl = () => returningList.promise;
    fixture.targetFailure.value = false;
    fixture.targetRedirects.value = [
      { chatId: "chat-a", publicationChatId: "published-r2" },
    ];
    try {
      switchViewer(VIEWER_ID);
      await vi.waitFor(() => {
        expect(queryCache.find(viewerAList)?.state.fetchStatus).toBe(
          "fetching",
        );
      });
      expect(store.getState().chatRecordListAnswerSequence.getState()).toBe(0);
      expect(fixture.targetRequests).toHaveLength(4);

      returningList.resolve(snapshot("redirect-r2"));
      await vi.waitFor(() => {
        expect(queryCache.find(viewerAList)?.state.dataUpdateCount).toBe(1);
        expect(
          store.getState().chatRecordListAnswerSequence.getState(),
        ).toBeGreaterThan(oldSequence);
        expect(targets.result.current.data?.redirected).toEqual([
          { chatId: "chat-a", publicationChatId: "published-r2" },
        ]);
        expect(targets.result.current.isFetching).toBe(false);
      });
      expect(fixture.targetRequests).toHaveLength(5);
      expect(queryCache.find(viewerATargets)).toBe(retained);
    } finally {
      returningList.resolve(snapshot("redirect-r2"));
    }
  });

  it("heals on the first record poll after adoption and dispatches snapshot coverage before projection", async () => {
    fixture.handle.store.getState().dispose();
    fixture = createFixture(true, mockLocalHostEntry);
    await fixture.handle.flush();
    // The active app-wide client points elsewhere, while this wrapper keeps
    // the record session bound to the host that serves the epic.
    runtime.client = fixture.client.createRequester(mockRemoteHostEntry);
    expect(runtime.client.getActiveHostId()).toBe(mockRemoteHostEntry.hostId);
    expect(fixture.client.getActiveHostId()).toBe(HOST_ID);
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" })],
    });

    const recordView = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    const renderCount = { value: 0 };
    const targetView = renderHook(
      () => {
        renderCount.value += 1;
        return useFixturePublicationTargets();
      },
      { wrapper: fixture.Wrapper },
    );

    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
      expect(
        fixture.handle.store.getState().chatPublicationRedirectRevision,
      ).toBe("redirect-r1");
    });
    await fixture.handle.flush();
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toEqual(["chat-a"]);
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
      expect(fixture.targetRequests).toEqual([["chat-a"]]);
    });
    await waitForRecordEvent(() =>
      expect(targetView.result.current.data?.redirected).toEqual([]),
    );
    await act(async () => {});

    // The clone is listed before the host adopts it. A new id alone leaves
    // the task-keyed target map alone.
    const beforeCloneSequence = fixture.handle.store
      .getState()
      .chatRecordListAnswerSequence.getState();
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" }), chatRow({ chatId: "chat-clone" })],
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(beforeCloneSequence);
      expect(
        fixture.handle.store.getState().chatPublicationTargetCoverage,
      ).toEqual(["chat-a", "chat-clone"]);
    });
    expect(fixture.targetRequests).toHaveLength(1);
    await fixture.handle.flush();
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toEqual([
        "chat-a",
        "chat-clone",
      ]);
    });

    // Adoption reaches main-thread metadata before this snapshot's worker
    // projection. The target request must include its newly listed row.
    fixture.chatHandler.impl = () => {
      fixture.targetRedirects.value = [
        { chatId: "chat-clone", publicationChatId: "published-clone" },
      ];
      const {
        docResident: _home,
        evicted: _evicted,
        ...streamRow
      } = chatRow({ chatId: "chat-x", revision: 9, title: "delta row" });
      fixture.handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: EPIC_ID,
          record: streamRow,
        },
      ]);
      return {
        kind: "snapshot",
        publicationRedirectRevision: "redirect-r2",
        listStamp: null,
        chats: [
          chatRow({ chatId: "chat-a" }),
          chatRow({ chatId: "chat-clone" }),
          chatRow({ chatId: "chat-x", revision: 9, docResident: false }),
        ],
      };
    };
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chatPublicationRedirectRevision,
      ).toBe("redirect-r2");
      expect(fixture.targetRequests).toHaveLength(2);
      expect(targetView.result.current.data?.redirected).toEqual([
        { chatId: "chat-clone", publicationChatId: "published-clone" },
      ]);
    });
    expect(fixture.targetRequests[1]).toEqual([
      "chat-a",
      "chat-clone",
      "chat-x",
    ]);
    expect(fixture.targetRequestProjectedIds[1]).toEqual([
      "chat-a",
      "chat-clone",
    ]);

    await fixture.handle.flush();
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toEqual([
        "chat-a",
        "chat-clone",
        "chat-x",
      ]);
      expect(
        fixture.handle.store.getState().chatSnapshotIncompleteSeq,
      ).toBeGreaterThan(0);
      expect(targetView.result.current.isFetching).toBe(false);
    });
    await act(async () => {});
    expect(fixture.targetRequests).toHaveLength(2);
    expect(
      fixture.handle.store.getState().chatPublicationTargetCoverage,
    ).toEqual(["chat-a", "chat-clone", "chat-x"]);

    // The fenced answer could not establish a held stamp. Re-seed with an
    // unfenced snapshot before asking the fixture to serve quiet answers.
    const listStamp = {
      epoch: "publication-records",
      revision: 3,
      touchRevision: 0,
    };
    const seedDispatch = chatCalls(fixture.messenger).length;
    const seedSequence = fixture.handle.store
      .getState()
      .chatRecordListAnswerSequence.getState();
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r2",
      listStamp,
      chats: [
        chatRow({ chatId: "chat-a" }),
        chatRow({ chatId: "chat-clone" }),
        chatRow({
          chatId: "chat-x",
          revision: 9,
          docResident: false,
          title: "delta row",
        }),
      ],
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(seedSequence);
    });
    await fixture.handle.flush();
    expect(
      chatCalls(fixture.messenger)[seedDispatch]?.knownRevision,
    ).toBeNull();

    const coverage =
      fixture.handle.store.getState().chatPublicationTargetCoverage;
    const settledRenderCount = renderCount.value;
    for (let poll = 0; poll < 3; poll += 1) {
      const dispatch = chatCalls(fixture.messenger).length;
      const previousSequence = fixture.handle.store
        .getState()
        .chatRecordListAnswerSequence.getState();
      fixture.chatHandler.impl = () => ({
        kind: "unchanged",
        publicationRedirectRevision: "redirect-r2",
        listStamp,
        touched: [],
      });
      act(() => {
        repollChatRecords(fixture.queryClient);
      });
      await waitForRecordEvent(() => {
        expect(
          fixture.handle.store
            .getState()
            .chatRecordListAnswerSequence.getState(),
        ).toBeGreaterThan(previousSequence);
      });
      expect(chatCalls(fixture.messenger)[dispatch]?.knownRevision).toEqual(
        listStamp,
      );
      await act(async () => {});
      expect(
        fixture.handle.store.getState().chatPublicationTargetCoverage,
      ).toBe(coverage);
      expect(fixture.targetRequests).toHaveLength(2);
      expect(renderCount.value).toBe(settledRenderCount);
    }

    // A re-decision changes the revision without changing the listed IDs.
    const revisionThreeDispatch = chatCalls(fixture.messenger).length;
    fixture.chatHandler.impl = () => ({
      kind: "unchanged",
      publicationRedirectRevision: "redirect-r3",
      listStamp,
      touched: [],
    });
    fixture.targetRedirects.value = [
      { chatId: "chat-clone", publicationChatId: "published-redecided" },
    ];
    act(() => {
      repollChatRecords(fixture.queryClient);
    });
    await waitForRecordEvent(() => {
      expect(fixture.targetRequests).toHaveLength(3);
      expect(targetView.result.current.data?.redirected).toEqual([
        { chatId: "chat-clone", publicationChatId: "published-redecided" },
      ]);
      expect(targetView.result.current.isFetching).toBe(false);
    });
    expect(
      chatCalls(fixture.messenger)[revisionThreeDispatch]?.knownRevision,
    ).toEqual(listStamp);
    expect(fixture.targetRequests[2]).toEqual([
      "chat-a",
      "chat-clone",
      "chat-x",
    ]);
    recordView.unmount();
    targetView.unmount();
  });

  it("catches up on the first visible render after the record poll advanced while targets were unmounted", async () => {
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    const recordView = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
      expect(fixture.handle.store.getState().chats.allIds).toEqual(["chat-a"]);
    });

    const hiddenTargets = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() =>
      expect(fixture.targetRequests).toEqual([["chat-a"]]),
    );
    await waitForRecordEvent(() =>
      expect(hiddenTargets.result.current.isFetching).toBe(false),
    );
    hiddenTargets.unmount();

    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r2",
      listStamp: {
        epoch: "publication-records",
        revision: 3,
        touchRevision: 0,
      },
      chats: [chatRow({ chatId: "chat-a" })],
    });
    const previousSequence = fixture.handle.store
      .getState()
      .chatRecordListAnswerSequence.getState();
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(previousSequence);
      expect(
        fixture.handle.store.getState().chatPublicationRedirectRevision,
      ).toBe("redirect-r2");
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();
    expect(fixture.targetRequests).toHaveLength(1);

    const visibleTargets = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.targetRequests).toHaveLength(2);
      expect(visibleTargets.result.current.isFetching).toBe(false);
    });
    expect(fixture.targetRequests[1]).toEqual(["chat-a"]);
    recordView.unmount();
    visibleTargets.unmount();
  });

  it("does not refetch across R1 to null to R1, then refetches once from null to R2", async () => {
    const listStamp = {
      epoch: "publication-records",
      revision: 3,
      touchRevision: 0,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    fixture.targetRedirects.value = [
      { chatId: "chat-a", publicationChatId: "published-r1" },
    ];
    const recordView = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
      expect(fixture.handle.store.getState().chats.allIds).toEqual(["chat-a"]);
    });
    const targetView = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.targetRequests).toEqual([["chat-a"]]);
      expect(targetView.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-r1" },
      ]);
      expect(targetView.result.current.isFetching).toBe(false);
    });

    const pollRevision = async (revision: string | null): Promise<void> => {
      const previousSequence = fixture.handle.store
        .getState()
        .chatRecordListAnswerSequence.getState();
      fixture.chatHandler.impl = () => ({
        kind: "unchanged",
        publicationRedirectRevision: revision,
        listStamp,
        touched: [],
      });
      const dispatch = chatCalls(fixture.messenger).length;
      act(() => {
        repollChatRecords(fixture.queryClient);
      });
      await waitForRecordEvent(() => {
        expect(
          fixture.handle.store
            .getState()
            .chatRecordListAnswerSequence.getState(),
        ).toBeGreaterThan(previousSequence);
        expect(
          fixture.handle.store.getState().chatPublicationRedirectRevision,
        ).toBe(revision);
        expect(
          fixture.handle.store.getState()
            .chatPublicationRedirectRevisionSupported,
        ).toBe(true);
      });
      expect(chatCalls(fixture.messenger)[dispatch]?.knownRevision).toEqual(
        listStamp,
      );
    };

    fixture.targetRedirects.value = [
      { chatId: "chat-a", publicationChatId: "not-read-at-null" },
    ];
    await pollRevision(null);
    expect(fixture.targetRequests).toHaveLength(1);
    await pollRevision("redirect-r1");
    expect(fixture.targetRequests).toHaveLength(1);
    expect(targetView.result.current.data?.redirected).toEqual([
      { chatId: "chat-a", publicationChatId: "published-r1" },
    ]);

    vi.useFakeTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_001);
    });
    expect(fixture.targetRequests).toHaveLength(1);
    vi.useRealTimers();
    await pollRevision("redirect-r1");
    await act(async () => {});
    expect(fixture.targetRequests).toHaveLength(1);

    await pollRevision(null);
    expect(fixture.targetRequests).toHaveLength(1);
    fixture.targetRedirects.value = [
      { chatId: "chat-a", publicationChatId: "published-r2" },
    ];
    await pollRevision("redirect-r2");
    await waitForRecordEvent(() => {
      expect(fixture.targetRequests).toHaveLength(2);
      expect(targetView.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-r2" },
      ]);
      expect(targetView.result.current.isFetching).toBe(false);
    });
    recordView.unmount();
    targetView.unmount();
  });

  it("makes one unsupported target attempt while newer record revisions arrive", async () => {
    const listStamp = {
      epoch: "publication-records",
      revision: 3,
      touchRevision: 0,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    const recordView = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
      expect(fixture.handle.store.getState().chats.allIds).toEqual(["chat-a"]);
    });
    fixture.targetUnsupported.value = true;
    const targetView = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.targetRequests).toHaveLength(1);
      expect(targetView.result.current.isFetching).toBe(false);
      expect(targetView.result.current.error?.code).toBe("E_HOST_UNSUPPORTED");
    });

    const dispatch = chatCalls(fixture.messenger).length;
    const previousSequence = fixture.handle.store
      .getState()
      .chatRecordListAnswerSequence.getState();
    fixture.chatHandler.impl = () => ({
      kind: "unchanged",
      publicationRedirectRevision: "redirect-r2",
      listStamp,
      touched: [],
    });
    act(() => {
      repollChatRecords(fixture.queryClient);
    });
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(previousSequence);
      expect(
        fixture.handle.store.getState().chatPublicationRedirectRevision,
      ).toBe("redirect-r2");
    });
    expect(chatCalls(fixture.messenger)[dispatch]?.knownRevision).toEqual(
      listStamp,
    );
    expect(fixture.targetRequests).toHaveLength(1);

    const revisionTwoSequence = fixture.handle.store
      .getState()
      .chatRecordListAnswerSequence.getState();
    const revisionThreeDispatch = chatCalls(fixture.messenger).length;
    fixture.chatHandler.impl = () => ({
      kind: "unchanged",
      publicationRedirectRevision: "redirect-r3",
      listStamp,
      touched: [],
    });
    act(() => {
      repollChatRecords(fixture.queryClient);
    });
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(revisionTwoSequence);
      expect(
        fixture.handle.store.getState().chatPublicationRedirectRevision,
      ).toBe("redirect-r3");
    });
    expect(
      chatCalls(fixture.messenger)[revisionThreeDispatch]?.knownRevision,
    ).toEqual(listStamp);
    expect(fixture.targetRequests).toHaveLength(1);
    recordView.unmount();
    vi.useFakeTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_001);
    });
    expect(fixture.targetRequests).toHaveLength(1);
    expect(targetView.result.current.error?.code).toBe("E_HOST_UNSUPPORTED");
    vi.useRealTimers();
    targetView.unmount();
  });

  it("shares bounded retries and keeps the last good map without timer retries between list answers", async () => {
    const listStamp = {
      epoch: "publication-records",
      revision: 3,
      touchRevision: 0,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    fixture.targetRedirects.value = [
      { chatId: "chat-a", publicationChatId: "published-old" },
    ];
    const recordView = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
      expect(fixture.handle.store.getState().chats.allIds).toEqual(["chat-a"]);
    });

    const first = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });
    const second = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() =>
      expect(fixture.targetRequests).toEqual([["chat-a"]]),
    );
    await waitForRecordEvent(() =>
      expect(first.result.current.isFetching).toBe(false),
    );
    expect(first.result.current.data?.redirected).toEqual([
      { chatId: "chat-a", publicationChatId: "published-old" },
    ]);

    const dispatch = chatCalls(fixture.messenger).length;
    fixture.targetFailure.value = true;
    fixture.chatHandler.impl = () => ({
      kind: "unchanged",
      publicationRedirectRevision: "redirect-r2",
      listStamp,
      touched: [],
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(fixture.targetRequests).toHaveLength(4);
      expect(first.result.current.isFetching).toBe(false);
      expect(first.result.current.error?.code).toBe("RPC_ERROR");
    });
    expect(chatCalls(fixture.messenger)[dispatch]?.knownRevision).toEqual(
      listStamp,
    );
    expect(fixture.targetRequests).toEqual([
      ["chat-a"],
      ["chat-a"],
      ["chat-a"],
      ["chat-a"],
    ]);
    expect(first.result.current.data?.redirected).toEqual([
      { chatId: "chat-a", publicationChatId: "published-old" },
    ]);
    expect(second.result.current.data?.redirected).toEqual([
      { chatId: "chat-a", publicationChatId: "published-old" },
    ]);

    recordView.unmount();
    vi.useFakeTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_001);
    });
    expect(fixture.targetRequests).toHaveLength(4);
    vi.useRealTimers();

    // A remount may dispatch before applying the cached answer.
    fixture.chatHandler.impl = ({ knownRevision }) =>
      knownRevision === null
        ? {
            kind: "snapshot",
            publicationRedirectRevision: "redirect-r2",
            listStamp,
            chats: [chatRow({ chatId: "chat-a" })],
          }
        : {
            kind: "unchanged",
            publicationRedirectRevision: "redirect-r2",
            listStamp,
            touched: [],
          };
    const nextRecordView = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    fixture.targetFailure.value = false;
    fixture.targetRedirects.value = [
      { chatId: "chat-a", publicationChatId: "published-new" },
    ];
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(fixture.targetRequests).toHaveLength(5);
      expect(first.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-new" },
      ]);
    });

    fixture.targetRedirects.value = [
      { chatId: "chat-a", publicationChatId: "published-redecided" },
    ];
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r3",
      listStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(fixture.targetRequests).toHaveLength(6);
      expect(first.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-redecided" },
      ]);
    });
    expect(fixture.handle.store.getState().chats.allIds).toEqual(["chat-a"]);
    nextRecordView.unmount();
    first.unmount();
    second.unmount();
  });
});

/**
 * R11 - a REMOTE CREATE between polls, end to end.
 *
 * The case the earlier suites leave open needs no race at all: no
 * in-flight poll, no lost frame, no unusual timing. Another window or an A2A
 * agent creates a chat; its `@1.4` `upsert` arrives stamped with the exact
 * successor of the revision this client holds.
 *
 * Every mechanism then behaves correctly and the result is still wrong. The
 * delta is applied whole (no fence skipped anything, so `snapshotIncompleteSeq`
 * does not move), the revision IS contiguous (so the push channel advances the stamp), and
 * every later poll answers `unchanged`. The chat's home is never stated, and
 * `routeChatWrite` reads `docResident: null` as "unavailable" - rename,
 * archive, reparent and delete closed on it for the life of the session,
 * behind copy that says it is not adopted.
 *
 * What closes it is that a delta INTRODUCING a row it cannot fully state is
 * itself an incomplete apply, counted separately (`deltaIncompleteSeq`) and
 * repaired by the GAP RULE rather than by the dispatch comparison - a delta
 * has no dispatch to bind a stamp to.
 */
describe("R11 - a delta that introduces an unstated row declines the stamp", () => {
  it("re-reads once, the snapshot states the home, and the stamp advances normally after", async () => {
    const stampBefore: RecordListStamp = {
      epoch: "E",
      revision: 4,
      touchRevision: 1,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: stampBefore,
      chats: [chatRow({ chatId: "chat-seed" })],
    });

    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain(
        "chat-seed",
      );
    });
    expect(chatCalls(fixture.messenger)).toHaveLength(1);

    // The answer the forced re-read will get: both chats, the new one with
    // its home stated at last.
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: { epoch: "E", revision: 5, touchRevision: 1 },
      chats: [
        chatRow({ chatId: "chat-seed" }),
        chatRow({ chatId: "chat-new", revision: 9, docResident: false }),
      ],
    });

    // THE REMOTE CREATE. Applied first, then the stamp announced - exactly
    // the order `ChatRecordsStreamMount` uses.
    const { docResident: _home, ...streamRow } = chatRow({
      chatId: "chat-new",
      revision: 9,
    });
    fixture.handle.store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: EPIC_ID,
        record: streamRow,
      },
    ]);
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 5 }, null);

    // The row is here and its home is unknown - the state the whole case is
    // about.
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain(
        "chat-new",
      );
    });

    // THE CLAIM. One re-read, asking for a full snapshot rather than
    // reporting the revision the delta just advanced to.
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();

    // And it lands, which is what makes the chat writable again.
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chats.byId["chat-new"]?.docResident,
      ).toBe(false);
    });

    // Self-healing ONCE: the repaired snapshot was a complete apply, so the
    // gating is back on and the next dispatch carries its stamp.
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(3);
    });
    expect(chatCalls(fixture.messenger)[2]?.knownRevision).toEqual({
      epoch: "E",
      revision: 5,
      touchRevision: 1,
    });

    view.unmount();
  });

  it("brings back a chat whose access came back, from the host's upsert alone", async () => {
    const shared = chatRow({
      chatId: "chat-shared",
      ownerUserId: "owner-1",
      origin: "foreign",
      visibility: "task",
      head: { headSha256: "a".repeat(64), throughRecordSeq: 3, publishedAt: 1 },
    });
    const headKey = chatRecordKey("owner-1", HOST_ID, "chat-shared");
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: { epoch: "E", revision: 4, touchRevision: 1 },
      chats: [shared],
    });
    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    const state = () => fixture.handle.store.getState();
    /** Both halves of a frame, as the stream mount applies them. */
    const push = (delta: ChatRecordDelta, revision: number): void => {
      state().applyChatRecordDeltas([delta]);
      state().applyChatRecordRefDeltas([delta], VIEWER_ID);
      publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision }, null);
    };
    await waitForRecordEvent(() => {
      expect(state().chatRecordHeads).toHaveProperty([headKey]);
    });

    push(
      {
        kind: "remove",
        epicId: EPIC_ID,
        chatId: "chat-shared",
        ownerUserId: shared.ownerUserId,
        originHostId: shared.originHostId,
        ownerEpoch: 0,
        reason: "revoked",
      },
      5,
    );
    await waitForRecordEvent(() => {
      expect(state().chatRetractions).toHaveProperty("chat-shared");
    });
    expect(state().chatRecordHeads).toEqual({});
    expect(chatCalls(fixture.messenger)).toHaveLength(1);

    // The host holds the same copy again and says so once on the stream.
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: { epoch: "E", revision: 6, touchRevision: 1 },
      chats: [shared],
    });
    const { docResident: _home, ...streamRow } = shared;
    push({ kind: "upsert", epicId: EPIC_ID, record: streamRow }, 6);

    await waitForRecordEvent(() => {
      expect(state().chatRetractions).toEqual({});
    });
    expect(state().chatRecordHeads).toHaveProperty([headKey]);
    expect(state().chatRecordRefs.byKey).toHaveProperty([headKey]);
    expect(chatCalls(fixture.messenger)).toHaveLength(2);
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();

    view.unmount();
  });

  it("a delta carrying a KNOWN home forward costs no snapshot", async () => {
    // The steady state, and the saving this epic exists for. If this
    // re-read, every rename on every chat would cost a full list.
    const stampBefore: RecordListStamp = {
      epoch: "E",
      revision: 4,
      touchRevision: 1,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: stampBefore,
      chats: [chatRow({ chatId: "chat-a", docResident: false })],
    });

    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain("chat-a");
    });
    expect(chatCalls(fixture.messenger)).toHaveLength(1);

    const { docResident: _home, ...streamRow } = chatRow({
      chatId: "chat-a",
      revision: 9,
      title: "renamed",
    });
    fixture.handle.store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: EPIC_ID,
        record: streamRow,
      },
    ]);
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 5 }, null);

    // No re-read: the home rode forward, so the representation stayed whole.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(chatCalls(fixture.messenger)).toHaveLength(1);

    // And the advanced stamp is what the next dispatch carries.
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual({
      epoch: "E",
      revision: 5,
      touchRevision: 1,
    });

    view.unmount();
  });

  // A LOCAL create (forking an agent) interleaves differently from a remote
  // one: the host's delta arrives first and advances the held stamp, then the
  // create mutation's own invalidation dispatches a read carrying that
  // advanced stamp BEFORE the delta repair runs. That read can only answer
  // `unchanged`, which states no home - so the repair re-reads at once and
  // cancels it, and the snapshot the new read gets is what lands.
  it("a read dispatched with the advanced stamp cannot state the home, so the repair cancels it and re-reads", async () => {
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: { epoch: "E", revision: 4, touchRevision: 1 },
      chats: [chatRow({ chatId: "chat-seed" })],
    });

    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain(
        "chat-seed",
      );
    });
    expect(chatCalls(fixture.messenger)).toHaveLength(1);

    // A host answers by what the request holds: a client holding E/5/1 is told
    // `unchanged` (held in flight here), one holding nothing gets a snapshot
    // that states the home.
    const held: { resolve: (() => void) | null } = { resolve: null };
    fixture.chatHandler.impl = (params) => {
      if (params.knownRevision === null) {
        return {
          kind: "snapshot",
          publicationRedirectRevision: null,
          listStamp: { epoch: "E", revision: 5, touchRevision: 1 },
          chats: [
            chatRow({ chatId: "chat-seed" }),
            chatRow({ chatId: "chat-new", revision: 9, docResident: false }),
          ],
        };
      }
      return new Promise((resolve) => {
        held.resolve = () => {
          resolve({
            kind: "unchanged",
            publicationRedirectRevision: null,
            listStamp: { epoch: "E", revision: 5, touchRevision: 1 },
            touched: [],
          });
        };
      });
    };

    // The create's delta, then - in the same synchronous block - the create's
    // own invalidation.
    const { docResident: _home, ...streamRow } = chatRow({
      chatId: "chat-new",
      revision: 9,
    });
    fixture.handle.store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: EPIC_ID,
        record: streamRow,
      },
    ]);
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 5 }, null);
    repollChatRecords(fixture.queryClient);

    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger).length).toBeGreaterThanOrEqual(2);
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual({
      epoch: "E",
      revision: 5,
      touchRevision: 1,
    });

    // THE CLAIMS, with no manual invalidation. A later read asks for a full
    // snapshot, and it states the home.
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger).length).toBeGreaterThanOrEqual(3);
    });
    expect(chatCalls(fixture.messenger)[2]?.knownRevision).toBeNull();
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chats.byId["chat-new"]?.docResident,
      ).toBe(false);
    });

    // The cancelled read answering afterwards undoes nothing. Its request was
    // aborted at the transport when the repair cancelled it, so the mock has
    // already rejected it and its late answer has no promise left to settle.
    const heldRead = fixture.messenger.calls.filter(
      (call) => call.method === "epic.listChatRecords",
    )[1];
    expect(heldRead.authority.abortSignal.aborted).toBe(true);
    held.resolve?.();

    view.unmount();
  });

  // The first read of a converted task: its host announces every chat as new
  // while the list is still being read. Cancelling cannot recall an answer the
  // host already wrote, so a read per announcement queues whole lists there.
  it("chats introduced while a snapshot is being read share one further read", async () => {
    const listed = [chatRow({ chatId: "chat-seed" })];
    const release: (() => void)[] = [];
    fixture.chatHandler.impl = () => {
      const answer = {
        kind: "snapshot" as const,
        publicationRedirectRevision: null,
        listStamp: null,
        chats: [...listed],
      };
      if (release.length === 0 && listed.length === 1) return answer;
      return new Promise((resolve) => {
        release.push(() => resolve(answer));
      });
    };
    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain(
        "chat-seed",
      );
    });

    const introduce = async (chatId: string): Promise<void> => {
      const row = chatRow({ chatId, revision: 9, docResident: false });
      listed.push(row);
      const { docResident: _home, ...streamRow } = row;
      fixture.handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: EPIC_ID,
          record: streamRow,
        },
      ]);
      await waitForRecordEvent(() => {
        expect(fixture.handle.store.getState().chats.allIds).toContain(chatId);
      });
    };
    await introduce("chat-0");
    await waitForRecordEvent(() => {
      expect(release).toHaveLength(1);
    });
    for (const chatId of ["chat-1", "chat-2", "chat-3", "chat-4"]) {
      await introduce(chatId);
    }
    expect(chatCalls(fixture.messenger)).toHaveLength(2);

    release[0]();
    await waitForRecordEvent(() => {
      expect(release).toHaveLength(2);
    });
    release[1]();
    await waitForRecordEvent(() => {
      const { byId } = fixture.handle.store.getState().chats;
      expect(listed.map(({ chatId }) => byId[chatId]?.docResident)).toEqual(
        listed.map(() => false),
      );
    });
    expect(chatCalls(fixture.messenger)).toHaveLength(3);
    expect(
      fixture.messenger.calls.filter(
        (call) =>
          call.method === "epic.listChatRecords" &&
          call.authority.abortSignal.aborted,
      ),
    ).toHaveLength(0);

    view.unmount();
  });

  // A session's FIRST observed counter is its baseline, not a move. A tab can
  // render before its epic session exists (counter `null`); when the store
  // arrives already carrying a non-zero counter, the null -> N step is the
  // first sighting and must not be read as a delta that introduced an
  // unstated row. TanStack only CANCELS a read to refetch when the entry
  // already holds data, so the case needs the arriving store's entry warm: a
  // sibling consumer of the same session has already read it, and its fresh
  // answer needs no read at all.
  it("a store that arrives under a mounted hook with a non-zero counter costs no read over a fresh answer", async () => {
    // The store the session will arrive with, already past one unstated
    // create: its delta counter is non-zero before the late hook ever sees it.
    const arriving = newSession(false, HOST_ID);
    const { docResident: _home, ...streamRow } = chatRow({
      chatId: "chat-early",
      revision: 9,
    });
    arriving.store.getState().applyChatRecordDeltas([
      {
        kind: "upsert",
        epicId: EPIC_ID,
        record: streamRow,
      },
    ]);
    await waitForRecordEventOn(() => {
      expect(arriving.store.getState().chatDeltaIncompleteSeq).toBeGreaterThan(
        0,
      );
    }, arriving);

    // The sibling consumer: mounted on the store from its first render, so it
    // seeds the counter as its baseline, reads the list once and warms the
    // entry.
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: { epoch: "E", revision: 5, touchRevision: 1 },
      chats: [
        chatRow({
          chatId: "chat-early",
          revision: streamRow.revision,
          docResident: false,
        }),
      ],
    });
    const sibling = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: wrapperFor(fixture.queryClient, arriving, fixture.client),
    });
    await waitForRecordEventOn(() => {
      expect(
        arriving.store.getState().chats.byId["chat-early"]?.docResident,
      ).toBe(false);
    }, arriving);
    expect(chatCalls(fixture.messenger)).toHaveLength(1);

    // The late hook renders with no session first, then the store arrives.
    const handleBox: { current: OpenedStoreForTest | null } = {
      current: null,
    };
    const late = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: wrapperForHandleBox(
        fixture.queryClient,
        handleBox,
        fixture.client,
      ),
    });
    // Its no-session read settles before the count is taken.
    await waitForRecordEvent(() => {
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    const dispatchedBefore = chatCalls(fixture.messenger).length;
    handleBox.current = arriving;
    late.rerender();

    // The barrier is the query client going idle, not elapsed time. A
    // counter-driven `refetch()` would run in the effect `rerender` flushes,
    // and it marks the entry fetching synchronously. So by the time nothing is
    // fetching, any such read has dispatched and settled.
    await waitForRecordEvent(() => {
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    expect(chatCalls(fixture.messenger)).toHaveLength(dispatchedBefore);

    late.unmount();
    sibling.unmount();
    arriving.store.getState().dispose();
  });
});

describe("R12 - what forces a snapshot instead of the held stamp, and what an older host's snapshot states", () => {
  const STAMP: RecordListStamp = { epoch: "E", revision: 3, touchRevision: 1 };

  /** Answers a snapshot under `STAMP` that lists the chat named by the call's ordinal. */
  function answerSnapshots(publicId: string | null): void {
    let answered = 0;
    fixture.chatHandler.impl = () => {
      answered += 1;
      return {
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: STAMP,
        chats: [chatRow({ chatId: `chat-${String(answered)}`, publicId })],
      };
    };
  }

  /** What a host without the method answers: an error, which is not retried. */
  function listUnsupported(): HostRpcError {
    return new HostRpcError({
      code: "E_HOST_UNSUPPORTED",
      message: "The record list is unsupported.",
      requestId: "req-unsupported",
      method: "epic.listChatRecords",
      fatalDetails: null,
    });
  }

  /** The nth answer is dispatched, answered and applied to the store. */
  async function untilApplied(answers: number): Promise<void> {
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(answers);
      expect(fixture.handle.store.getState().chats.allIds).toContain(
        `chat-${String(answers)}`,
      );
    });
  }

  async function mountAndAnswerOnce(): Promise<{ unmount: () => void }> {
    // The link is up from the start: the first connect is not a return.
    fixture.handle.store.setState({ hostTransportStatus: "open" });
    answerSnapshots(null);
    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await untilApplied(1);
    return view;
  }

  it("sends the held stamp on a plain re-read, and an unconditional snapshot after a mutation invalidated the list", async () => {
    const view = await mountAndAnswerOnce();

    repollChatRecords(fixture.queryClient);
    await untilApplied(2);
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(STAMP);

    invalidateEpicChatRecords(fixture.queryClient, HOST_ID);
    await untilApplied(3);
    expect(chatCalls(fixture.messenger)[2]?.knownRevision).toBeNull();

    repollChatRecords(fixture.queryClient);
    await untilApplied(4);
    expect(chatCalls(fixture.messenger)[3]?.knownRevision).toEqual(STAMP);

    view.unmount();
  });

  it("asks for an unconditional snapshot at once when the task's host link comes back after dropping", async () => {
    const view = await mountAndAnswerOnce();

    act(() => {
      fixture.handle.store.setState({ hostTransportStatus: "reconnecting" });
    });
    expect(chatCalls(fixture.messenger)).toHaveLength(1);
    act(() => {
      fixture.handle.store.setState({ hostTransportStatus: "open" });
    });
    // No re-read is asked for here: the return itself sends the request.
    await untilApplied(2);
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();

    repollChatRecords(fixture.queryClient);
    await untilApplied(3);
    expect(chatCalls(fixture.messenger)[2]?.knownRevision).toEqual(STAMP);

    view.unmount();
  });

  it("keeps the held stamp across a link that never dropped", async () => {
    const view = await mountAndAnswerOnce();

    act(() => {
      fixture.handle.store.setState({ hostTransportStatus: "open" });
    });
    repollChatRecords(fixture.queryClient);
    await untilApplied(2);

    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(STAMP);

    view.unmount();
  });

  it("asks for an unconditional snapshot at once when the negotiated version of the list changes", async () => {
    const view = await mountAndAnswerOnce();

    recordNegotiatedHostManifest(HOST_ID, {
      "epic.listChatRecords": { major: 1, minor: 8 },
    });
    // No re-read is asked for here: the version change itself sends the request.
    await untilApplied(2);
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();

    repollChatRecords(fixture.queryClient);
    await untilApplied(3);
    expect(chatCalls(fixture.messenger)[2]?.knownRevision).toEqual(STAMP);

    view.unmount();
  });

  describe("a first connection and a return through connecting", () => {
    function openLink(): void {
      act(() => {
        fixture.handle.store.setState({ hostTransportStatus: "open" });
      });
    }

    function mountTabs(tabs: number): Array<{ unmount: () => void }> {
      fixture.handle.store.setState({
        hostTransportStatus: "connecting",
        hasConnectedOnce: false,
      });
      return Array.from({ length: tabs }, () =>
        renderHook(useBothRecordSyncHooks, { wrapper: fixture.Wrapper }),
      );
    }

    it.each([{ tabs: 1 }, { tabs: 2 }])(
      "asks nothing more when the first connection opens after the answer, with $tabs tab(s), and the next poll keeps the stamp",
      async ({ tabs }) => {
        answerSnapshots(null);
        const views = mountTabs(tabs);
        await untilApplied(1);

        const asked = await askedInTheWindowAfter(openLink, 0);

        expect(asked).toBe(0);
        repollChatRecords(fixture.queryClient);
        await untilApplied(2);
        expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(STAMP);
        for (const view of views) view.unmount();
      },
    );

    it("asks nothing more when the first connection opens while the first request is out, and the next poll keeps the stamp", async () => {
      const reply = Promise.withResolvers<ChatListResponse>();
      const arrived = Promise.withResolvers<void>();
      fixture.chatHandler.impl = () => {
        arrived.resolve();
        return reply.promise;
      };
      const views = mountTabs(1);
      await arrived.promise;
      openLink();

      await quietWindowAfter(
        () => {
          reply.resolve({
            kind: "snapshot",
            publicationRedirectRevision: null,
            listStamp: STAMP,
            chats: [chatRow({ chatId: "chat-1", publicId: null })],
          });
        },
        () => {
          expect(fixture.handle.store.getState().chats.allIds).toContain(
            "chat-1",
          );
        },
      );

      expect(chatCalls(fixture.messenger)).toHaveLength(1);
      answerSnapshots(null);
      repollChatRecords(fixture.queryClient);
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(2);
        expect(fixture.queryClient.isFetching()).toBe(0);
      });
      expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(STAMP);
      for (const view of views) view.unmount();
    });

    it("asks again when the first connection opens before the first request fails", async () => {
      const failing = Promise.withResolvers<ChatListResponse>();
      const arrived = Promise.withResolvers<void>();
      fixture.chatHandler.impl = () => {
        arrived.resolve();
        return failing.promise;
      };
      const views = mountTabs(1);
      await arrived.promise;
      openLink();
      answerSnapshots(null);

      await quietWindowAfter(
        () => {
          failing.reject(listUnsupported());
        },
        () => {
          expect(fixture.handle.store.getState().chats.allIds).toContain(
            "chat-1",
          );
        },
      );

      expect(chatCalls(fixture.messenger)).toHaveLength(2);
      expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();
      for (const view of views) view.unmount();
    });

    it("asks again when the first connection opens after the first request failed", async () => {
      fixture.chatHandler.impl = () => {
        throw listUnsupported();
      };
      const views = mountTabs(1);
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(1);
        expect(fixture.queryClient.isFetching()).toBe(0);
      });
      answerSnapshots(null);

      await quietWindowAfter(openLink, () => {
        expect(fixture.handle.store.getState().chats.allIds).toContain(
          "chat-1",
        );
      });

      expect(chatCalls(fixture.messenger)).toHaveLength(2);
      expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();
      for (const view of views) view.unmount();
    });

    it("asks nothing more when the records link first opens after the control link connected and the cloud reported connected", async () => {
      answerSnapshots(null);
      const { handle, lanes } = openUnservedSession(false, HOST_ID);
      // A genuine first connect of the control lane, before the records lane
      // has opened: the task has connected once, its transport is dialling.
      act(() => {
        lanes.statusCallbacks().onConnectionStatus("open", null, null, null);
        lanes.statusCallbacks().onSnapshot(
          laneStatusSnapshot({
            authorityEpoch: "epoch-1",
            permissionRole: "editor",
            deletion: LIVE_TASK,
            chatMigrationGeneration: null,
          }),
          true,
        );
      });
      const connecting = handle.store.getState();
      expect([
        connecting.hostTransportStatus,
        connecting.hasConnectedOnce,
      ]).toEqual(["connecting", true]);
      const view = renderHook(useBothRecordSyncHooks, {
        wrapper: wrapperFor(fixture.queryClient, handle, fixture.client),
      });
      await waitForRecordEventOn(() => {
        expect(handle.store.getState().chats.allIds).toContain("chat-1");
      }, handle);

      const asked = await askedInTheWindowAfter(() => {
        act(() => {
          lanes.stateCallbacks().onConnectionStatus("open", null, null, null);
        });
      }, 0);

      expect(handle.store.getState().hostTransportStatus).toBe("open");
      expect(asked).toBe(0);
      repollChatRecords(fixture.queryClient);
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(2);
        expect(fixture.queryClient.isFetching()).toBe(0);
      });
      expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(STAMP);
      view.unmount();
      handle.store.getState().dispose();
    });

    it("recovers once after the link opens when the refresh started before it fails, over a cached list that already failed once", async () => {
      answerSnapshots(null);
      const views = mountTabs(1);
      await untilApplied(1);
      fixture.chatHandler.impl = () => {
        throw listUnsupported();
      };
      repollChatRecords(fixture.queryClient);
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(2);
        expect(fixture.queryClient.isFetching()).toBe(0);
      });
      // An unconditional refresh is held out, over a read that holds both
      // data and an error.
      const held = Promise.withResolvers<ChatListResponse>();
      fixture.chatHandler.impl = () => held.promise;
      invalidateEpicChatRecords(fixture.queryClient, HOST_ID);
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(3);
      });
      openLink();
      fixture.chatHandler.impl = () => ({
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: STAMP,
        chats: [chatRow({ chatId: "chat-recovered", publicId: null })],
      });

      await quietWindowAfter(
        () => {
          held.reject(listUnsupported());
        },
        () => {
          expect(fixture.handle.store.getState().chats.allIds).toContain(
            "chat-recovered",
          );
          expect(fixture.queryClient.isFetching()).toBe(0);
        },
      );

      expect(chatCalls(fixture.messenger)).toHaveLength(4);
      expect(chatCalls(fixture.messenger)[3]?.knownRevision).toBeNull();
      expect(fixture.handle.store.getState().chats.allIds).toContain(
        "chat-recovered",
      );
      for (const view of views) view.unmount();
    });

    it("keeps public ids and the next stamp when the first handshake teaches @1.8 before the first reply", async () => {
      onTestFinished(wholeChatListDemand(fixture.handle.store).acquire());
      fixture.handle.store.setState({ hostTransportStatus: "open" });
      resetNegotiatedManifests();
      fixture.chatHandler.impl = () => {
        recordNegotiatedHostManifest(HOST_ID, {
          "epic.listChatRecords": { major: 1, minor: 8 },
        });
        return {
          kind: "snapshot",
          publicationRedirectRevision: null,
          listStamp: STAMP,
          chats: [chatRow({ chatId: "chat-1", publicId: "pub-1" })],
        };
      };
      const view = renderHook(useBothRecordSyncHooks, {
        wrapper: fixture.Wrapper,
      });
      const heldPublicId = (): string | null | undefined =>
        fixture.handle.store.getState().chatRecordRefs.byKey[
          chatRecordKey(VIEWER_ID, HOST_ID, "chat-1")
        ]?.publicId;

      await quietWindowAfter(
        () => undefined,
        () => {
          expect(heldPublicId()).toBe("pub-1");
        },
      );

      expect(chatCalls(fixture.messenger)).toHaveLength(1);
      repollChatRecords(fixture.queryClient);
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(2);
        expect(fixture.queryClient.isFetching()).toBe(0);
      });
      expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(STAMP);
      expect(heldPublicId()).toBe("pub-1");
      view.unmount();
    });

    it("asks for a snapshot at once when the link returns through connecting after it dropped", async () => {
      answerSnapshots(null);
      const views = mountTabs(1);
      openLink();
      await untilApplied(1);

      act(() => {
        fixture.handle.store.setState({ hostTransportStatus: "connecting" });
      });
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
      openLink();

      await untilApplied(2);
      expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();
      for (const view of views) view.unmount();
    });
  });

  describe("at a downgrade to @1.7", () => {
    const key = chatRecordKey(VIEWER_ID, HOST_ID, "chat-1");

    it("states no public id after the snapshot, and no unchanged reply keeps the richer value", async () => {
      recordNegotiatedHostManifest(HOST_ID, {
        "epic.listChatRecords": { major: 1, minor: 8 },
      });
      // A @1.8 answer states the public id; once the host is @1.7 its rows
      // upgrade to `null` and an unconditional request is answered in full,
      // while a conditional one would be answered `unchanged`.
      const downgraded = { current: false };
      fixture.chatHandler.impl = (params) =>
        params.knownRevision !== null
          ? {
              kind: "unchanged",
              publicationRedirectRevision: null,
              listStamp: STAMP,
              touched: [],
            }
          : {
              kind: "snapshot",
              publicationRedirectRevision: null,
              listStamp: STAMP,
              chats: [
                chatRow({
                  chatId: "chat-1",
                  publicId: downgraded.current ? null : "pub-1",
                }),
              ],
            };
      const view = renderHook(useBothRecordSyncHooks, {
        wrapper: fixture.Wrapper,
      });
      await waitForRecordEvent(() => {
        expect(
          fixture.handle.store.getState().chatRecordRefs.byKey[key]?.publicId,
        ).toBe("pub-1");
      });

      downgraded.current = true;
      recordNegotiatedHostManifest(HOST_ID, {
        "epic.listChatRecords": { major: 1, minor: 7 },
      });

      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(2);
        expect(
          Object.hasOwn(
            fixture.handle.store.getState().chatRecordRefs.byKey,
            key,
          ),
        ).toBe(true);
        expect(
          fixture.handle.store.getState().chatRecordRefs.byKey[key]?.publicId,
        ).toBeUndefined();
      });
      expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();

      view.unmount();
    });
  });

  describe("an edge while the first request is out", () => {
    const key = chatRecordKey(VIEWER_ID, HOST_ID, "chat-1");

    /**
     * Holds the first two list dispatches. `arrived` settles when a dispatch
     * reaches the host; `reply` answers it with chat-1 under `publicId`, as a
     * host that states it whatever version it was asked at.
     */
    function holdDispatches() {
      const held = () => {
        const arrived = Promise.withResolvers<void>();
        const response = Promise.withResolvers<ChatListResponse>();
        return {
          arrive: () => arrived.resolve(),
          arrived: arrived.promise,
          response: response.promise,
          refuse: () => response.reject(listUnsupported()),
          reply: (publicId: string) =>
            response.resolve({
              kind: "snapshot",
              publicationRedirectRevision: null,
              listStamp: STAMP,
              chats: [chatRow({ chatId: "chat-1", publicId })],
            }),
        };
      };
      const first = held();
      const second = held();
      const queue = [first, second];
      fixture.chatHandler.impl = () => {
        const next = queue.shift();
        if (next === undefined) throw new Error("a third list request");
        next.arrive();
        return next.response;
      };
      return { first, second };
    }

    /** Settles on the store write that makes `holds` true. */
    function whenStore(
      holds: (state: OpenEpicState) => boolean,
    ): Promise<void> {
      const reached = Promise.withResolvers<void>();
      const unsubscribe = fixture.handle.store.subscribe((state) => {
        if (!holds(state)) return;
        unsubscribe();
        reached.resolve();
      });
      return reached.promise;
    }

    function listFetches(): number {
      return fixture.queryClient.isFetching({
        queryKey: hostQueryKeys.methodScope(HOST_ID, "epic.listChatRecords"),
      });
    }

    function heldRefKeys(): string[] {
      return Object.keys(fixture.handle.store.getState().chatRecordRefs.byKey);
    }

    function publicIdHeld(): string | null | undefined {
      return fixture.handle.store.getState().chatRecordRefs.byKey[key]
        ?.publicId;
    }

    function negotiateList(minor: number): void {
      recordNegotiatedHostManifest(HOST_ID, {
        "epic.listChatRecords": { major: 1, minor },
      });
    }

    /** Mounts the list over a link that is up, with the first request out. */
    async function mountWithFirstRequestOut(
      askedAtMinor: number,
      tabs: number,
    ) {
      fixture.handle.store.setState({ hostTransportStatus: "open" });
      negotiateList(askedAtMinor);
      const dispatches = holdDispatches();
      const views = Array.from({ length: tabs }, () =>
        renderHook(useBothRecordSyncHooks, { wrapper: fixture.Wrapper }),
      );
      const view = {
        unmount: (): void => {
          for (const tab of views) tab.unmount();
        },
      };
      await dispatches.first.arrived;
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        false,
      );
      return { ...dispatches, view };
    }

    const overtakingEdges = [
      {
        edge: "an upgrade of the list from @1.7 to @1.8",
        askedAtMinor: 7,
        cross: (): void => negotiateList(8),
        firstStates: undefined,
        secondStates: "pub-2",
      },
      {
        edge: "a downgrade of the list from @1.8 to @1.7",
        askedAtMinor: 8,
        cross: (): void => negotiateList(7),
        firstStates: "pub-1",
        secondStates: undefined,
      },
      {
        edge: "a reconnect of the task's host link",
        askedAtMinor: 8,
        cross: (): void => {
          fixture.handle.store.setState({
            hostTransportStatus: "reconnecting",
          });
          fixture.handle.store.setState({ hostTransportStatus: "open" });
        },
        firstStates: "pub-1",
        secondStates: "pub-2",
      },
    ];

    it.each(
      overtakingEdges.flatMap((edge) => [
        { ...edge, tabs: 1 },
        { ...edge, tabs: 2 },
      ]),
    )(
      "asks once more, for a snapshot, as soon as the answer overtaken by $edge is applied, with $tabs tab(s)",
      async ({ askedAtMinor, cross, firstStates, secondStates, tabs }) => {
        const { first, second, view } = await mountWithFirstRequestOut(
          askedAtMinor,
          tabs,
        );
        act(() => {
          cross();
        });
        expect(chatCalls(fixture.messenger)).toHaveLength(1);

        const firstApplied = whenStore(
          (state) => state.chatRecordListAuthoritative,
        );
        first.reply("pub-1");
        await firstApplied;
        // Already under way in the step that applied the answer: no poll or
        // retry timer has had a turn to ask it.
        expect(listFetches()).toBe(1);
        expect(heldRefKeys()).toEqual([key]);
        expect(publicIdHeld()).toBe(firstStates);
        await second.arrived;
        expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();

        const secondApplied = whenStore(
          (state) => state.chatRecordRefs.byKey[key]?.publicId === secondStates,
        );
        second.reply("pub-2");
        await secondApplied;
        expect(heldRefKeys()).toEqual([key]);
        expect(listFetches()).toBe(0);
        expect(chatCalls(fixture.messenger)).toHaveLength(2);

        view.unmount();
      },
    );

    it("asks once more when a host that gained the list while the first request was out refuses that request as unsupported, and applies the answer", async () => {
      onTestFinished(wholeChatListDemand(fixture.handle.store).acquire());
      fixture.handle.store.setState({ hostTransportStatus: "open" });
      resetNegotiatedManifests();
      const { first, second } = holdDispatches();
      const view = renderHook(useBothRecordSyncHooks, {
        wrapper: fixture.Wrapper,
      });
      await first.arrived;
      act(() => {
        negotiateList(8);
      });
      expect(chatCalls(fixture.messenger)).toHaveLength(1);

      const refused = whenStore((state) => state.chatRecordListFailed);
      first.refuse();
      await refused;
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        false,
      );
      expect(listFetches()).toBe(1);
      await second.arrived;
      const applied = whenStore(
        (state) => state.chatRecordRefs.byKey[key]?.publicId === "pub-2",
      );
      second.reply("pub-2");
      await applied;

      expect(listFetches()).toBe(0);
      expect(chatCalls(fixture.messenger)).toHaveLength(2);

      view.unmount();
    });

    it.each([{ tabs: 1 }, { tabs: 2 }])(
      "asks exactly once more after an edge during a first request, with a host that fails every call and $tabs tab(s) open",
      async ({ tabs }) => {
        fixture.handle.store.setState({ hostTransportStatus: "open" });
        const arrived = Promise.withResolvers<void>();
        const failing = Promise.withResolvers<ChatListResponse>();
        fixture.chatHandler.impl = () => {
          arrived.resolve();
          return failing.promise;
        };
        const views = Array.from({ length: tabs }, () =>
          renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
            wrapper: fixture.Wrapper,
          }),
        );
        await arrived.promise;
        act(() => {
          fixture.handle.store.setState({
            hostTransportStatus: "reconnecting",
          });
          fixture.handle.store.setState({ hostTransportStatus: "open" });
        });
        expect(chatCalls(fixture.messenger)).toHaveLength(1);

        const asked = await askedInTheWindowAfter(() => {
          failing.reject(listUnsupported());
        }, 1);

        expect(asked).toBe(1);
        expect(listFetches()).toBe(0);
        for (const view of views) view.unmount();
      },
    );

    it("asks one corrective snapshot, and applies its public id, when the version flips between @1.8 and @1.7 before the first reply", async () => {
      onTestFinished(wholeChatListDemand(fixture.handle.store).acquire());
      fixture.handle.store.setState({ hostTransportStatus: "open" });
      resetNegotiatedManifests();
      const { first, second } = holdDispatches();
      const view = renderHook(useBothRecordSyncHooks, {
        wrapper: fixture.Wrapper,
      });
      await first.arrived;
      // Replies from different connections: no version was known at dispatch.
      act(() => {
        negotiateList(8);
        negotiateList(7);
        negotiateList(8);
      });
      expect(chatCalls(fixture.messenger)).toHaveLength(1);

      const firstApplied = whenStore(
        (state) => state.chatRecordListAuthoritative,
      );
      first.reply("pub-1");
      await firstApplied;
      expect(publicIdHeld()).toBeUndefined();
      await second.arrived;
      expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();

      const secondApplied = whenStore(
        (state) => state.chatRecordRefs.byKey[key]?.publicId === "pub-2",
      );
      second.reply("pub-2");
      await secondApplied;

      expect(listFetches()).toBe(0);
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
      view.unmount();
    });

    it("asks exactly once when nothing changed while the first request was out", async () => {
      const { first, view } = await mountWithFirstRequestOut(8, 1);

      const firstApplied = whenStore(
        (state) => state.chatRecordListAuthoritative,
      );
      // The fake clock starts before the reply, so a request the reply
      // schedules on a timer is run by the window, with the hook still
      // mounted.
      const asked = await askedInTheWindowAfter(() => {
        first.reply("pub-1");
      }, 0);
      await firstApplied;

      expect(asked).toBe(0);
      expect(listFetches()).toBe(0);
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
      expect(publicIdHeld()).toBe("pub-1");

      view.unmount();
    });
  });
});

describe("R13 - a stream frame's stamp reaches the next dispatch only when the chat references took the frame", () => {
  const STAMP: RecordListStamp = { epoch: "E", revision: 3, touchRevision: 1 };

  it.each([
    {
      client: "built for another account",
      builtFor: "viewer-2",
      taken: false,
      sent: STAMP,
      opens: true,
    },
    {
      client: "whose builder recorded no viewer",
      builtFor: null,
      taken: false,
      sent: STAMP,
      opens: false,
    },
    {
      client: "built for the signed-in viewer",
      builtFor: VIEWER_ID,
      taken: true,
      sent: { ...STAMP, revision: 4 },
      opens: true,
    },
  ])(
    "after a frame from a client $client, the next dispatch carries revision $sent.revision",
    async ({ builtFor, taken, sent, opens }) => {
      // The mount applies a frame in a task it posts; here that task runs at once.
      vi.stubGlobal(
        "MessageChannel",
        class {
          readonly port1: {
            onmessage: (() => void) | null;
            close: () => void;
          } = { onmessage: null, close: () => undefined };
          readonly port2 = { postMessage: () => this.port1.onmessage?.() };
        },
      );
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      fixture.chatHandler.impl = () => ({
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: STAMP,
        chats: [chatRow({ chatId: "chat-1" })],
      });
      const client = new FakeStreamClient(true);
      if (builtFor !== null) recordStreamClientViewer(client, builtFor);
      recordStream.client = client;
      getOpenEpicRegistry().acquire(EPIC_ID, () => fixture.handle);
      handleHostIds.set(fixture.handle, HOST_ID);
      const view = renderHook(useBothRecordSyncHooks, {
        wrapper: fixture.Wrapper,
      });
      render(createElement(ChatRecordsStreamMount), {
        wrapper: fixture.Wrapper,
      });
      await waitForRecordEvent(() => {
        expect(fixture.handle.store.getState().chats.allIds).toContain(
          "chat-1",
        );
      });

      const deliver = recordStream.deliver;
      if (!opens) {
        expect(deliver).toBeNull();
        expect(chatCalls(fixture.messenger)).toHaveLength(1);
        repollChatRecords(fixture.queryClient);
        await waitForRecordEvent(() => {
          expect(chatCalls(fixture.messenger)).toHaveLength(2);
        });
        expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(STAMP);
        view.unmount();
        return;
      }
      if (deliver === null) throw new Error("registered stream did not open");
      // A known row moving on, so the frame itself asks for no re-read.
      const { docResident: _home, ...streamRow } = chatRow({
        chatId: "chat-1",
        revision: 2,
      });
      const heldRefs = () =>
        Object.values(fixture.handle.store.getState().chatRecordRefs.byKey);
      const priorRefs = heldRefs();
      expect(priorRefs).toHaveLength(1);
      expect(priorRefs[0]?.publicId).not.toBe("pub-frame");

      act(() => {
        deliver(
          {
            kind: "upsert",
            epicId: EPIC_ID,
            record: { ...streamRow, publicId: "pub-frame" },
          },
          { epoch: "E", revision: 4 },
          null,
        );
      });
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
      expect(heldRefs().map((ref) => ref.publicId)).toEqual([
        taken ? "pub-frame" : priorRefs[0]?.publicId,
      ]);
      expect(heldRefs()[0] === priorRefs[0]).toBe(!taken);

      repollChatRecords(fixture.queryClient);
      await waitForRecordEvent(() => {
        expect(chatCalls(fixture.messenger)).toHaveLength(2);
      });
      expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(sent);

      view.unmount();
    },
  );
});

describe("two tabs of one task, which share the session and the list's cache entry", () => {
  function mountTab(): () => void {
    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    return view.unmount;
  }

  /** One tab over a link that is up, its first list answer applied. */
  async function mountFirstTab(): Promise<() => void> {
    fixture.handle.store.setState({ hostTransportStatus: "open" });
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: { epoch: "E", revision: 3, touchRevision: 1 },
      chats: [chatRow({ chatId: "chat-1" })],
    });
    const unmount = mountTab();
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
    });
    return unmount;
  }

  function dropAndRestoreLink(): void {
    act(() => {
      fixture.handle.store.setState({ hostTransportStatus: "reconnecting" });
      fixture.handle.store.setState({ hostTransportStatus: "open" });
    });
  }

  async function reconnectAndAwaitAnswer(): Promise<void> {
    const before = chatCalls(fixture.messenger).length;
    dropAndRestoreLink();
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(before + 1);
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
  }

  it("remounts stale cached data after the last reader detached without its old stamp", async () => {
    const unmount = await mountFirstTab();
    unmount();
    expect(fixture.handle.store.getState().chatRecordListReaders).toBe(0);

    // Make the cached answer stale without changing the stamp's facts.
    await fixture.queryClient.invalidateQueries({
      queryKey: hostQueryKeys.methodScope(HOST_ID, "epic.listChatRecords"),
      refetchType: "none",
    });
    const unmountAgain = mountTab();
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toBeNull();
    unmountAgain();
  });

  it("sends a gap refetch through the reader that remains mounted", async () => {
    // An unmounted observer can still issue a request. Separate transports
    // reveal which tab the shared subscription asked to repair the gap.
    const alternateMessenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "alternate-list-request",
      handlers: {
        "epic.listChatRecords": () => ({
          kind: "snapshot",
          publicationRedirectRevision: null,
          listStamp: { epoch: "E", revision: 6, touchRevision: 1 },
          chats: [
            chatRow({
              chatId: "chat-1",
              revision: 2,
              title: "Re-read by remaining tab",
            }),
          ],
        }),
      },
    });
    const alternateClient = requesterForList(
      fixture.queryClient,
      mockLocalHostEntry,
      alternateMessenger,
    );
    // Installing a request context invalidates host queries. Both clients
    // must be ready before the first tab fills their shared cache.
    vi.useFakeTimers({ toFake: ["Date"] });
    const unmount = await mountFirstTab();
    const remainingView = renderHook(useBothRecordSyncHooks, {
      wrapper: wrapperFor(fixture.queryClient, fixture.handle, alternateClient),
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chatRecordListReaders).toBe(2);
    });

    unmount();
    expect(fixture.handle.store.getState().chatRecordListReaders).toBe(1);
    expect(fixture.queryClient.isFetching()).toBe(0);
    expect(chatCalls(alternateMessenger)).toHaveLength(0);
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 5 }, null);

    await waitForRecordEvent(() => {
      expect(chatCalls(alternateMessenger)).toHaveLength(1);
      expect(chatCalls(fixture.messenger)).toHaveLength(1);
      expect(fixture.handle.store.getState().chats.byId["chat-1"]?.title).toBe(
        "Re-read by remaining tab",
      );
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    expect(chatCalls(alternateMessenger)[0]?.knownRevision).toBeNull();

    remainingView.unmount();
  });

  it("lets a late sibling observe a contiguous delta without restoring the cached snapshot stamp", async () => {
    await mountFirstTab();

    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 4 }, null);
    mountTab();

    const asked = await askedInTheWindowAfter(() => {
      publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 5 }, null);
    }, 0);
    expect(asked).toBe(0);

    const beforePoll = chatCalls(fixture.messenger).length;
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(beforePoll + 1);
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    expect(chatCalls(fixture.messenger).at(-1)?.knownRevision).toEqual({
      epoch: "E",
      revision: 5,
      touchRevision: 1,
    });
  });

  it.each([
    { name: "with no edge behind the first", reconnectFirst: false },
    {
      name: "after a reconnect the first tab lived through",
      reconnectFirst: true,
    },
  ])(
    "a second tab asks nothing when it opens $name",
    async ({ reconnectFirst }) => {
      await mountFirstTab();
      if (reconnectFirst) await reconnectAndAwaitAnswer();

      const asked = await askedInTheWindowAfter(mountTab, 0);

      expect(asked).toBe(0);
      expect(fixture.queryClient.isFetching()).toBe(0);
    },
  );

  it("asks one unconditional request for both tabs when the list's negotiated version changes", async () => {
    await mountFirstTab();
    mountTab();

    const asked = await askedInTheWindowAfter(() => {
      act(() => {
        recordNegotiatedHostManifest(HOST_ID, {
          "epic.listChatRecords": { major: 1, minor: 8 },
        });
      });
    }, 1);

    expect(asked).toBe(1);
    expect(chatCalls(fixture.messenger).at(-1)?.knownRevision).toBeNull();
  });

  it("asks one shared unconditional request when the same non-contiguous stream delta reaches both tabs", async () => {
    await mountFirstTab();
    mountTab();

    const asked = await askedInTheWindowAfter(() => {
      publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 5 }, null);
    }, 1);

    expect(asked).toBe(1);
    expect(chatCalls(fixture.messenger).at(-1)?.knownRevision).toBeNull();
  });

  it("settles after a further reconnect with both tabs open, on one unconditional request", async () => {
    await mountFirstTab();
    await reconnectAndAwaitAnswer();
    mountTab();
    const before = chatCalls(fixture.messenger).length;

    const asked = await askedInTheWindowAfter(dropAndRestoreLink, 1);

    expect(asked).toBe(1);
    expect(fixture.queryClient.isFetching()).toBe(0);
    const after = chatCalls(fixture.messenger).slice(before);
    expect(after).toHaveLength(asked);
    expect(after.map((call) => call.knownRevision)).toEqual(
      after.map(() => null),
    );
  });
});

describe("an ingest-only chat projection still reconciles mounted writers", () => {
  it("keeps quiet writer state unpublished and publishes only a real writer transition", async () => {
    const writerId = "artifact-mounted-writer";
    const chatRowId = "chat-doc-resident";
    const stamp: RecordListStamp = {
      epoch: "E",
      revision: 1,
      touchRevision: 1,
    };
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: stamp,
      chats: [
        chatRow({
          chatId: chatRowId,
          docResident: true,
          revision: 1,
        }),
      ],
    });
    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toContain(chatRowId);
    });
    await fixture.handle.flush();

    // The writer's artifact is live in the projection: only a live record
    // lets a lost writer become writable again.
    fixture.handle.store.setState({
      artifacts: {
        byId: {
          [writerId]: {
            id: writerId,
            kind: "spec",
            title: "Mounted writer",
            folderName: "mounted-writer",
            parentId: null,
            artifactRoomId: writerId,
            createdAt: 1,
            updatedAt: 1,
            status: null,
            createdManually: true,
          },
        },
        allIds: [writerId],
      },
      artifactRooms: {
        stateByArtifactId: { [writerId]: "ready" },
        bodySyncingByArtifactId: {},
      },
      displayedWriterByArtifactId: { [writerId]: "writable" },
    });
    const observeMountedBody = fixture.handle.observeMountedBody;
    if (observeMountedBody === undefined)
      throw new Error("expected a mounted-body observer");
    const releaseBody = observeMountedBody(writerId, "spec");

    const { store } = fixture.handle;
    const notified = vi.fn();
    const unsubscribe = store.subscribe(notified);
    const ingestRevision = async (revision: number): Promise<void> => {
      const before = store.getState();
      const seq = before.peekChatIngestSeq();
      const answer = before.chatRecordListAnswerSequence.getState();
      fixture.chatHandler.impl = () => ({
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: stamp,
        chats: [chatRow({ chatId: chatRowId, docResident: true, revision })],
      });
      repollChatRecords(fixture.queryClient);
      await waitForRecordEvent(() => {
        expect(
          store.getState().chatRecordListAnswerSequence.getState(),
        ).toBeGreaterThan(answer);
      });
      await fixture.handle.flush();
      expect(store.getState().peekChatIngestSeq()).toBeGreaterThan(seq);
    };
    try {
      const unchangedState = store.getState();
      await ingestRevision(2);
      expect(store.getState()).toBe(unchangedState);
      expect(notified).not.toHaveBeenCalled();

      store.setState({ displayedWriterByArtifactId: { [writerId]: "lost" } });
      const beforeTransition = store.getState();
      notified.mockClear();
      await ingestRevision(3);
      const afterTransition = store.getState();
      expect(afterTransition.displayedWriterByArtifactId[writerId]).toBe(
        "writable",
      );
      expect(notified).toHaveBeenCalledTimes(1);
      expect(
        Object.keys(beforeTransition).filter(
          (key) =>
            Reflect.get(beforeTransition, key) !==
            Reflect.get(afterTransition, key),
        ),
      ).toEqual(["displayedWriterByArtifactId"]);
    } finally {
      unsubscribe();
      releaseBody();
      view.unmount();
    }
  });
});

describe("a chat ingest-only projection retries an awaiting body room", () => {
  it("retries the real body materialization after the room becomes ready", async () => {
    const bodyArtifactId = "artifact-awaiting-room";
    const lanes = createLaneSessionDriver({
      onLanesOpened: null,
      unaries: answeringWorkspaceContext(
        emptyWorkspaceContext({
          epicId: EPIC_ID,
          title: "Epic revision gating",
          permissionRole: "editor",
        }),
      ),
    });
    const handle = openStoreForTestAtHost(
      {
        epicId: EPIC_ID,
        userId: VIEWER_ID,
        factories: lanes.factories,
        writeCommand: null,
      },
      HOST_ID,
    );
    let unmount = (): void => undefined;
    try {
      lanes.serve(
        laneTask({
          title: "Epic revision gating",
          permissionRole: "editor",
          artifactRecords: [
            laneArtifactRecord({
              id: bodyArtifactId,
              title: "Awaiting body",
              parentId: null,
              revision: 1,
              kind: "spec",
            }),
          ],
        }),
      );
      await handle.flush();
      const initialListStamp: RecordListStamp = {
        epoch: "E",
        revision: 1,
        touchRevision: 1,
      };
      fixture.chatHandler.impl = () => ({
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: initialListStamp,
        chats: [
          chatRow({
            chatId: "chat-doc-resident",
            docResident: true,
            revision: 1,
          }),
        ],
      });
      const view = renderHook(useBothRecordSyncHooks, {
        wrapper: wrapperFor(fixture.queryClient, handle, fixture.client),
      });
      unmount = view.unmount;
      await waitForRecordEventOn(() => {
        expect(handle.store.getState().chats.allIds).toContain(
          "chat-doc-resident",
        );
      }, handle);
      await handle.flush();

      const initialState = handle.store.getState();
      expect(Object.keys(initialState.artifacts.byId)).toContain(
        bodyArtifactId,
      );
      const artifact = initialState.artifacts.byId[bodyArtifactId];
      // Exercise the room-backed reconciliation branch while keeping the actual
      // in-process worker and body/materialize bridge in the lane arm.
      handle.store.setState({
        installedArm: null,
        artifacts: {
          ...initialState.artifacts,
          byId: {
            ...initialState.artifacts.byId,
            [bodyArtifactId]: { ...artifact, artifactRoomId: bodyArtifactId },
          },
        },
      });

      const materializations: RuntimeWorkerCallResponse<RuntimeWorkerCallKind>[] =
        [];
      const workerCall = handle.workerPort.call.bind(handle.workerPort);
      handle.workerPort.call = async function <K extends RuntimeWorkerCallKind>(
        kind: K,
        request: RuntimeWorkerCallRequest<K>,
        transfer: readonly ArrayBuffer[],
      ): Promise<RuntimeWorkerCallResponse<K>> {
        const response = await workerCall(kind, request, transfer);
        if (kind === "body/materialize") materializations.push(response);
        return response;
      };

      const bodyLease = handle.store
        .getState()
        .acquireResidentArtifactBodyLease(bodyArtifactId, "immediate");
      const residentSettled = bodyLease.resident.then(
        () => "resident",
        () => "ended",
      );
      try {
        await handle.flush();
        expect(materializations[0]).toMatchObject({
          docKey: bodyArtifactId,
          update: null,
        });

        handle.store.setState({
          artifactRooms: {
            ...handle.store.getState().artifactRooms,
            stateByArtifactId: {
              ...handle.store.getState().artifactRooms.stateByArtifactId,
              [bodyArtifactId]: "ready",
            },
          },
        });
        await handle.flush();
        expect(materializations).toHaveLength(1);
        const ingestSeqBefore = handle.store.getState().peekChatIngestSeq();
        const chatsBefore = handle.store.getState().chats;
        const answerSequence = handle.store
          .getState()
          .chatRecordListAnswerSequence.getState();
        const nextListStamp: RecordListStamp = {
          epoch: "E",
          revision: 2,
          touchRevision: 1,
        };
        fixture.chatHandler.impl = () => ({
          kind: "snapshot",
          publicationRedirectRevision: null,
          listStamp: nextListStamp,
          chats: [
            chatRow({
              chatId: "chat-doc-resident",
              docResident: true,
              revision: 2,
            }),
          ],
        });
        repollChatRecords(fixture.queryClient);
        await waitForRecordEventOn(() => {
          expect(chatCalls(fixture.messenger)).toHaveLength(2);
          expect(
            handle.store.getState().chatRecordListAnswerSequence.getState(),
          ).toBeGreaterThan(answerSequence);
        }, handle);
        await handle.flush();

        expect(handle.store.getState().peekChatIngestSeq()).toBeGreaterThan(
          ingestSeqBefore,
        );
        expect(handle.store.getState().chats).toBe(chatsBefore);
        expect(materializations).toHaveLength(2);
        expect(materializations[1]).toMatchObject({
          docKey: bodyArtifactId,
          update: null,
        });
      } finally {
        bodyLease.release();
        await residentSettled;
      }
    } finally {
      handle.dispose();
      unmount();
    }
  });
});

/** The pool can resolve a named copy while the whole list still omits it. */
const MODEL_OTHER_HOST = "model-other-host";
const MODEL_ROW = "model-resident";
const MODEL_LINK = "model-link";
const MODEL_NEXT_HOST = "model-next-host";

interface SavedModelFrame {
  readonly delta: ChatRecordDelta;
  readonly position: RecordListRevision;
  readonly shortPosition: RecordListRevision | null;
}

function seedRecordEvents(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value >>> 16;
  };
}

class ModelRecordHost {
  readonly listed = new Map([
    [MODEL_ROW, chatRow({ chatId: MODEL_ROW, title: "Resident" })],
  ]);
  private point = new Map<string, ChatRow>();
  private revision = 0;
  private listEpoch = "model:";
  private shortRevision = 0;
  private shortListEpoch = "model-short:";
  private readonly finishList: Array<() => void> = [];
  holdList = false;
  readonly replies: ChatListResponse["kind"][] = [];

  respond(
    params: ChatListRequest,
  ): ChatListResponse | Promise<ChatListResponse> {
    // The stream has the last list's epoch. Only the poll recomputes its
    // eviction suffix, so a drop and hydrate can leave that suffix unchanged.
    const short = params.select?.kind === "without-agents";
    const rows = [...this.listed.values()].filter(
      (row) => !short || row.chatKind !== "agent",
    );
    const suffix = rows
      .filter(({ evicted }) => evicted)
      .map(({ chatId }) => chatId)
      .sort()
      .join(",");
    if (short) this.shortListEpoch = "model-short:" + suffix;
    else this.listEpoch = "model:" + suffix;
    const listStamp = {
      ...(short ? this.shortPosition() : this.position()),
      touchRevision: 0,
    };
    const selectFacts = short
      ? { appliedSelect: "without-agents" as const }
      : {};
    const held = params.knownRevision;
    const conditional =
      held?.epoch === listStamp.epoch && held.revision === listStamp.revision;
    const answer: ChatListResponse = conditional
      ? {
          kind: "unchanged",
          listStamp,
          touched: [],
          ...selectFacts,
          publicationRedirectRevision: null,
        }
      : {
          kind: "snapshot",
          listStamp,
          chats: rows,
          ...selectFacts,
          publicationRedirectRevision: null,
        };
    this.replies.push(answer.kind);
    if (!this.holdList) return answer;
    return new Promise((resolve) =>
      this.finishList.push(() => resolve(answer)),
    );
  }

  releaseList(): void {
    this.holdList = false;
    for (const finish of this.finishList.splice(0)) finish();
  }

  position(): RecordListRevision {
    return { epoch: this.listEpoch, revision: this.revision };
  }

  shortPosition(): RecordListRevision {
    return { epoch: this.shortListEpoch, revision: this.shortRevision };
  }

  changeWithoutFrame(): void {
    this.shortRevision += 2;
  }

  update(chatId: string, title: string): ChatRecordDelta {
    this.revision += 1;
    const initial = chatRow({ chatId, ownerEpoch: this.revision });
    const row = {
      ...(this.listed.get(chatId) ?? initial),
      title,
      revision: this.revision + 1,
    };
    this.listed.set(chatId, row);
    if (row.chatKind !== "agent") this.shortRevision += 1;
    const { docResident: _home, ...record } = row;
    return { kind: "upsert", epicId: EPIC_ID, record };
  }

  retract(
    chatId: string,
    originHostId: string,
    reason: "revoked" | "deleted",
  ): ChatRecordDelta {
    this.revision += 1;
    const ownerEpoch = this.listed.get(chatId)?.ownerEpoch ?? 0;
    if (this.listed.get(chatId)?.chatKind !== "agent") this.shortRevision += 1;
    const owner = this.listed.get(chatId);
    this.listed.delete(chatId);
    return {
      kind: "remove",
      epicId: EPIC_ID,
      chatId,
      originHostId,
      ownerUserId: owner?.ownerUserId ?? VIEWER_ID,
      ownerEpoch,
      reason,
    };
  }

  evict(evicted: boolean, chatId: string): void {
    const row = this.listed.get(chatId);
    if (row === undefined) throw new Error("model lost the resident chat");
    this.listed.set(chatId, { ...row, evicted });
  }

  moveLink(hostId: string | null): void {
    if (hostId !== null) {
      this.point.set(
        MODEL_LINK,
        chatRow({
          chatId: MODEL_LINK,
          originHostId: hostId,
          ownerEpoch: hostId === MODEL_NEXT_HOST ? 1 : 0,
        }),
      );
    } else {
      this.point.delete(MODEL_LINK);
    }
  }

  readNames(ids: readonly string[]): LookupReply {
    const chats = ids.flatMap(
      (id) => this.point.get(id) ?? this.listed.get(id) ?? [],
    );
    return rowsAnswer({
      chats,
      absent: ids.filter((id) => !this.point.has(id) && !this.listed.has(id)),
    });
  }

  holdById(row: ChatRow): void {
    this.point.set(row.chatId, row);
  }

  listById(row: ChatRow): void {
    this.point.delete(row.chatId);
    this.listed.set(row.chatId, row);
    this.revision += 1;
  }

  expectedRows(): readonly ChatRow[] {
    return [...this.listed.values(), ...this.point.values()].sort((a, b) =>
      a.chatId.localeCompare(b.chatId),
    );
  }

  prepareRefinements(): void {
    this.listed.set(
      "parent-refinement",
      chatRow({
        chatId: "parent-refinement",
        parentChatId: "artifact",
        parentKind: "artifact",
        revision: 7,
      }),
    );
    this.listed.set(
      "team-copy",
      chatRow({
        chatId: "shared-id",
        ownerUserId: "env_team",
        title: "Team chat",
        revision: 9,
      }),
    );
  }

  publishRefinements(): void {
    this.setParentKind("unconfirmed");
    const team = this.listed.get("team-copy");
    if (team === undefined) throw new Error("model lost the team copy");
    this.listed.set("team-copy", { ...team, origin: "foreign" });
    this.listed.set(
      "shared-id",
      chatRow({
        chatId: "shared-id",
        title: "Personal chat",
        revision: 9,
      }),
    );
  }

  setParentKind(parentKind: ChatRow["parentKind"]): void {
    const row = this.listed.get("parent-refinement");
    if (row === undefined) throw new Error("model lost the child");
    this.listed.set("parent-refinement", { ...row, parentKind });
    this.revision += 1;
  }
}

function oneTurnAtATime() {
  return class {
    readonly port1: { onmessage: (() => void) | null; close: () => void } = {
      onmessage: null,
      close: () => undefined,
    };
    readonly port2 = { postMessage: () => this.port1.onmessage?.() };
  };
}

async function modelPoll(): Promise<void> {
  const before = chatCalls(fixture.messenger).length;
  const answers = fixture.handle.store.getState().chatRecordListAnswerSequence;
  const previous = answers.getState();
  void fixture.queryClient.invalidateQueries({
    queryKey: hostQueryKeys.methodScope(
      fixture.handle.hostId,
      "epic.listChatRecords",
    ),
  });
  await waitForRecordEvent(() => {
    expect(chatCalls(fixture.messenger).length).toBeGreaterThan(before);
    expect(answers.getState()).toBeGreaterThan(previous);
    expect(fixture.queryClient.isFetching()).toBe(0);
  });
  await act(() => fixture.handle.flush());
}

function deliverModelFrame(
  delta: ChatRecordDelta,
  position: RecordListRevision,
  shortPosition: RecordListRevision | null,
): void {
  const deliver = recordStream.deliver;
  if (deliver === null) throw new Error("model record stream is not mounted");
  act(() => deliver(delta, position, shortPosition));
}

function frameOf(model: ModelRecordHost, delta: ChatRecordDelta): void {
  deliverModelFrame(delta, model.position(), model.shortPosition());
}

/** Each seed mixes frames, silent loss, rejected frames, list reads and copies. */
async function mixRecordEvents(
  model: ModelRecordHost,
  next: () => number,
): Promise<void> {
  const names = ["model-left", "model-right", "model-extra"];
  let open = true;
  const saved: SavedModelFrame[] = [];
  let release = (): void => undefined;
  for (let step = 0; step < 20; step += 1) {
    const name = names[next() % names.length];
    switch (next() % 12) {
      case 0:
        if (model.holdList) {
          model.releaseList();
          await waitForRecordEvent(() =>
            expect(fixture.queryClient.isFetching()).toBe(0),
          );
        } else {
          await modelPoll();
        }
        break;
      case 1:
        open = !open;
        noteRecordStream(HOST_ID, open, false);
        break;
      case 2:
        release();
        release = holdChatForOpen(fixture.handle, name, HOST_ID);
        break;
      case 3:
        release();
        break;
      case 4:
        model.evict(next() % 2 === 0, MODEL_ROW);
        break;
      case 5:
        if (fixture.queryClient.isFetching() === 0 && !model.holdList) {
          model.holdList = true;
          repollChatRecords(fixture.queryClient);
        }
        break;
      case 6: {
        const frame = saved.splice(next() % Math.max(1, saved.length), 1).at(0);
        if (open && frame !== undefined)
          deliverModelFrame(frame.delta, frame.position, null);
        break;
      }
      default:
        queueModelEdit(model, next, saved, { name, step, open });
    }
  }
  release();
  if (!open) noteRecordStream(HOST_ID, true, false);
  model.releaseList();
  await waitForRecordEvent(() =>
    expect(fixture.queryClient.isFetching()).toBe(0),
  );
  for (const frame of saved)
    deliverModelFrame(frame.delta, frame.position, null);
  await waitForRecordEvent(() =>
    expect(fixture.queryClient.isFetching()).toBe(0),
  );
  model.evict(false, MODEL_ROW);
  await modelPoll();
}

function queueModelEdit(
  model: ModelRecordHost,
  next: () => number,
  saved: SavedModelFrame[],
  {
    name,
    step,
    open,
  }: { readonly name: string; readonly step: number; readonly open: boolean },
): void {
  const kind = next() % 4;
  const delta =
    kind < 2
      ? model.retract(name, HOST_ID, kind === 0 ? "revoked" : "deleted")
      : model.update(name, `Title ${step}`);
  const delivery = next() % 4;
  if (open && delivery === 0) {
    act(() => recordStream.decodeLoss?.());
  } else if (delivery > 1) {
    saved.push({ delta, position: model.position(), shortPosition: null });
  }
}

async function modelEviction(
  model: ModelRecordHost,
  next: () => number,
): Promise<void> {
  // Capture an unchanged reply, then let a contiguous rename frame state
  // that the chat is evicted. A quiet hydrate restores the old list epoch.
  model.holdList = true;
  const sent = chatCalls(fixture.messenger).length;
  const answered = model.replies.length;
  repollChatRecords(fixture.queryClient);
  await waitForRecordEvent(() => {
    expect(chatCalls(fixture.messenger)).toHaveLength(sent + 1);
  });
  expect(model.replies[answered]).toBe("unchanged");
  model.evict(true, MODEL_ROW);
  frameOf(model, model.update(MODEL_ROW, `Renamed ${next()}`));
  model.evict(false, MODEL_ROW);
  model.releaseList();
  await waitForRecordEvent(() =>
    expect(fixture.queryClient.isFetching()).toBe(0),
  );
}

async function modelDelayedEviction(model: ModelRecordHost): Promise<void> {
  model.evict(true, MODEL_ROW);
  await modelPoll();
  const first = model.update("model-delayed", "Rename A");
  const firstPosition = model.position();
  const second = model.update(MODEL_ROW, "Rename W");
  const secondPosition = model.position();
  // The list already sees both renames while their frames wait to be delivered.
  await modelPoll();
  expect(fixture.handle.store.getState().evictedChatIds.has(MODEL_ROW)).toBe(
    true,
  );

  model.evict(false, MODEL_ROW);
  model.holdList = true;
  const sent = chatCalls(fixture.messenger).length;
  const answers = fixture.handle.store.getState().chatRecordListAnswerSequence;
  const previous = answers.getState();
  deliverModelFrame(first, firstPosition, null);
  await waitForRecordEvent(() => {
    expect(chatCalls(fixture.messenger)).toHaveLength(sent + 1);
  });
  // The second frame repeats the old bit and arrives while the gap read is out.
  deliverModelFrame(second, secondPosition, null);
  model.releaseList();
  await waitForRecordEvent(() => {
    expect(answers.getState()).toBeGreaterThan(previous);
    expect(fixture.queryClient.isFetching()).toBe(0);
  });
  expect(fixture.handle.store.getState().evictedChatIds.has(MODEL_ROW)).toBe(
    true,
  );
}

async function modelOverlappingOpen(
  model: ModelRecordHost,
  computer: LookupComputer,
  seed: number,
): Promise<void> {
  const { handle } = fixture;
  frameOf(model, model.retract(MODEL_LINK, HOST_ID, "revoked"));
  const releaseFeed = ensureChatsHeld(handle, [MODEL_LINK], HOST_ID);
  onTestFinished(releaseFeed);
  model.moveLink(MODEL_OTHER_HOST);
  const pending = Promise.withResolvers<LookupReply>();
  const captured = Promise.withResolvers<void>();
  computer.answer = (ids) => {
    const reply = model.readNames(ids);
    captured.resolve();
    return pending.promise.then(() => reply);
  };
  const release = holdChatForOpen(handle, MODEL_LINK, MODEL_OTHER_HOST);
  await captured.promise;
  noteRecordStream(HOST_ID, false, false);
  const releaseEarly = seed % 2 === 0;
  const nextHost = seed % 5 === 0 ? MODEL_NEXT_HOST : null;
  if (releaseEarly) release();
  if (nextHost !== null) {
    model.moveLink(nextHost);
    noteRecordStream(HOST_ID, true, false);
    await modelPoll();
  }
  computer.answer = (ids) => model.readNames(ids);
  pending.resolve(rowsAnswer({}));
  if (nextHost === null) {
    await waitForRecordEvent(() => {
      const state = handle.store.getState();
      expect(state.chats.byId[MODEL_LINK]?.hostId).toBe(MODEL_OTHER_HOST);
      expect(
        state.chatRecordRefs.byKey[
          chatRecordKey(VIEWER_ID, MODEL_OTHER_HOST, MODEL_LINK)
        ]?.hostId,
      ).toBe(MODEL_OTHER_HOST);
    });
    model.moveLink(null);
  }
  if (!releaseEarly) release();
}

async function openModelHost(
  model: ModelRecordHost,
  beforeList: (() => void) | null,
  short: boolean,
): Promise<LookupComputer> {
  vi.stubGlobal("MessageChannel", oneTurnAtATime());
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const { handle } = fixture;
  fixture.chatHandler.impl = (params) => model.respond(params);
  const manifest = {
    "epic.listChatRecords": { major: 1, minor: short ? 18 : 17 },
    "epic.listChatPublicationTargets": { major: 1, minor: 0 },
  };
  recordNegotiatedHostManifest(handle.hostId, manifest);
  if (handle.hostId !== HOST_ID)
    recordNegotiatedHostManifest(HOST_ID, manifest);
  handle.store.setState({ hostTransportStatus: "open" });
  const stream = new FakeStreamClient(true);
  recordStreamClientViewer(stream, VIEWER_ID);
  recordStream.client = stream;
  getOpenEpicRegistry().acquire(EPIC_ID, () => handle);
  handleHostIds.set(handle, handle.hostId);
  if (handle.hostId === HOST_ID) {
    render(createElement(ChatRecordsStreamMount), {
      wrapper: fixture.Wrapper,
    });
    noteRecordStream(HOST_ID, true, short);
  }
  beforeList?.();
  renderHook(useBothRecordSyncHooks, { wrapper: fixture.Wrapper });
  const computer = lookupComputer(VIEWER_ID);
  computer.answer = (ids) => model.readNames(ids);
  onTestFinished(
    attachChatLookupSender(handle, {
      client: computer.client,
      viewerUserId: VIEWER_ID,
    }),
  );

  await waitForRecordEvent(() =>
    expect(handle.store.getState().chatRecordListAuthoritative).toBe(true),
  );
  return computer;
}

async function modelByIdEviction(
  model: ModelRecordHost,
  startsEvicted: boolean,
): Promise<void> {
  const chatId = "by-id-eviction";
  const { handle } = fixture;
  const old = chatRow({ chatId, evicted: startsEvicted });
  model.holdById(old);
  onTestFinished(ensureChatsHeld(handle, [chatId], HOST_ID));
  await waitForRecordEvent(() => {
    const state = handle.store.getState();
    expect(state.chats.byId[chatId]).toBeDefined();
    expect(state.evictedChatIds.has(chatId)).toBe(startsEvicted);
  });

  model.listById(old);
  model.holdList = true;
  const beforeReply = model.replies.length;
  const answers = handle.store.getState().chatRecordListAnswerSequence;
  const beforeApply = answers.getState();
  repollChatRecords(fixture.queryClient);
  await waitForRecordEvent(() =>
    expect(model.replies.slice(beforeReply)).toEqual(["snapshot"]),
  );
  const current = { ...old, evicted: !startsEvicted };
  model.listById(current);
  noteRecordStream(HOST_ID, false, false);
  noteRecordStream(HOST_ID, true, false);
  await waitForRecordEvent(() =>
    expect(handle.store.getState().evictedChatIds.has(chatId)).toBe(
      current.evicted,
    ),
  );

  model.releaseList();
  await waitForRecordEvent(() =>
    expect(answers.getState()).toBeGreaterThan(beforeApply),
  );
  expect(handle.store.getState().evictedChatIds.has(chatId)).toBe(
    current.evicted,
  );
  await modelPoll();
  expect(chatCalls(fixture.messenger).at(-1)?.knownRevision).toBeNull();
}

it("preserves the stamp through 20 regular polls with contiguous frames", async () => {
  const model = new ModelRecordHost();
  await openModelHost(model, null, false);
  const initial = model.replies.length;
  for (let interval = 0; interval < 20; interval += 1) {
    // Twenty successive updates in a 20-second poll window.
    for (let second = 0; second < 20; second += 1) {
      frameOf(model, model.update(MODEL_ROW, `${interval}:${second}`));
    }
    await modelPoll();
  }
  const replies = model.replies.slice(initial);
  expect(replies).toHaveLength(20);
  expect(replies.filter((kind) => kind === "snapshot")).toHaveLength(0);
});

it("keeps quiet polls conditional across an unconfirmed parent and a shared ID", async () => {
  const model = new ModelRecordHost();
  model.prepareRefinements();
  await openModelHost(model, null, false);
  model.publishRefinements();
  const before = model.replies.length;
  await modelPoll();
  await modelPoll();
  await modelPoll();
  const { chats, chatRecordRefs } = fixture.handle.store.getState();
  expect(model.replies.slice(before)).toEqual([
    "snapshot",
    "unchanged",
    "unchanged",
  ]);
  expect(chats.byId["parent-refinement"]?.parentKind).toBe("artifact");
  expect(chats.byId["shared-id"]?.title).toBe("Personal chat");
  expect(
    chatRecordRefs.byKey[chatRecordKey("env_team", HOST_ID, "shared-id")],
  ).toBeDefined();
  expect(
    chatRecordRefs.byKey[chatRecordKey(VIEWER_ID, HOST_ID, "shared-id")],
  ).toBeDefined();
  model.setParentKind("deleted-artifact");
  await modelPoll();
  await modelPoll();
  expect(
    fixture.handle.store.getState().chats.byId["parent-refinement"]?.parentKind,
  ).toBe("deleted-artifact");
  expect(model.replies.slice(-2)).toEqual(["snapshot", "unchanged"]);
});

it("keeps the newer same-viewer frame when the first snapshot has an older row", async () => {
  const model = new ModelRecordHost();
  model.listed.set(
    MODEL_ROW,
    chatRow({ chatId: MODEL_ROW, revision: 6, title: "Old" }),
  );
  const { docResident: _home, ...record } = chatRow({
    chatId: MODEL_ROW,
    revision: 7,
    title: "New",
  });
  await openModelHost(
    model,
    () => frameOf(model, { kind: "upsert", epicId: EPIC_ID, record }),
    false,
  );
  expect(fixture.handle.store.getState().chats.byId[MODEL_ROW]?.title).toBe(
    "New",
  );
  await modelPoll();
  await modelPoll();
  expect(model.replies).toEqual(["snapshot", "unchanged", "unchanged"]);
  expect(fixture.handle.store.getState().chats.byId[MODEL_ROW]?.title).toBe(
    "New",
  );
});

it("lands a first short snapshot while a newer bot frame is already held", async () => {
  const model = new ModelRecordHost();
  const other = "other-bot-on-the-list";
  model.listed.set(other, chatRow({ chatId: other, chatKind: "bot" }));
  model.holdList = true;
  const opening = openModelHost(model, null, true);
  await waitForRecordEvent(() => expect(model.replies).toEqual(["snapshot"]));
  frameOf(model, model.update(MODEL_ROW, "Newer frame"));
  model.releaseList();
  await opening;
  const state = fixture.handle.store.getState();
  expect(state.chats.byId[MODEL_ROW]?.title).toBe("Newer frame");
  expect(state.chats.byId[other]).toBeDefined();
  expect(model.replies).toEqual(["snapshot"]);
  await modelPoll();
  expect(chatCalls(fixture.messenger).at(-1)?.knownRevision).toBeNull();
  await modelPoll();
  expect(model.replies.at(-1)).toBe("unchanged");
});

it("applies an exact worker frame between two holds while the list stays short", async () => {
  const model = new ModelRecordHost();
  const chatId = "temporarily-unheld-worker";
  model.listed.set(chatId, chatRow({ chatId, chatKind: "agent" }));
  const computer = await openModelHost(model, null, true);
  const { handle } = fixture;
  const release = ensureChatsHeld(handle, [chatId], HOST_ID);
  await waitForRecordEvent(() =>
    expect(handle.store.getState().chats.byId[chatId]).toBeDefined(),
  );
  expect(computer.requests).toHaveLength(1);
  release();
  frameOf(model, model.update(chatId, "Renamed during the gap"));
  const stop = ensureChatsHeld(handle, [chatId], HOST_ID);
  onTestFinished(stop);
  await waitForRecordEvent(() => {
    expect(handle.store.getState().chats.byId[chatId]?.title).toBe(
      "Renamed during the gap",
    );
  });
  await modelPoll();
  expect(model.replies.at(-1)).toBe("unchanged");
  expect(computer.requests).toHaveLength(1);
});

type CoverageGap = "delivered" | "reconnect" | "decode-loss";

async function reacquireWorkerAfterAbsent(
  model: ModelRecordHost,
  short: boolean,
  title: string,
  gap: CoverageGap,
): Promise<string> {
  const chatId = "worker-visible-again";
  const { handle } = fixture;
  if (short) {
    const release = ensureChatsHeld(handle, [chatId], HOST_ID);
    await waitForRecordEvent(() =>
      expect(chatLookupVerdict(handle, chatId, HOST_ID)).toBe("absent"),
    );
    release();
  }
  if (gap === "reconnect") noteRecordStream(HOST_ID, false, short);
  model.listed.set(chatId, chatRow({ chatId, chatKind: "agent" }));
  const upsert = model.update(chatId, title);
  if (gap === "delivered") {
    frameOf(model, upsert);
  } else {
    if (gap === "reconnect") noteRecordStream(HOST_ID, true, short);
    else act(() => recordStream.decodeLoss?.());
    await modelPoll();
    await modelPoll();
    expect(model.replies.at(-1)).toBe("unchanged");
    if (short) {
      expect(handle.store.getState().chats.byId[chatId]).toBeUndefined();
      expect(chatLookupVerdict(handle, chatId, HOST_ID)).toBe("unknown");
    }
  }
  const publish =
    short && gap !== "delivered"
      ? handle.holdMainFramesFrom((frame) =>
          JSON.stringify(frame).includes("apply-unlisted-chat-rows"),
        )
      : null;
  const stop = ensureChatsHeld(handle, [chatId], HOST_ID);
  try {
    if (publish !== null) {
      try {
        await waitForRecordEvent(() =>
          expect(chatLookupVerdict(handle, chatId, HOST_ID)).toBe("held"),
        );
        expect(chatRecordReadState(handle, chatId)).toBe("arriving");
      } finally {
        await act(async () => {
          publish();
          await handle.flush();
        });
      }
    }
    await waitForRecordEvent(() =>
      expect(handle.store.getState().chats.byId[chatId]?.title).toBe(title),
    );
    expect(chatRecordReadState(handle, chatId)).toBe("present");
    await modelPoll();
    if (short) expect(model.replies.at(-1)).toBe("unchanged");
    return handle.store.getState().chats.byId[chatId].title;
  } finally {
    stop();
  }
}

it("reads a previously absent worker again on reacquiring it under a quiet short stamp", async () => {
  const model = new ModelRecordHost();
  await openModelHost(model, null, true);
  await reacquireWorkerAfterAbsent(
    model,
    true,
    "Visible during the gap",
    "delivered",
  );
});

it.each(["reconnect", "decode-loss"] as const)(
  "forgets a released absence after %s while the short revision stays quiet",
  async (gap) => {
    const model = new ModelRecordHost();
    const computer = await openModelHost(model, null, true);
    await reacquireWorkerAfterAbsent(model, true, "Visible after a gap", gap);
    expect(computer.asked()).toEqual([
      ["worker-visible-again"],
      ["worker-visible-again"],
    ]);
  },
);

it("uses the publisher's last write for an unlisted backup worker", async () => {
  const model = new ModelRecordHost();
  const computer = await openModelHost(model, null, true);
  recordNegotiatedHostManifest(HOST_ID, {
    "epic.listChatRecords": { major: 1, minor: 18 },
    "epic.chatBackupStatus": { major: 1, minor: 1 },
  });
  const status = renderHook(() => useEpicChatBackupStatus(EPIC_ID), {
    wrapper: fixture.Wrapper,
  });
  await waitFor(() =>
    expect(status.result.current).toMatchObject({ severity: "activity" }),
  );
  expect(computer.asked()).toEqual([]);
});

it.each([false, true])(
  "keeps a send card's tied prefix unlinked (short=%s)",
  async (short) => {
    const model = new ModelRecordHost();
    const bot = "abcd-bot";
    model.listed.set(bot, chatRow({ chatId: bot, chatKind: "bot" }));
    model.listed.set(
      "abcd-worker",
      chatRow({ chatId: "abcd-worker", chatKind: "agent" }),
    );
    await openModelHost(model, null, short);
    const { Wrapper } = fixture;
    function OlderTab({ children }: { readonly children: ReactNode }) {
      return createElement(
        Wrapper,
        null,
        createElement(TabHostContext.Provider, {
          value: MODEL_OTHER_HOST,
          children,
        }),
      );
    }
    const peer = renderHook(({ target }) => useA2AMessagePeer(target, null), {
      initialProps: { target: "abcd" },
      wrapper: OlderTab,
    });
    expect(peer.result.current).toBeNull();
    peer.rerender({ target: bot });
    expect(peer.result.current?.agentId).toBe(bot);
  },
);

it("holds the idle worker named in a Courier preview", async () => {
  const model = new ModelRecordHost();
  const chatId = "preview-worker";
  model.listed.set(
    chatId,
    chatRow({ chatId, chatKind: "agent", title: "Release Helper" }),
  );
  const computer = await openModelHost(model, null, true);
  const text = `Ask @chat:${EPIC_ID}/${chatId} next.`;
  const preview = renderHook(() => useMentionNamesInText(text, "kept"), {
    wrapper: fixture.Wrapper,
  });
  await waitForRecordEvent(() => {
    expect(preview.result.current).toBe("Ask @Release Helper next.");
  });
  expect(computer.requests).toHaveLength(1);
  expect(
    chatCalls(fixture.messenger).map(({ select }) => select?.kind),
  ).toEqual(["without-agents"]);
});

async function restoreHeldWorker(
  model: ModelRecordHost,
  workerId: string,
): Promise<void> {
  const { handle } = fixture;
  const original = model.listed.get(workerId);
  if (original === undefined)
    throw new Error("Expected a worker before revocation.");
  frameOf(model, model.retract(workerId, original.originHostId, "revoked"));
  await waitForRecordEvent(() =>
    expect(handle.store.getState().chats.byId[workerId]).toBeUndefined(),
  );

  model.listed.set(workerId, original);
  // A fresh answer, not this frame, may restore a copy after revocation.
  frameOf(model, model.update(workerId, "Shared again"));
  await modelPoll();
  await waitForRecordEvent(() =>
    expect(handle.store.getState().chats.byId[workerId]?.title).toBe(
      "Shared again",
    ),
  );
}

it("restores a held worker by an authoritative read after a same-epoch revocation", async () => {
  const chatId = "shared-worker";
  const model = new ModelRecordHost();
  model.listed.set(
    chatId,
    chatRow({ chatId, chatKind: "agent", visibility: "task" }),
  );
  const computer = await openModelHost(model, null, true);
  const stop = ensureChatsHeld(fixture.handle, [chatId], HOST_ID);
  onTestFinished(stop);
  await waitForRecordEvent(() =>
    expect(fixture.handle.store.getState().chats.byId[chatId]).toBeDefined(),
  );
  const before = computer.requests.length;
  await restoreHeldWorker(model, chatId);
  expect(computer.requests.length).toBeGreaterThan(before);
  expect(model.replies.at(-1)).toBe("unchanged");
});

it.each(["hold", "click", "host-mark"] as const)(
  "re-establishes a released worker's authority when a %s returns",
  async (surface) => {
    const chatId = "shared-while-unheld";
    const model = new ModelRecordHost();
    const row = chatRow({ chatId, chatKind: "agent", visibility: "task" });
    model.listed.set(chatId, row);
    const computer = await openModelHost(model, null, true);
    const { handle } = fixture;
    const release = ensureChatsHeld(handle, [chatId], HOST_ID);
    await waitForRecordEvent(() =>
      expect(handle.store.getState().chats.byId[chatId]).toBeDefined(),
    );
    release();
    frameOf(model, model.retract(chatId, HOST_ID, "revoked"));
    await waitForRecordEvent(() =>
      expect(handle.store.getState().chats.byId[chatId]).toBeUndefined(),
    );
    model.listed.set(chatId, row);
    frameOf(model, model.update(chatId, "Shared while closed"));
    await act(() => handle.flush());
    expect(computer.asked()).toEqual([[chatId]]);
    expect(handle.store.getState().chats.byId[chatId]).toBeUndefined();
    const stop =
      surface === "click"
        ? holdChatForOpen(handle, chatId, HOST_ID)
        : ensureChatsHeld(
            handle,
            [chatId],
            surface === "host-mark" ? row.originHostId : handle.hostId,
          );
    try {
      await waitForRecordEvent(() =>
        expect(handle.store.getState().chats.byId[chatId]?.title).toBe(
          "Shared while closed",
        ),
      );
      expect(computer.asked()).toEqual([[chatId], [chatId]]);
      await modelPoll();
      expect(model.replies.at(-1)).toBe("unchanged");
    } finally {
      stop();
    }
  },
);

async function moveHeldWorker(
  model: ModelRecordHost,
  workerId: string,
  short: boolean,
): Promise<void> {
  const { handle } = fixture;
  const original = model.listed.get(workerId);
  if (original === undefined)
    throw new Error("Expected a worker before the move.");
  frameOf(model, model.retract(workerId, original.originHostId, "deleted"));
  await waitForRecordEvent(() =>
    expect(handle.store.getState().chats.byId[workerId]).toBeUndefined(),
  );
  model.listed.set(workerId, {
    ...original,
    originHostId: MODEL_NEXT_HOST,
    ownerEpoch: 4,
  });
  frameOf(model, model.update(workerId, "Moved worker"));
  await waitForRecordEvent(() => {
    expect(handle.store.getState().chats.byId[workerId]?.hostId).toBe(
      MODEL_NEXT_HOST,
    );
  });
  await modelPoll();
  if (short) expect(model.replies.at(-1)).toBe("unchanged");
}

it("checks the new computer of a moved worker without another click", async () => {
  const chatId = "moving-worker";
  const model = new ModelRecordHost();
  model.listed.set(chatId, chatRow({ chatId, chatKind: "agent" }));
  const computer = await openModelHost(model, null, true);
  const stop = ensureChatsHeld(fixture.handle, [chatId], HOST_ID);
  onTestFinished(stop);
  await waitForRecordEvent(() =>
    expect(fixture.handle.store.getState().chats.byId[chatId]).toBeDefined(),
  );
  await moveHeldWorker(model, chatId, true);
  const reads = computer.asked().length;
  frameOf(model, model.update(chatId, "Working on the new computer"));
  await modelPoll();
  expect(fixture.handle.store.getState().chats.byId[chatId]?.title).toBe(
    "Working on the new computer",
  );
  expect(computer.asked()).toHaveLength(reads);
});

it("verifies a retained teammate on the pool after changing from whole to short", async () => {
  const pool = poolHostDirectoryEntry("wss://pool.example.test");
  if (pool === null) throw new Error("Expected the pool requester.");
  fixture.handle.dispose();
  fixture = createFixture(false, pool);
  const { handle } = fixture;
  handleHostIds.set(handle, pool.hostId);
  handle.store.setState({ hostTransportStatus: "open" });
  const manifest = { "epic.listChatRecords": { major: 1, minor: 18 } };
  recordNegotiatedHostManifest(pool.hostId, manifest);
  recordNegotiatedHostManifest(HOST_ID, manifest);

  const model = new ModelRecordHost();
  const chatId = "held-pool-teammate";
  const row = chatRow({
    chatId,
    chatKind: "agent",
    ownerUserId: "teammate",
    originHostId: MODEL_OTHER_HOST,
    origin: "foreign",
    visibility: "task",
    evicted: true,
  });
  model.listed.set(chatId, row);
  fixture.chatHandler.impl = (params) => model.respond(params);
  const key = chatRecordKey(row.ownerUserId, row.originHostId, chatId);
  const held = Promise.withResolvers<LookupReply>();
  const computer = lookupComputer(VIEWER_ID);
  computer.answer = () => held.promise;
  const releaseWhole = wholeChatListDemand(handle.store).acquire();
  onTestFinished(
    attachChatLookupSender(handle, {
      client: computer.client,
      viewerUserId: VIEWER_ID,
    }),
  );
  renderHook(useBothRecordSyncHooks, { wrapper: fixture.Wrapper });
  await waitForRecordEvent(() =>
    expect(
      handle.store
        .getState()
        .poolChatList?.chats.map(({ identity }) => identity.chatId),
    ).toContain(chatId),
  );
  const graph = ensureChatsHeld(handle, [chatId], pool.hostId);
  onTestFinished(graph);
  act(releaseWhole);
  await waitForRecordEvent(() => {
    const state = handle.store.getState();
    expect(state.chatRecordListWithoutAgents).toBe(true);
    expect(
      state.poolChatList?.chats.map(({ identity }) => identity.chatId),
    ).not.toContain(chatId);
    expect(state.chatRecordRefs.byKey[key]?.poolRow).toBeUndefined();
  });

  const stop = holdChatForOpen(handle, chatId, pool.hostId);
  onTestFinished(stop);
  try {
    await waitForRecordEvent(() =>
      expect(computer.asked()).toContainEqual([chatId]),
    );
  } finally {
    held.resolve(model.readNames([chatId]));
  }
  await waitForRecordEvent(() => {
    const state = handle.store.getState();
    expect(state.chatRecordRefs.byKey[key]?.poolRow).toMatchObject({
      identity: { chatId, ownerUserId: row.ownerUserId },
      ownerHostId: row.originHostId,
    });
    expect(state.evictedChatIds.has(chatId)).toBe(true);
  });
});

it("asks for a whole list once for a missing saved chat across polls and reconnect", async () => {
  const model = new ModelRecordHost();
  await openModelHost(model, null, true);
  const missing = renderHook(
    () =>
      useExplicitContinuedChat(
        fixture.handle,
        "missing-saved-chat",
        "missing-saved-chat",
      ),
    { wrapper: fixture.Wrapper },
  );
  const wholeRequests = () =>
    chatCalls(fixture.messenger).filter(({ select }) => select === undefined)
      .length;
  await waitForRecordEvent(() => {
    expect(wholeRequests()).toBe(1);
    expect(missing.result.current).toMatchObject({
      firstId: null,
      waiting: false,
    });
    expect(fixture.handle.store.getState().chatRecordListWithoutAgents).toBe(
      true,
    );
  });
  await modelPoll();
  noteRecordStream(HOST_ID, false, false);
  noteRecordStream(HOST_ID, true, true);
  await modelPoll();
  await modelPoll();
  expect(wholeRequests()).toBe(1);
  expect(missing.result.current).toMatchObject({
    firstId: null,
    waiting: false,
  });
});

it.each([
  { archived: false, onPool: false },
  { archived: true, onPool: false },
  { archived: false, onPool: true },
  { archived: true, onPool: true },
])(
  "reopens an omitted worker's tab and link with one whole read (archived=$archived, pool=$onPool)",
  async ({ archived, onPool }) => {
    if (onPool) {
      const pool = poolHostDirectoryEntry("wss://pool.example.test");
      if (pool === null) throw new Error("Expected the pool requester.");
      fixture.handle.dispose();
      fixture = createFixture(false, pool);
    }
    const model = new ModelRecordHost();
    const chatId = "continued-first";
    const secondId = "continued-second";
    model.listed.set(chatId, chatRow({ chatId, chatKind: "agent", archived }));
    await openModelHost(model, null, true);
    const { handle } = fixture;
    expect(handle.store.getState().chats.byId[chatId]).toBeUndefined();
    onTestFinished(() => {
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    });

    const canvas = useEpicCanvasStore.getState();
    const viewTabId = canvas.openEpicTab(EPIC_ID, "Record model");
    const copy = makePublishedChatTileRef({
      taskId: EPIC_ID,
      chatId: secondId,
      ownerHostId: HOST_ID,
      hostId: HOST_ID,
      ownerUserId: VIEWER_ID,
      name: "Saved continuation",
    });
    canvas.openTileInTab(viewTabId, copy);
    const readCanvas = () => {
      const current = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
      if (current === undefined)
        throw new Error("Expected the saved task's canvas.");
      return current;
    };
    const paneId = readCanvas().activePaneId;
    if (paneId === null) throw new Error("Expected the saved chat's pane.");
    fixture.targetBeforeReply.run = () => {
      fixture.targetRedirects.value = fixture.targetRequests
        .at(-1)
        ?.includes(chatId)
        ? [{ chatId, publicationChatId: secondId }]
        : [];
      return Promise.resolve();
    };

    const wholeRequests = () =>
      chatCalls(fixture.messenger).filter(({ select }) => select === undefined)
        .length;
    model.holdList = true;
    const saved = renderHook(
      () =>
        useReopenContinuedChatTab({
          chatId: secondId,
          viewTabId,
          paneId,
          instanceId: copy.instanceId,
        }),
      { wrapper: fixture.Wrapper },
    );
    const link = renderHook(
      () => useExplicitContinuedChat(handle, secondId, secondId),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() => {
      expect(wholeRequests()).toBe(1);
      expect(saved.result.current).toBe(true);
      expect(link.result.current).toMatchObject({
        firstId: null,
        waiting: true,
      });
      expect(readCanvas().tilesByInstanceId[copy.instanceId]).toBeDefined();
    });
    model.releaseList();
    await waitFor(() => {
      expect(Object.values(readCanvas().tilesByInstanceId)).toMatchObject([
        { type: "chat", id: chatId },
      ]);
      expect(readCanvas().tilesByInstanceId[copy.instanceId]).toBeUndefined();
      expect(link.result.current).toMatchObject({
        firstId: chatId,
        waiting: false,
      });
      expect(handle.store.getState().chatRecordListWithoutAgents).toBe(true);
    });
    await modelPoll();
    expect(wholeRequests()).toBe(1);
    expect(link.result.current.firstId).toBe(chatId);
  },
);

async function checkStaggeredAliases(
  model: ModelRecordHost,
  computer: LookupComputer,
): Promise<void> {
  const first = chatRow({ chatId: "original-a", chatKind: "agent" });
  const second = chatRow({
    chatId: "original-b",
    chatKind: "agent",
    archived: true,
  });
  model.listed.set(first.chatId, first);
  model.listed.set(second.chatId, second);
  const { handle, targetRequests, targetBeforeReply } = fixture;
  targetBeforeReply.run = () => {
    const ids = targetRequests.at(-1) ?? [];
    fixture.targetRedirects.value = [
      ...(ids.includes(first.chatId)
        ? [{ chatId: first.chatId, publicationChatId: "alias-a" }]
        : []),
      ...(ids.includes(second.chatId)
        ? [{ chatId: second.chatId, publicationChatId: "alias-b" }]
        : []),
    ];
    return Promise.resolve();
  };
  const openAlias = (id: string) =>
    renderHook(() => useExplicitContinuedChat(handle, id, id), {
      wrapper: fixture.Wrapper,
    });
  const wholeRequests = () =>
    chatCalls(fixture.messenger).filter(({ select }) => select === undefined);
  const before = wholeRequests().length;
  model.holdList = true;
  const earlier = openAlias("alias-a");
  await waitForRecordEvent(() =>
    expect(wholeRequests()).toHaveLength(before + 1),
  );
  const later = openAlias("alias-b");
  await waitFor(() => {
    expect(computer.asked().flat()).toContain("alias-b");
    expect(later.result.current.recovering).toBe(true);
  });
  await act(() => handle.flush());
  model.releaseList();
  await waitFor(() =>
    expect(earlier.result.current.firstId).toBe(first.chatId),
  );
  expect(later.result.current.firstId).toBeNull();
  await modelPoll();
  await waitFor(() => expect(later.result.current.firstId).toBe(second.chatId));
  expect(wholeRequests()).toHaveLength(before + 2);
  expect(wholeRequests().at(-1)?.knownRevision ?? null).toBeNull();
  await modelPoll();
  await modelPoll();
  expect(wholeRequests()).toHaveLength(before + 2);
  expect(model.replies.at(-1)).toBe("unchanged");
  earlier.unmount();
  later.unmount();
}

it("takes a second whole snapshot for two aliases that arrive on opposite sides of dispatch", async () => {
  const model = new ModelRecordHost();
  const computer = await openModelHost(model, null, true);
  await checkStaggeredAliases(model, computer);
});

it("requires the complete answer opened for a new view to reach the projection", () => {
  const demand = wholeChatListDemand(fixture.handle.store);
  demand.finishSnapshot(8, 40, () => []);
  expect(demand.answeredAfter(9, 40)).toBe(false);
  demand.finishSnapshot(10, 41, () => []);
  expect(demand.answeredAfter(9, 40)).toBe(false);
  expect(demand.answeredAfter(9, 41)).toBe(true);
});

it("answers Show workers with a newer whole snapshot, then resumes conditional polls", async () => {
  const model = new ModelRecordHost();
  await openModelHost(model, null, true);
  const { handle } = fixture;
  const demand = wholeChatListDemand(handle.store);
  const wholeRequests = () =>
    chatCalls(fixture.messenger).filter(({ select }) => select === undefined);
  model.holdList = true;
  const release = demand.acquire();
  onTestFinished(release);
  await waitForRecordEvent(() => expect(wholeRequests()).toHaveLength(1));
  renderHook(() => useRequireWholeChatList(true), { wrapper: fixture.Wrapper });
  model.releaseList();
  await waitForRecordEvent(() =>
    expect(handle.store.getState().chatRecordListWithoutAgents).toBe(false),
  );
  release();
  await modelPoll();
  await modelPoll();
  await modelPoll();
  expect(
    wholeRequests().map(
      ({ knownRevision }) => (knownRevision ?? null) !== null,
    ),
  ).toEqual([false, false, true, true]);
});

it("opens the original chat for a delayed second link through the real route", async () => {
  const model = new ModelRecordHost();
  const chatId = "link-original";
  const alias = "link-published";
  model.listed.set(
    chatId,
    chatRow({ chatId, chatKind: "agent", archived: true }),
  );
  await openModelHost(model, null, true);
  const { targetRequests, targetBeforeReply } = fixture;
  const delayed = Promise.withResolvers<void>();
  targetBeforeReply.run = async () => {
    if (targetRequests.at(-1)?.includes(chatId)) await delayed.promise;
    publicationAnswerFor(chatId, alias);
  };
  const viewTabId = useEpicCanvasStore
    .getState()
    .openEpicTab(EPIC_ID, "Linked task");
  onTestFinished(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });
  const focusedAt = Date.now();
  markChatLinkRequest({ epicId: EPIC_ID, chatId: alias, focusedAt });
  function LinkedTask() {
    useEpicRouteSynchronization({
      epicId: EPIC_ID,
      tabId: viewTabId,
      focusedAt,
      focusArtifactId: alias,
      focusAgentPublicId: undefined,
      focusThreadId: undefined,
      focusPaneId: undefined,
      focusTileInstanceId: undefined,
    });
    return null;
  }
  const tree = createRootRoute({ component: LinkedTask });
  const router = createRouter({
    routeTree: tree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const tiles = () =>
    Object.values(
      useEpicCanvasStore.getState().canvasByTabId[viewTabId]
        ?.tilesByInstanceId ?? {},
    );
  render(createElement(RouterProvider, { router }), {
    wrapper: fixture.Wrapper,
  });
  try {
    await waitFor(() =>
      expect(targetRequests.some((ids) => ids.includes(chatId))).toBe(true),
    );
    expect(
      tiles().some((tile) => tile?.id === chatId || tile?.id === alias),
    ).toBe(false);
  } finally {
    delayed.resolve();
  }
  await waitFor(() =>
    expect(tiles()).toContainEqual(
      expect.objectContaining({ id: chatId, type: "chat", hostId: HOST_ID }),
    ),
  );
});

function publicationAnswerFor(workerId: string, secondId: string): void {
  fixture.targetRedirects.value = fixture.targetRequests
    .at(-1)
    ?.includes(workerId)
    ? [{ chatId: workerId, publicationChatId: secondId }]
    : [];
}

it("returns to the short list while a captured continuation lookup is still out", async () => {
  const workerId = "slow-continuation-worker";
  const secondId = "slow-continuation-publication";
  const model = new ModelRecordHost();
  model.listed.set(workerId, chatRow({ chatId: workerId, chatKind: "agent" }));
  await openModelHost(model, null, true);
  const { handle, targetRequests, targetBeforeReply } = fixture;
  const slow = Promise.withResolvers<void>();
  targetBeforeReply.run = async () => {
    if (targetRequests.at(-1)?.includes(workerId)) await slow.promise;
    publicationAnswerFor(workerId, secondId);
  };
  const alias = renderHook(
    () => useExplicitContinuedChat(handle, secondId, "saved-tile"),
    { wrapper: fixture.Wrapper },
  );
  try {
    await waitForRecordEvent(() => {
      expect(targetRequests.some((ids) => ids.includes(workerId))).toBe(true);
      expect(handle.store.getState().chatRecordListWithoutAgents).toBe(true);
      expect(alias.result.current.recovering).toBe(true);
    });

    const captured = targetRequests.filter((ids) =>
      ids.includes(workerId),
    ).length;
    for (const chatId of ["new-worker-one", "new-worker-two"]) {
      model.listed.set(chatId, chatRow({ chatId, chatKind: "agent" }));
      frameOf(model, model.update(chatId, "New worker"));
      // Only the list request finishes here. The reverse query remains out.
      const sent = chatCalls(fixture.messenger).length;
      repollChatRecords(fixture.queryClient);
      await waitForRecordEvent(() =>
        expect(chatCalls(fixture.messenger).length).toBeGreaterThan(sent),
      );
      expect(chatCalls(fixture.messenger).at(-1)?.select?.kind).toBe(
        "without-agents",
      );
    }
    expect(targetRequests.filter((ids) => ids.includes(workerId))).toHaveLength(
      captured,
    );
  } finally {
    slow.resolve();
  }
  await waitFor(() => {
    expect(alias.result.current.row?.id).toBe(workerId);
    expect(alias.result.current.waiting).toBe(false);
  });
});

it("retries a failed reverse read on remount and reads a remembered first row again", async () => {
  const workerId = "retry-continuation-worker";
  const secondId = "retry-continuation-publication";
  const model = new ModelRecordHost();
  model.listed.set(
    workerId,
    chatRow({ chatId: workerId, chatKind: "agent", archived: true }),
  );
  const computer = await openModelHost(model, null, true);
  const { handle, targetRequests, targetBeforeReply } = fixture;
  const queryAlias = (occasion: string) =>
    renderHook(() => useExplicitContinuedChat(handle, secondId, occasion), {
      wrapper: fixture.Wrapper,
    });
  targetBeforeReply.run = () => {
    if (targetRequests.at(-1)?.includes(workerId))
      return Promise.reject(new Error("Temporary publication-target failure"));
    return Promise.resolve();
  };
  const first = queryAlias("saved-copy");
  await waitFor(() => {
    expect(targetRequests.some((ids) => ids.includes(workerId))).toBe(true);
    expect(first.result.current).toMatchObject({
      firstId: null,
      recovering: true,
    });
    expect(fixture.queryClient.isFetching()).toBe(0);
  });
  first.unmount();
  targetBeforeReply.run = () => {
    publicationAnswerFor(workerId, secondId);
    return Promise.resolve();
  };

  const retried = queryAlias("retried-copy");
  await waitFor(() => expect(retried.result.current.row?.id).toBe(workerId));
  retried.unmount();
  model.changeWithoutFrame();
  await modelPoll();
  expect(handle.store.getState().chats.byId[workerId]).toBeUndefined();

  const held = Promise.withResolvers<void>();
  computer.answer = async (ids) => {
    if (ids.includes(workerId)) await held.promise;
    return model.readNames(ids);
  };
  const reopened = queryAlias("new-saved-copy");
  try {
    await waitForRecordEvent(() => {
      expect(computer.asked().at(-1)).toEqual([workerId]);
      expect(reopened.result.current).toMatchObject({
        firstId: workerId,
        waiting: true,
        row: null,
      });
    });
  } finally {
    held.resolve();
  }
  await waitFor(() => {
    expect(reopened.result.current.row?.id).toBe(workerId);
    expect(reopened.result.current.waiting).toBe(false);
  });
  expect(
    chatCalls(fixture.messenger).filter(({ select }) => select === undefined),
  ).toHaveLength(1);
});

const differentialSeedCount = 8;
const firstDifferentialSeed = 1;

async function mixHeldWorkerEvents(input: {
  readonly model: ModelRecordHost;
  readonly next: () => number;
  readonly short: boolean;
  readonly workerId: string;
  readonly teammateId: string;
  readonly setActivity: (working: readonly string[]) => void;
}): Promise<readonly SavedModelFrame[]> {
  const { model, next, short, workerId, teammateId, setActivity } = input;
  const { handle } = fixture;
  let release = ensureChatsHeld(handle, [teammateId], HOST_ID);
  let covering = true;
  const late: SavedModelFrame[] = [];
  for (let step = 0; step < 9; step += 1) {
    const id = next() % 2 === 0 ? workerId : teammateId;
    const kind = next() % 9;
    if (kind === 0) {
      setActivity([]);
      release();
    } else if (kind === 1) {
      setActivity([workerId]);
      release();
      release = ensureChatsHeld(handle, [teammateId], HOST_ID);
    } else if (kind === 2) {
      covering = !covering;
      noteRecordStream(HOST_ID, covering, short);
    } else if (kind === 3) {
      const last = late.shift();
      if (last !== undefined && covering)
        deliverModelFrame(last.delta, last.position, last.shortPosition);
    } else if (kind === 4) {
      if (model.holdList) {
        model.releaseList();
        await waitForRecordEvent(() =>
          expect(fixture.queryClient.isFetching()).toBe(0),
        );
      } else await modelPoll();
    } else if (kind === 7 && !model.holdList) {
      model.holdList = true;
      repollChatRecords(fixture.queryClient);
    } else {
      if (kind === 8) model.evict(step % 2 === 0, workerId);
      const delta = model.update(id, `Worker title ${step}`);
      if (kind === 5 && covering) {
        frameOf(model, delta);
      } else {
        late.push({
          delta,
          position: model.position(),
          shortPosition: model.shortPosition(),
        });
        model.changeWithoutFrame();
      }
    }
  }
  release();
  return late;
}

async function quietWorkerAccess(
  model: ModelRecordHost,
  short: boolean,
  seed: number,
): Promise<readonly string[]> {
  const title = await reacquireWorkerAfterAbsent(
    model,
    short,
    `Visible again: ${seed}`,
    (["delivered", "reconnect", "decode-loss"] as const)[seed % 3],
  );
  const workerId = "worker-visible-again";
  let stop = ensureChatsHeld(fixture.handle, [workerId], HOST_ID);
  try {
    if (seed % 2 === 0) {
      stop();
      const original = model.listed.get(workerId);
      if (original === undefined) throw new Error("The worker must exist.");
      frameOf(model, model.retract(workerId, original.originHostId, "revoked"));
      await waitForRecordEvent(() =>
        expect(
          fixture.handle.store.getState().chats.byId[workerId],
        ).toBeUndefined(),
      );
      model.listed.set(workerId, original);
      frameOf(model, model.update(workerId, "Shared again"));
      stop = ensureChatsHeld(fixture.handle, [workerId], HOST_ID);
      await modelPoll();
      await waitForRecordEvent(() =>
        expect(
          fixture.handle.store.getState().chats.byId[workerId]?.title,
        ).toBe("Shared again"),
      );
    } else {
      await restoreHeldWorker(model, workerId);
    }
    const afterSharing =
      fixture.handle.store.getState().chats.byId[workerId].title;
    await moveHeldWorker(model, workerId, short);
    const row = fixture.handle.store.getState().chats.byId[workerId];
    return [title, afterSharing, row.title, row.hostId ?? ""];
  } finally {
    stop();
  }
}

async function settleModelContinuation(
  model: ModelRecordHost,
  input: {
    readonly seed: number;
    readonly workerId: string;
    readonly secondId: string;
    readonly short: boolean;
  },
): Promise<string | null> {
  const { seed, workerId, secondId, short } = input;
  const { handle, targetRequests, targetBeforeReply } = fixture;
  if (short) {
    model.changeWithoutFrame();
    await modelPoll();
    expect(handle.store.getState().chats.byId[workerId]).toBeUndefined();
  }
  const answer = Promise.withResolvers<void>();
  let willFail = seed % 3 === 0;
  targetBeforeReply.run = async () => {
    if (!targetRequests.at(-1)?.includes(workerId)) {
      fixture.targetRedirects.value = [];
      return;
    }
    if (willFail) {
      willFail = false;
      throw new Error("The first reverse lookup did not answer");
    }
    await answer.promise;
    fixture.targetRedirects.value = [
      { chatId: workerId, publicationChatId: secondId },
    ];
  };
  function mountAlias(occasion: string) {
    return renderHook(
      () => useExplicitContinuedChat(handle, secondId, occasion),
      {
        wrapper: fixture.Wrapper,
      },
    );
  }
  let alias = mountAlias(secondId);
  try {
    await waitForRecordEvent(() => {
      expect(targetRequests.some((ids) => ids.includes(workerId))).toBe(true);
      if (short)
        expect(handle.store.getState().chatRecordListWithoutAgents).toBe(true);
    });
    if (seed % 3 === 0) {
      alias.unmount();
      alias = mountAlias("return-to-continuation");
    }
    if (seed % 3 === 1) {
      const chatId = "new-worker-during-continuation";
      model.listed.set(chatId, chatRow({ chatId, chatKind: "agent" }));
      frameOf(model, model.update(chatId, "New worker"));
    }
  } finally {
    answer.resolve();
  }
  await waitFor(() => {
    expect(alias.result.current.row?.id).toBe(workerId);
    expect(alias.result.current.waiting).toBe(false);
  });
  if (short) {
    alias.unmount();
    model.changeWithoutFrame();
    await modelPoll();
    expect(handle.store.getState().chats.byId[workerId]).toBeUndefined();
    alias = mountAlias("cached-continuation");
    await waitFor(() => expect(alias.result.current.row?.id).toBe(workerId));
    const whole = chatCalls(fixture.messenger).filter(
      ({ select }) => select === undefined,
    );
    expect(whole).toHaveLength(1);
  }
  return alias.result.current.firstId;
}

async function sampleHeldWorkerModel(seed: number, short: boolean) {
  const workerId = "random-worker";
  const teammateId = "random-teammate";
  const secondId = "random-published-id";
  const model = new ModelRecordHost();
  const workerRow = chatRow({
    chatId: workerId,
    chatKind: "agent",
    parentChatId: MODEL_ROW,
    parentKind: "chat",
    archived: seed % 2 === 0,
  });
  model.listed.set(workerId, workerRow);
  model.listed.set(
    teammateId,
    chatRow({
      chatId: teammateId,
      chatKind: "agent",
      ownerUserId: "another-viewer",
      originHostId: MODEL_OTHER_HOST,
      origin: "foreign",
      visibility: "task",
      evicted: seed % 2 === 0,
    }),
  );
  const computer = await openModelHost(model, null, short);
  const { handle } = fixture;
  const next = seedRecordEvents(seed);
  const quiet = await quietWorkerAccess(model, short, seed);
  const setActivity = (working: readonly string[]) => {
    act(() =>
      __setAgentActivityStateForTests(
        {
          [EPIC_ID]: { working: [...working], turn: [...working] },
        },
        "cloud",
        "connected",
      ),
    );
  };
  const activity = renderHook(
    () => {
      const ids = useTaskFeedChatIds(EPIC_ID);
      const named = useMemo(() => new Set(ids), [ids]);
      useHoldChatsWithAncestors(named, true);
      return ids;
    },
    { wrapper: fixture.Wrapper },
  );
  setActivity([workerId]);
  const late = await mixHeldWorkerEvents({
    model,
    next,
    short,
    workerId,
    teammateId,
    setActivity,
  });
  model.releaseList();
  await waitForRecordEvent(() =>
    expect(fixture.queryClient.isFetching()).toBe(0),
  );
  setActivity([workerId]);
  expect(activity.result.current).toContain(workerId);
  const persistent = ensureChatsHeld(handle, [teammateId], HOST_ID);
  async function expectNamedEvidence() {
    await waitForRecordEvent(() => {
      const state = handle.store.getState();
      const worker = model.listed.get(workerId);
      const teammate = model.listed.get(teammateId);
      expect(state.chats.byId[workerId]).toMatchObject({
        title: worker?.title,
        userId: worker?.ownerUserId,
        hostId: worker?.originHostId,
      });
      expect(
        state.chatRecordRefs.byKey[
          chatRecordKey("another-viewer", MODEL_OTHER_HOST, teammateId)
        ],
      ).toMatchObject({
        title: teammate?.title,
        ownerUserId: teammate?.ownerUserId,
        hostId: teammate?.originHostId,
      });
      expect(state.evictedChatIds.has(workerId)).toBe(worker?.evicted);
      expect(state.evictedChatIds.has(teammateId)).toBe(teammate?.evicted);
    });
  }
  try {
    // Compare while only regular list and named answers can arrive.
    noteRecordStream(HOST_ID, false, short);
    await modelPoll();
    await expectNamedEvidence();
    noteRecordStream(HOST_ID, true, short);
    for (const frame of late) {
      deliverModelFrame(frame.delta, frame.position, frame.shortPosition);
    }
    // A snapshot that moves past every captured frame must settle both readers.
    model.changeWithoutFrame();
    model.evict(seed % 2 === 0, MODEL_ROW);
    await modelPoll();
    await modelPoll();
    await expectNamedEvidence();
    const projected = handle.store.getState();
    const row = projected.chats.byId[workerId];
    const refs = Object.values(projected.chatRecordRefs.byKey)
      .filter(({ chatId }) => chatId === workerId || chatId === teammateId)
      .map(({ chatId, title, hostId, ownerUserId }) => ({
        chatId,
        title,
        hostId,
        ownerUserId,
      }))
      .sort((a, b) => a.chatId.localeCompare(b.chatId));
    setActivity([]);
    const continued = await settleModelContinuation(model, {
      seed,
      workerId,
      secondId,
      short,
    });
    if (short && seed % 16 === 1) await checkStaggeredAliases(model, computer);
    expect(computer.requests.length).toBeGreaterThanOrEqual(short ? 1 : 0);
    return {
      quiet,
      refs,
      worker: { title: row.title, owner: row.userId, host: row.hostId },
      workerEviction: projected.evictedChatIds.has(workerId),
      teammateEviction: projected.evictedChatIds.has(teammateId),
      residentEviction: projected.evictedChatIds.has(MODEL_ROW),
      continued,
      teammate: chatLookupVerdict(handle, teammateId, MODEL_OTHER_HOST),
    };
  } finally {
    persistent();
    activity.unmount();
    __resetAgentActivityStoreForTests();
  }
}

it.each(
  Array.from(
    { length: differentialSeedCount },
    (_, i) => firstDifferentialSeed + i,
  ),
)("agrees between whole and short worker lists after seed %i", async (seed) => {
  const whole = await sampleHeldWorkerModel(seed, false);
  cleanup();
  fixture.queryClient.clear();
  getOpenEpicRegistry().disposeAll();
  resetHostConnectionRegistryForTest();
  resetNegotiatedManifests();
  noteRecordStream(HOST_ID, false, false);
  fixture = createFixture(false, mockLocalHostEntry);
  const short = await sampleHeldWorkerModel(seed, true);
  expect(short).toEqual(whole);
});

const modelSeedCount = 12;
const modelFirstSeed = 1;

describe("the chat record model converges after two regular polls", () => {
  it.each(
    Array.from(
      { length: modelSeedCount },
      (_, index) => index + modelFirstSeed,
    ),
  )("matches the host after seed %i", async (seed) => {
    const { handle } = fixture;
    const model = new ModelRecordHost();
    model.prepareRefinements();
    const computer = await openModelHost(model, null, false);
    model.publishRefinements();
    await modelPoll();
    if (seed % 5 === 0) {
      await modelByIdEviction(model, seed % 2 === 0);
      await modelPoll();
      expect(model.replies.at(-1)).toBe("unchanged");
    }
    const next = seedRecordEvents(seed);
    if (seed !== 3) await mixRecordEvents(model, next);
    const scenario = seed % 3;
    if (scenario === 0) await modelDelayedEviction(model);
    else if (scenario === 1) await modelOverlappingOpen(model, computer, seed);
    else await modelEviction(model, next);
    const count = model.replies.length;
    await modelPoll();
    await modelPoll();
    if (scenario !== 1)
      expect(model.replies.slice(count)).toEqual(["snapshot", "unchanged"]);
    expect(model.replies.at(-1)).toBe("unchanged");
    await waitForRecordEvent(() => {
      const { chats, chatRecordRefs, evictedChatIds } = handle.store.getState();
      const expected = model.expectedRows();
      expect(chats.allIds.toSorted()).toEqual([
        ...new Set(expected.map(({ chatId }) => chatId)),
      ]);
      expect(Object.keys(chatRecordRefs.byKey).sort()).toEqual(
        expected
          .map(({ ownerUserId, originHostId, chatId }) =>
            chatRecordKey(ownerUserId, originHostId, chatId),
          )
          .sort(),
      );
      for (const row of expected) {
        if (row.ownerUserId === "env_team") continue;
        const projected = chats.byId[row.chatId];
        expect(projected.title).toBe(row.title);
        expect(projected.hostId).toBe(row.originHostId);
        expect(evictedChatIds.has(row.chatId)).toBe(row.evicted);
      }
      expect(chats.byId["parent-refinement"]?.parentKind).toBe("artifact");
      if (
        scenario === 1 &&
        !expected.some(({ chatId }) => chatId === MODEL_LINK)
      ) {
        expect(chatLookupVerdict(handle, MODEL_LINK, MODEL_OTHER_HOST)).toBe(
          "absent",
        );
      }
    });
    noteRecordStream(HOST_ID, true, false);
  });
});

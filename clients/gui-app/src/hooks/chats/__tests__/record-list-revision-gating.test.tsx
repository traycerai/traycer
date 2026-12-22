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
 * Record-list transitions are driven through explicit invalidation
 * (`invalidateEpicChatRecords`) rather than waiting for the 20s poll
 * interval. The target retry case advances a fake clock to prove no timer
 * retries between list answers.
 *
 * R8 is the other half of the contract, and the one the rest of this
 * file cannot reach: what must NOT be sent. An answer whose rows the store's
 * request-time fence held back is not a description of what this client holds,
 * so its stamp may not go out - see `record-table.ts`'s "Declining a stamp".
 * It drives a real push delta into the store from inside the RPC handler, which
 * is the only place a write genuinely lands mid-flight.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createElement,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  focusManager,
  QueryClientProvider,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import * as Y from "yjs";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type {
  RecordListRecencyPatch,
  RecordListStamp,
} from "@traycer/protocol/host/epic/record-list-revision";
import {
  chatRecordSummaryStreamV111Schema,
  chatRecordSummaryV112Schema,
  type ChatRecordSummaryStreamV111,
  type ChatRecordSummaryV18,
} from "@traycer/protocol/host/epic/chat-records";
import { epicListChatRecordsV112 } from "@traycer/protocol/host/epic/contracts";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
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
import type { RecordListRevision } from "@traycer/protocol/host/epic/record-list-revision";
import { recordStreamClientViewer } from "@/lib/host/stream-runtime-context";
import { ChatRecordsStreamMount } from "@/providers/chat-records-stream-mount";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { queryKeys } from "@/lib/query-keys";
import { createAppQueryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  type EpicStreamClientFactory,
  type OpenEpicState,
} from "@/stores/epics/open-epic/store";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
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
  deliver:
    | ((
        delta: ChatRecordDelta,
        listRevision: RecordListRevision | null,
      ) => void)
    | null;
} = vi.hoisted(() => ({ client: null, deliver: null }));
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
        };
      }) {
        recordStream.deliver = options.callbacks.onDelta;
      }
      close(): void {}
    },
  }),
);

function chatRow(
  overrides: Partial<ChatRecordSummaryV18>,
): ChatRecordSummaryV18 {
  return {
    chatId: "chat-1",
    ownerUserId: VIEWER_ID,
    originHostId: HOST_ID,
    title: "",
    isTitleEditedByUser: false,
    parentChatId: null,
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
    ...overrides,
  };
}

/** A fresh open-epic session, one "generation", served on the lanes with no chats. */
function newSession(queuedBridge: boolean): OpenedStoreForTest {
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
    : openStoreForTest(options);
  lanes.serve(
    laneTask({ title: "Epic revision gating", permissionRole: "editor" }),
  );
  return handle;
}

/**
 * A session over the `epic.subscribe@1` stream with an empty doc `chats` map.
 * Only a case about doc-only chats uses it: the lane arm never feeds the doc.
 */
function newLegacyDocSession(queuedBridge: boolean): OpenedStoreForTest {
  const captured: { value: EpicStreamCallbacks | null } = { value: null };
  const factory: EpicStreamClientFactory = (_id, callbacks) => {
    captured.value = callbacks;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    };
  };
  const options = {
    epicId: EPIC_ID,
    userId: VIEWER_ID,
    factories: { streamClientFactory: factory, laneSelection: null },
    writeCommand: null,
  };
  const handle = queuedBridge
    ? openStoreForTestWithQueuedBridge(options)
    : openStoreForTest(options);
  if (captured.value === null) throw new Error("stream factory not invoked");
  const seed = new Y.Doc();
  seed.getMap("epic").set("chats", new Y.Map<unknown>());
  captured.value.onSnapshot(
    {
      schemaVersion: "1.0",
      epicLight: {
        id: EPIC_ID,
        title: "Epic revision gating",
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "open",
        createdAt: 0,
        updatedAt: 0,
        createdBy: VIEWER_ID,
        version: "1",
      },
      permissionRole: "editor",
      repos: [],
      workspaces: [],
      repoMapping: [],
      workspaceFolders: [],
      unresolvedRepos: [],
      hostStateVectorBase64: btoa(
        String.fromCharCode(...Y.encodeStateVector(new Y.Doc())),
      ),
    },
    Y.encodeStateAsUpdate(seed),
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
 * session exists. Two cases need this: R7 (one store to another) and the
 * late-session case at the end of R11 (no store to a store). Every other case
 * mounts once and never swaps.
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

function createFixture(
  queuedBridge: boolean,
  legacyDocSession: boolean,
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
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  runtime.client = client;
  const handle = legacyDocSession
    ? newLegacyDocSession(queuedBridge)
    : newSession(queuedBridge);
  sessionHandle = handle;
  recordNegotiatedHostManifest(HOST_ID, {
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
      stopRequests();
      stopQueries();
      targetRenderListeners.delete(check);
      resolve();
    };
    const stopStore = handle.store.subscribe(check);
    const stopRequests = fixture.messenger.subscribe(check);
    const stopQueries = fixture.queryClient.getQueryCache().subscribe(check);
    targetRenderListeners.add(check);
    const timeout = setTimeout(() => {
      stopStore();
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
  fixture = createFixture(false, false);
});

afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  cleanup();
  fixture.handle.store.getState().dispose();
  runtime.client = null;
  recordStream.client = null;
  recordStream.deliver = null;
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
    // Retracts nothing: every id from the original snapshots is still present.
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
    // The THIRD dispatch must carry the stamp the SECOND answer just gave,
    // not the one the first snapshot gave.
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
    const handleB = newSession(false);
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
    const newHandle = newSession(false);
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
    const h1A = chatRecordSummaryV112Schema.parse({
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
      chats: [h1A],
    });
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.listChatRecords": epicListChatRecordsV112.schemaVersion,
    });

    const store = fixture.handle.store;
    const bList = Promise.withResolvers<ChatListResponse>();
    const bDispatchSeq = { value: -1 };
    const h1B = chatRecordSummaryV112Schema.parse({
      ...h1A,
      revision: 6,
      title: "B H1 r6 stream",
      external: externalB,
    });
    const { docResident: _home, evicted: _evicted, ...streamFields } = h1B;
    const bH1Delta: ChatRecordSummaryStreamV111 =
      chatRecordSummaryStreamV111Schema.parse({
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
        store.getState().applyChatRecordDelta({
          kind: "upsert",
          epicId: EPIC_ID,
          record: bH1Delta,
        });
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
      const h1B5Legacy = chatRecordSummaryV112Schema.parse({
        ...h1B,
        revision: 5,
        title: "B H1 r5 legacy list",
        external: undefined,
      });
      bList.resolve({
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: stampBFirst,
        chats: [h1B5Legacy],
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
      publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 6 });
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
      fixture.chatHandler.impl = () => ({
        kind: "snapshot",
        publicationRedirectRevision: null,
        listStamp: { epoch: "E", revision: 6, touchRevision: 1 },
        chats: [
          chatRecordSummaryV112Schema.parse({
            ...h1B,
            title: "B H1 r6 stream",
          }),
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
        fixture.handle.store.getState().applyChatRecordDelta({
          kind: "upsert",
          epicId: EPIC_ID,
          record: streamRow,
        });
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
    const beforeRepair =
      fixture.handle.store.getState().chatRecordListAnswerSequence;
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
        fixture.handle.store.getState().chatRecordListAnswerSequence,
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
 * a snapshot. Reuses the existing harness verbatim: the same fixture, the same real
 * hooks, the same `chatCalls` dispatch log - the only new
 * ingredient is publishing directly onto the per-epic channel the mount would
 * otherwise announce on, since this file has no `ChatRecordsStreamMount`
 * mounted.
 *
 * Downstream of R8, and the pairing is the point: R8 decides when a stamp may
 * be HELD at all, and this one advances a held stamp without a read.
 * A stamp this client should have dropped is a stamp the push channel would
 * then keep alive indefinitely.
 */
describe("R10 - the push stream's stamp", () => {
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
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 2 });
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
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 3 });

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
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "OTHER-EPOCH", revision: 2 });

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

    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 2 });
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

    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 3 });
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
    });
    expect(refetchLatch.resolve).not.toBeNull();

    // A second delta lands while the first refetch is still in flight. The
    // stamp was already dropped to `null` by the first one, so this must find
    // `currentStamp === null` and do nothing - no third dispatch.
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 4 });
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
        fixture.handle.store.getState().applyChatRecordDelta({
          kind: "upsert",
          epicId: EPIC_ID,
          record: streamRow,
        });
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
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 6 });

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

  it("reads doc-only chats from the legacy target slot after an unsupported list answer", async () => {
    fixture.handle.store.getState().dispose();
    fixture = createFixture(false, true);
    const docChats = fixture.handle.doc.getMap("epic").get("chats");
    if (!(docChats instanceof Y.Map)) throw new Error("expected chat map");
    const docChat = new Y.Map<unknown>();
    docChat.set("id", "chat-doc-only");
    docChat.set("title", "Doc-only chat");
    docChat.set("parentId", null);
    docChat.set("createdAt", 1);
    docChat.set("updatedAt", 2);
    docChat.set("userId", VIEWER_ID);
    fixture.handle.doc.transact(() => {
      docChats.set("chat-doc-only", docChat);
    });
    await fixture.handle.flush();
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toEqual([
        "chat-doc-only",
      ]);
    });
    expect(
      fixture.handle.store.getState().chatPublicationRedirectRevisionSupported,
    ).toBeNull();

    fixture.chatHandler.impl = () => {
      throw new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "This host does not implement the record list.",
        requestId: "req-unsupported-chat-list",
        method: "epic.listChatRecords",
        fatalDetails: null,
      });
    };
    const recordView = renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
    const targetView = renderHook(useFixturePublicationTargets, {
      wrapper: fixture.Wrapper,
    });

    await waitForRecordEvent(() => {
      expect(
        fixture.messenger.calls.filter(
          (call) => call.method === "epic.listChatRecords",
        ),
      ).toHaveLength(1);
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
      expect(fixture.handle.store.getState().chatRecordListFailed).toBe(false);
      expect(
        fixture.handle.store.getState()
          .chatPublicationRedirectRevisionSupported,
      ).toBe(false);
      expect(fixture.handle.store.getState().chats.allIds).toEqual([
        "chat-doc-only",
      ]);
      expect(fixture.targetRequests).toEqual([["chat-doc-only"]]);
      expect(targetView.result.current.isFetching).toBe(false);
    });

    const legacyTargetKey = [
      ...queryKeys.hostMethod<
        HostRpcRegistry,
        "epic.listChatPublicationTargets"
      >(HOST_ID, "epic.listChatPublicationTargets", {
        epicId: EPIC_ID,
        chatIds: ["chat-doc-only"],
      }),
      VIEWER_ID,
    ] as const;
    expect(fixture.queryClient.getQueryData(legacyTargetKey)).toBeDefined();

    const recordListQueryKey = queryKeys.hostMethodScope(
      HOST_ID,
      "epic.listChatRecords",
    );
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(
        fixture.messenger.calls.filter(
          (call) => call.method === "epic.listChatRecords",
        ),
      ).toHaveLength(2);
      expect(
        fixture.queryClient.getQueryCache().find({
          queryKey: recordListQueryKey,
          exact: false,
        })?.state.errorUpdateCount,
      ).toBe(2);
      expect(
        fixture.handle.store.getState()
          .chatPublicationRedirectRevisionSupported,
      ).toBe(false);
    });
    recordView.unmount();
    const targetDataUpdateCount =
      fixture.queryClient.getQueryState(legacyTargetKey)?.dataUpdateCount;
    expect(targetDataUpdateCount).toBe(1);
    vi.useFakeTimers();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300_001);
    });
    await act(async () => {});
    expect(fixture.targetRequests).toEqual([["chat-doc-only"]]);
    expect(
      fixture.queryClient.getQueryState(legacyTargetKey)?.dataUpdateCount,
    ).toBe(targetDataUpdateCount);
    vi.useRealTimers();
    targetView.unmount();
  });

  it("falls back to the legacy target slot when a later record-list refresh is unsupported", async () => {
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
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
      expect(fixture.handle.store.getState().chatRecordListFailed).toBe(false);
      expect(
        fixture.handle.store.getState()
          .chatPublicationRedirectRevisionSupported,
      ).toBe(false);
      expect(fixture.targetRequests).toEqual([["chat-a"], ["chat-a"]]);
      expect(recordAndTargets.result.current.data?.redirected).toEqual([
        { chatId: "chat-a", publicationChatId: "published-legacy" },
      ]);
      expect(recordAndTargets.result.current.isFetching).toBe(false);
    });

    const legacyTargetKey = [
      ...queryKeys.hostMethod<
        HostRpcRegistry,
        "epic.listChatPublicationTargets"
      >(HOST_ID, "epic.listChatPublicationTargets", {
        epicId: EPIC_ID,
        chatIds: ["chat-a"],
      }),
      VIEWER_ID,
    ] as const;
    expect(fixture.queryClient.getQueryData(legacyTargetKey)).toBeDefined();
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
    const answerSequence =
      fixture.handle.store.getState().chatRecordListAnswerSequence;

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
    expect(fixture.handle.store.getState().chatRecordListAnswerSequence).toBe(
      answerSequence,
    );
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
        expect(store.getState().chatRecordListAnswerSequence).toBeGreaterThan(
          0,
        );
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
    const answered = store.getState().chatRecordListAnswerSequence;
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
      expect(store.getState().chatRecordListAnswerSequence).toBeGreaterThan(
        answered,
      );
    });
    expect(chatCalls(fixture.messenger)[1]?.knownRevision).toEqual(QUIET_STAMP);
    return view;
  }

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

  it("settles the doc-only fallback, applying and holding nothing of a stale answer, when the viewer's second request is refused as unsupported while the first answer is kept", async () => {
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
          expect(store.getState().chatRecordListAuthoritative).toBe(true);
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
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: chatRow({ chatId: "chat-a" }),
    });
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
    const answerSequence = store.getState().chatRecordListAnswerSequence;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(store.getState().chatRecordListAnswerSequence).toBe(answerSequence);
    expect(fixture.targetRequests).toEqual(expectedRequests);

    fixture.targetFailure.value = false;
    fixture.targetRedirects.value = [
      { chatId: "chat-b", publicationChatId: "published-b" },
    ];
    repollChatRecords(fixture.queryClient);
    await vi.waitFor(() => {
      expect(store.getState().chatRecordListAnswerSequence).toBeGreaterThan(
        answerSequence,
      );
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
    store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: chatRow({ chatId: "chat-a" }),
    });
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
    const answerSequence = store.getState().chatRecordListAnswerSequence;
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
      expect(store.getState().chatRecordListAnswerSequence).toBeGreaterThan(
        answerSequence,
      );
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
      const answerSequence = store.getState().chatRecordListAnswerSequence;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(store.getState().chatRecordListAnswerSequence).toBe(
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
    const previousSequence = store.getState().chatRecordListAnswerSequence;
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
    expect(store.getState().chatRecordListAnswerSequence).toBe(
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
        expect(store.getState().chatRecordListAnswerSequence).toBe(0);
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
    const oldSequence = store.getState().chatRecordListAnswerSequence;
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
      expect(store.getState().chatRecordListAnswerSequence).toBeGreaterThan(0);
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
      expect(store.getState().chatRecordListAnswerSequence).toBe(0);
      expect(fixture.targetRequests).toHaveLength(4);

      returningList.resolve(snapshot("redirect-r2"));
      await vi.waitFor(() => {
        expect(queryCache.find(viewerAList)?.state.dataUpdateCount).toBe(1);
        expect(store.getState().chatRecordListAnswerSequence).toBeGreaterThan(
          oldSequence,
        );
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
    fixture = createFixture(true, false);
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
    const beforeCloneSequence =
      fixture.handle.store.getState().chatRecordListAnswerSequence;
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r1",
      listStamp: null,
      chats: [chatRow({ chatId: "chat-a" }), chatRow({ chatId: "chat-clone" })],
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chatRecordListAnswerSequence,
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
      fixture.handle.store.getState().applyChatRecordDelta({
        kind: "upsert",
        epicId: EPIC_ID,
        record: streamRow,
      });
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
    const seedSequence =
      fixture.handle.store.getState().chatRecordListAnswerSequence;
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: "redirect-r2",
      listStamp,
      chats: [
        chatRow({ chatId: "chat-a" }),
        chatRow({ chatId: "chat-clone" }),
        chatRow({ chatId: "chat-x", revision: 9, docResident: false }),
      ],
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chatRecordListAnswerSequence,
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
      const previousSequence =
        fixture.handle.store.getState().chatRecordListAnswerSequence;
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
          fixture.handle.store.getState().chatRecordListAnswerSequence,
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
    const previousSequence =
      fixture.handle.store.getState().chatRecordListAnswerSequence;
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(
        fixture.handle.store.getState().chatRecordListAnswerSequence,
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
      const previousSequence =
        fixture.handle.store.getState().chatRecordListAnswerSequence;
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
          fixture.handle.store.getState().chatRecordListAnswerSequence,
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
    const previousSequence =
      fixture.handle.store.getState().chatRecordListAnswerSequence;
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
        fixture.handle.store.getState().chatRecordListAnswerSequence,
      ).toBeGreaterThan(previousSequence);
      expect(
        fixture.handle.store.getState().chatPublicationRedirectRevision,
      ).toBe("redirect-r2");
    });
    expect(chatCalls(fixture.messenger)[dispatch]?.knownRevision).toEqual(
      listStamp,
    );
    expect(fixture.targetRequests).toHaveLength(1);

    const revisionTwoSequence =
      fixture.handle.store.getState().chatRecordListAnswerSequence;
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
        fixture.handle.store.getState().chatRecordListAnswerSequence,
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
    fixture.handle.store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: streamRow,
    });
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 5 });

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
    fixture.handle.store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: streamRow,
    });
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 5 });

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
    fixture.handle.store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: streamRow,
    });
    publishRecordListDeltaStamp(EPIC_ID, { epoch: "E", revision: 5 });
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
    const arriving = newSession(false);
    const { docResident: _home, ...streamRow } = chatRow({
      chatId: "chat-early",
      revision: 9,
    });
    arriving.store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: streamRow,
    });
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
      chats: [chatRow({ chatId: "chat-early", docResident: false })],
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

  describe("at a downgrade to @1.7", () => {
    const key = chatRecordKey(VIEWER_ID, "chat-1");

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
    const key = chatRecordKey(VIEWER_ID, "chat-1");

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
    async function mountWithFirstRequestOut(askedAtMinor: number) {
      fixture.handle.store.setState({ hostTransportStatus: "open" });
      negotiateList(askedAtMinor);
      const dispatches = holdDispatches();
      const view = renderHook(useBothRecordSyncHooks, {
        wrapper: fixture.Wrapper,
      });
      await dispatches.first.arrived;
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        false,
      );
      return { ...dispatches, view };
    }

    it.each([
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
    ])(
      "asks once more, for a snapshot, as soon as the answer overtaken by $edge is applied",
      async ({ askedAtMinor, cross, firstStates, secondStates }) => {
        const { first, second, view } =
          await mountWithFirstRequestOut(askedAtMinor);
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

    it("asks once more when a host that gained the list while the first request was out refuses that request as unsupported, and applies the answer", async () => {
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

      const refused = whenStore((state) => state.chatRecordListAuthoritative);
      first.refuse();
      await refused;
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

    it("asks exactly once when nothing changed while the first request was out", async () => {
      const { first, view } = await mountWithFirstRequestOut(8);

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
      render(createElement(ChatRecordsStreamMount));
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
  function mountTab(): void {
    renderHook(() => useEpicSyncChatRecords(EPIC_ID), {
      wrapper: fixture.Wrapper,
    });
  }

  /** One tab over a link that is up, its first list answer applied. */
  async function mountFirstTab(): Promise<void> {
    fixture.handle.store.setState({ hostTransportStatus: "open" });
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: { epoch: "E", revision: 3, touchRevision: 1 },
      chats: [chatRow({ chatId: "chat-1" })],
    });
    mountTab();
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
    });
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

  it("settles after a further reconnect with both tabs open, on at most one request from each", async () => {
    await mountFirstTab();
    await reconnectAndAwaitAnswer();
    mountTab();
    const before = chatCalls(fixture.messenger).length;

    const asked = await askedInTheWindowAfter(dropAndRestoreLink, 1);

    expect(asked).toBeGreaterThanOrEqual(1);
    expect(asked).toBeLessThanOrEqual(2);
    expect(fixture.queryClient.isFetching()).toBe(0);
    const after = chatCalls(fixture.messenger).slice(before);
    expect(after).toHaveLength(asked);
    expect(after.map((call) => call.knownRevision)).toEqual(
      after.map(() => null),
    );
  });
});

describe("an answer no whole read can receive", () => {
  const heldStamp: RecordListStamp = {
    epoch: "E",
    revision: 4,
    touchRevision: 2,
  };
  const nextStamp: RecordListStamp = {
    epoch: "E",
    revision: 5,
    touchRevision: 2,
  };
  const archivedRow = chatRow({
    chatId: "chat-z",
    archived: true,
    archivedAt: 3,
  });

  /** A tab holds a whole answer's stamp; its next read gets a `page`, and its two retries too. */
  async function sendStampedReadAnsweredWithAPage(): Promise<{
    unmount: () => void;
  }> {
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: heldStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toEqual(["chat-a"]);
    });
    fixture.chatHandler.impl = () => ({
      kind: "page",
      chats: [archivedRow],
      next: null,
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(4);
      expect(fixture.handle.store.getState().chatRecordListFailed).toBe(true);
    });
    return view;
  }

  it("fails the read, keeps the held rows, and retries without the held stamp", async () => {
    const view = await sendStampedReadAnsweredWithAPage();

    const knownRevisions = chatCalls(fixture.messenger).map(
      (call) => call.knownRevision,
    );
    expect(knownRevisions).toEqual([null, heldStamp, null, null]);
    const state = fixture.handle.store.getState();
    expect(state.chats.allIds).toEqual(["chat-a"]);
    expect(state.chatRecordListAuthoritative).toBe(true);

    view.unmount();
  });

  it("sends no stamp from an answer cached before it, applied by a tab that opens while the read is retrying", async () => {
    // A retry waits for a delay no test outlasts, so the list still reports
    // success, with the answer cached before the `page`, while the late tab
    // opens.
    const defaults = fixture.queryClient.getDefaultOptions();
    fixture.queryClient.setDefaultOptions({
      ...defaults,
      queries: { ...defaults.queries, retryDelay: 600_000 },
    });
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: heldStamp,
      chats: [],
    });
    const first = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chatRecordListAuthoritative).toBe(
        true,
      );
    });
    fixture.chatHandler.impl = () => ({
      kind: "page",
      chats: [archivedRow],
      next: null,
    });
    repollChatRecords(fixture.queryClient);
    const listQuery = (): { failures: number; status: string } => {
      const query = fixture.queryClient.getQueryCache().find({
        queryKey: hostQueryKeys.methodScope(HOST_ID, "epic.listChatRecords"),
        exact: false,
      });
      return {
        failures: query?.state.fetchFailureCount ?? 0,
        status: query?.state.status ?? "none",
      };
    };
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(2);
      expect(listQuery()).toEqual({ failures: 1, status: "success" });
    });

    // The cached answer holds no row, so its replay holds nothing back and
    // the store's incomplete-apply counter cannot stand in for the facts.
    // The late tab's apply of it asks again under the facts as they now
    // stand, which replaces the waiting retry; that read is held in the host,
    // so the list keeps reporting success.
    const incompleteBefore =
      fixture.handle.store.getState().chatSnapshotIncompleteSeq;
    fixture.chatHandler.impl = () => new Promise<ChatListResponse>(() => {});
    const late = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(3);
    });
    await fixture.handle.flush();
    expect(listQuery().status).toBe("success");
    expect(fixture.handle.store.getState().chatSnapshotIncompleteSeq).toBe(
      incompleteBefore,
    );
    expect(chatCalls(fixture.messenger)[2]?.knownRevision).toBeNull();

    // Alone, the late tab sends the next read, and recovery answers it.
    first.unmount();
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: nextStamp,
      chats: [],
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(4);
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    await fixture.handle.flush();
    expect(chatCalls(fixture.messenger)[3]?.knownRevision).toBeNull();

    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(5);
    });
    expect(chatCalls(fixture.messenger)[4]?.knownRevision).toEqual(nextStamp);

    late.unmount();
  });

  it("asks no more than the retries for a first read answered wrongly, and settles it as failed with the carried rows retired", async () => {
    const source = newSession(false);
    source.store
      .getState()
      .applyChatRecords([chatRow({ chatId: "chat-carried" })], null);
    await source.flush();
    fixture.handle.store
      .getState()
      .carryProvisionalRecords(
        source.store.getState().chats,
        source.store.getState().recordStandIns,
      );
    await fixture.handle.flush();
    expect(fixture.handle.store.getState().chats.allIds).toEqual([
      "chat-carried",
    ]);
    const {
      docResident: _home,
      evicted: _evicted,
      ...liveRecord
    } = chatRow({ chatId: "chat-live" });
    fixture.handle.store.getState().applyChatRecordDelta({
      kind: "upsert",
      epicId: EPIC_ID,
      record: liveRecord,
    });
    await fixture.handle.flush();
    expect(fixture.handle.store.getState().chats.allIds).toEqual(
      expect.arrayContaining(["chat-carried", "chat-live"]),
    );
    fixture.chatHandler.impl = () => ({
      kind: "unarchivedSnapshot",
      publicationRedirectRevision: null,
      listStamp: { scope: "unarchived", cutAt: heldStamp },
      chats: [chatRow({ chatId: "chat-z" })],
    });

    const mounted: { unmount: () => void }[] = [];
    const asked = await askedInTheWindowAfter(() => {
      mounted.push(
        renderHook(useBothRecordSyncHooks, { wrapper: fixture.Wrapper }),
      );
    }, 3);

    expect(asked).toBe(3);
    await fixture.handle.flush();
    const state = fixture.handle.store.getState();
    expect(state.chatRecordListFailed).toBe(true);
    expect(state.chatRecordListAuthoritative).toBe(false);
    expect(state.chats.allIds).toEqual(["chat-live"]);

    for (const view of mounted) view.unmount();
    source.store.getState().dispose();
  });

  /** A tab holds a whole answer's stamp, and its next read fails the way a host error does. */
  async function holdStampThenFailTheReadWithAHostError(): Promise<{
    unmount: () => void;
    rerender: () => void;
  }> {
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: heldStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    const view = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(fixture.handle.store.getState().chats.allIds).toEqual(["chat-a"]);
    });
    fixture.chatHandler.impl = () => {
      throw new HostRpcError({
        code: "RPC_ERROR",
        message: "The record list is temporarily unavailable.",
        requestId: "req-held-stamp-host-error",
        method: "epic.listChatRecords",
        fatalDetails: null,
      });
    };
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(4);
      expect(fixture.handle.store.getState().chatRecordListFailed).toBe(true);
    });
    return view;
  }

  it("drops the stamp another tab holds when a read that sent none is answered wrongly, and again after a snapshot re-establishes one", async () => {
    // The first tab keeps its stamp through a failed read, and a second tab
    // opened on the failed list sends the next read with none. Only that read
    // gets a `page`, so the first tab's retries are answered as errors.
    const first = await holdStampThenFailTheReadWithAHostError();
    const failure = fixture.chatHandler.impl;
    let wrongArmSent = false;
    fixture.chatHandler.impl = (params) => {
      if (wrongArmSent) return failure(params);
      wrongArmSent = true;
      return { kind: "page", chats: [archivedRow], next: null };
    };
    const second = renderHook(useBothRecordSyncHooks, {
      wrapper: fixture.Wrapper,
    });
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(7);
    });
    expect(
      chatCalls(fixture.messenger)
        .slice(4)
        .map((call) => call.knownRevision),
    ).toEqual([null, null, null]);
    second.unmount();

    // Rendering sets the query's options, and the next fetch runs the
    // options set last, so this read is built by the first tab.
    first.rerender();
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: nextStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(8);
      expect(fixture.handle.store.getState().chatRecordListFailed).toBe(false);
    });
    expect(chatCalls(fixture.messenger)[7]?.knownRevision).toBeNull();

    first.rerender();
    fixture.chatHandler.impl = () => ({
      kind: "page",
      chats: [archivedRow],
      next: null,
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(11);
    });
    expect(
      chatCalls(fixture.messenger)
        .slice(8)
        .map((call) => call.knownRevision),
    ).toEqual([nextStamp, null, null]);

    first.unmount();
  });

  it("refuses `unchanged` to a read that sent no stamp, and holds none until a snapshot is applied", async () => {
    const view = await sendStampedReadAnsweredWithAPage();
    // The wrong arm moved the facts, so this read sends no stamp, and only a
    // snapshot answers a read that sent none.
    fixture.chatHandler.impl = () => ({
      kind: "unchanged",
      publicationRedirectRevision: null,
      listStamp: nextStamp,
      touched: [],
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(7);
    });
    fixture.chatHandler.impl = () => ({
      kind: "snapshot",
      publicationRedirectRevision: null,
      listStamp: nextStamp,
      chats: [chatRow({ chatId: "chat-a" })],
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(8);
      expect(fixture.handle.store.getState().chatRecordListFailed).toBe(false);
    });
    repollChatRecords(fixture.queryClient);
    await waitForRecordEvent(() => {
      expect(chatCalls(fixture.messenger)).toHaveLength(9);
    });

    expect(
      chatCalls(fixture.messenger)
        .slice(4)
        .map((call) => call.knownRevision),
    ).toEqual([null, null, null, null, nextStamp]);

    view.unmount();
  });
});

describe("the switch for the unarchived-first list is off", () => {
  it("asks a host that negotiated @1.13 for the whole list, and never moves the coverage", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.listChatRecords": { major: 1, minor: 13 },
    });
    const coverageMoves: string[] = [];
    const workerReads = { sent: 0 };
    const releaseWorkerReads = fixture.handle.holdMainFramesFrom((message) => {
      const matches =
        isMainToWorkerFrame(message) &&
        message.frame === "call" &&
        message.call.kind === "chat-creations/read";
      if (matches) workerReads.sent += 1;
      return matches;
    });
    fixture.handle.store.subscribe((next, previous) => {
      if (
        next.chatListCoverageEpoch !== previous.chatListCoverageEpoch ||
        next.requestedChatListCoverage !== previous.requestedChatListCoverage ||
        next.chatListCoverage !== previous.chatListCoverage
      ) {
        coverageMoves.push("moved");
      }
    });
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
      expect(fixture.handle.store.getState().chats.allIds).toContain("chat-a");
    });
    const [first] = chatCalls(fixture.messenger);
    expect(first.select).toBeUndefined();
    expect(first.knownRevision).toBeNull();
    const state = fixture.handle.store.getState();
    expect(state.requestedChatListCoverage).toBe("whole");
    expect(state.chatListCoverage).toBe("whole");
    expect(state.chatListCoverageEpoch).toBe(0);
    expect(coverageMoves).toEqual([]);
    expect(workerReads.sent).toBe(0);

    releaseWorkerReads();
    view.unmount();
  });
});

/**
 * Renderer parking vs the chat record poll, observed as REQUESTS.
 *
 * `epic-route-session-body.tsx` gates `EpicRecordSyncEffects` on
 * `useEpicParked`, and the reason given there is a claim about the wire: the
 * read opens the epic on the host under a request-scoped VISIBLE
 * lease, so a parked epic that kept polling would rebuild the slot the park
 * just released every 20 seconds and the park would free nothing.
 *
 * That claim is about an interval and a transport, and it can only be checked
 * against an interval and a transport. Counting hook invocations moves with
 * React re-renders and says nothing about whether a `refetchInterval` is armed.
 * That count would pass with the interval still running.
 *
 * So this suite mounts the REAL hook - real `QueryClient`, real `HostClient`
 * over the mock messenger, real open-epic stores - and counts the
 * `epic.listChatRecords` frames that actually leave the
 * renderer, across a real park driven by the real clock.
 *
 * Ablations each test is written against:
 *  - drop the `parked ?` gate in `epic-route-session-body.tsx` and the poll
 *    keeps firing past the park;
 *  - drop `poll: true` from the hook and the "still polling at 4:59" arm
 *    reads one request instead of many.
 */
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  EpicRouteSessionBody,
  type EpicRouteSessionBodyProps,
} from "@/components/epic-canvas/epic-route-session-body";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  handleHostIds,
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import {
  __resetEpicParkingForTests,
  isEpicParked,
} from "@/lib/epics/epic-parking";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { HOST_METHOD_POLL_TABLE } from "@/lib/host-rpc-policy/host-method-policy-table";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __getChatSessionRegistryForTests,
  disposeAllChatSessions,
} from "@/lib/registries/chat-session-registry";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useAuthStore } from "@/stores/auth/auth-store";

const useInitialChatHandoffMock = vi.hoisted(() => vi.fn());
const useEpicRouteSynchronizationMock = vi.hoisted(() => vi.fn());

vi.mock("@/components/epic-canvas/hooks/use-initial-chat-handoff", () => ({
  useInitialChatHandoff: useInitialChatHandoffMock,
}));

vi.mock(
  "@/components/epic-canvas/hooks/use-epic-route-synchronization",
  () => ({
    useEpicRouteSynchronization: useEpicRouteSynchronizationMock,
  }),
);

vi.mock("@/components/epic-canvas/dialogs/epic-migration-modal", () => ({
  EpicMigrationModal: () => null,
}));

// The record hooks are deliberately NOT mocked - they are the subject.
vi.mock("@/providers/epic-session-gate", () => ({
  EpicSessionGate: (props: { readonly children: ReactNode }) => props.children,
}));

vi.mock("@/components/epic-canvas/epic-shell", () => ({
  EpicShell: () => <div data-testid="epic-shell" />,
}));

vi.mock("@/components/epic-canvas/epic-plain-terminal-create-owner", () => ({
  EpicPlainTerminalCreateOwner: () => null,
}));

// A staged sandbox's send owners: they read the session host, not records.
vi.mock("@/components/epic-canvas/sidebar/new-conversation-modal", () => ({
  NewConversationModalHost: () => null,
}));
vi.mock("@/components/epic-canvas/sidebar/new-terminal-staged-handoff", () => ({
  NewTerminalStagedHandoff: () => null,
}));

const EPIC_ID = "epic-record-poll-park";
const TAB_ID = "tab-record-poll-park";
const VIEW_TAB_ID = "view-record-poll-park";
const CHAT_HOST_ID = "host-record-poll-park";
const CHAT_ID = "chat-record-poll-park";
const VIEWER_ID = "viewer-record-poll-park";

/**
 * The cadence the chat-record read declares in `HOST_METHOD_POLL_TABLE`, restated as a
 * local constant so the arithmetic below reads. Pinned against the table in
 * the first test rather than imported through a narrowing dance, so a change
 * to the table fails here with a sentence rather than a type error.
 */
const RECORD_POLL_INTERVAL_MS = 20_000;

const BODY_PROPS: EpicRouteSessionBodyProps = {
  epicId: EPIC_ID,
  tabId: TAB_ID,
};

interface RecordChannelFixture {
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  /** Frames that actually left the renderer, per method. */
  readonly chatCalls: { value: number };
}

function createRecordChannelFixture(): RecordChannelFixture {
  const chatCalls = { value: 0 };
  const requestSeq = { value: 0 };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => {
        requestSeq.value += 1;
        return `req-${String(requestSeq.value)}`;
      },
      handlers: {
        "epic.listChatRecords": () => {
          chatCalls.value += 1;
          return Promise.resolve({
            kind: "snapshot" as const,
            publicationRedirectRevision: null,
            listStamp: null,
            chats: [],
          });
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return {
    client: spine.createRequester(mockLocalHostEntry),
    queryClient,
    chatCalls,
  };
}

interface ParkableSession {
  readonly handle: OpenEpicStoreHandle;
  readonly disposed: boolean;
  readonly retry: () => Promise<unknown>;
}

/**
 * A real open-epic session, snapshotted so the store is past its establishing
 * state, wrapped so the test can see the park DISPOSE it.
 */
function buildParkableSession(): ParkableSession {
  const retry = vi.fn(() =>
    Promise.resolve({
      generation: "host-process",
      runId: 2,
      joined: false,
    }),
  );
  const lanes = createLaneSessionDriver({
    unaries: {
      ...answeringWorkspaceContext(
        emptyWorkspaceContext({
          epicId: EPIC_ID,
          title: "Epic",
          permissionRole: "editor",
        }),
      ),
      retryChatMigration: retry,
    },
    onLanesOpened: null,
  });
  const base = openStoreForTest({
    epicId: EPIC_ID,
    userId: VIEWER_ID,
    factories: lanes.factories,
    writeCommand: null,
  });
  lanes.serve(laneTask({ title: "Epic" }));

  let disposed = false;
  const realDispose = base.dispose.bind(base);
  return {
    retry,
    handle: {
      ...base,
      get store() {
        return base.store;
      },
      dispose: () => {
        disposed = true;
        realDispose();
      },
      hotArtifactRoomIdsForTests: () => [],
    },
    get disposed() {
      return disposed;
    },
  };
}

function BodyHarness(props: {
  readonly handle: OpenEpicStoreHandle;
  readonly fixture: RecordChannelFixture;
}) {
  return (
    <QueryClientProvider client={props.fixture.queryClient}>
      <EpicSessionContext.Provider value={props.handle}>
        <EpicSessionHostClientContext.Provider value={props.fixture.client}>
          <EpicRouteSessionBody {...BODY_PROPS} />
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

/** Registers a warm chat lease under the epic, so a park has one to release. */
function acquireChatLease(chatId: string) {
  const chatHandle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: CHAT_HOST_ID,
    epicId: EPIC_ID,
    chatId,
    userId: null,
    onAuthError: null,
    onProviderAuthError: null,
    // Required since #1815's syncing bar; this fixture never redials.
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: () => ({
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    }),
  });
  __getChatSessionRegistryForTests().acquire(
    {
      epicId: EPIC_ID,
      chatId,
      hostId: CHAT_HOST_ID,
      scopeKey: "record-poll-park-scope",
    },
    () => chatHandle,
  );
  return chatHandle;
}

function finishedCheck() {
  const result = {
    runId: 1,
    quiet: false,
    outcome: "done",
    reason: null,
    kindlessAreUpdating: false,
    chatCreateReadiness: "ready",
    // Native task storage reports the aggregate, without per-chat rows.
    uncheckedChatIds: [],
    setAsideChatIds: [],
    counts: { labelled: 0, unchecked: 2, setAside: 0, waiting: 0 },
  } as const;
  return { generation: "host-process", seq: 1, result, lastFinished: result };
}

function hideEpicTab(): void {
  act(() => {
    useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, EPIC_ID, EPIC_ID);
    __syncEpicParkingOpenTabsForTests();
  });
  act(() => {
    setEpicSurfaceVisibility(EPIC_ID, VIEW_TAB_ID, false);
  });
}

describe("epic route record polls across a park (plan C, C1)", () => {
  let fixture: RecordChannelFixture;

  beforeEach(() => {
    vi.useFakeTimers();
    __setAgentActivityPlaneAnsweringForTests();
    useAuthStore.setState({
      contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
    });
    fixture = createRecordChannelFixture();
  });

  afterEach(() => {
    cleanup();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __syncEpicParkingOpenTabsForTests();
    __resetEpicParkingForTests();
    __getOpenEpicRegistryForTests().disposeAll();
    disposeAllChatSessions();
    __resetAgentActivityStoreForTests();
    setEpicSurfaceVisibility(EPIC_ID, VIEW_TAB_ID, false);
    useInitialChatHandoffMock.mockReset();
    useEpicRouteSynchronizationMock.mockReset();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    vi.useRealTimers();
  });

  it("rechecks once after a visible host rebind, waiting for the run, demand and method", () => {
    const { handle } = buildParkableSession();
    __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
    handleHostIds.set(handle, CHAT_HOST_ID);
    const retry = vi.fn();
    recordNegotiatedHostManifest(CHAT_HOST_ID, {});
    handle.store.setState({ retryChatMigration: retry });
    render(
      <EpicSurfaceActiveContext value>
        <BodyHarness handle={handle} fixture={fixture} />
      </EpicSurfaceActiveContext>,
    );
    const check = finishedCheck();
    act(() =>
      handle.store.setState({
        statusCycle: handle.store.getState().statusCycle + 1,
        chatMigration: {
          ...check,
          // The status lane reports done/0 before the first state lead's run.
          result: { ...check.result, runId: 0, uncheckedChatIds: [] },
        },
        chatMigrationRetryPending: true,
      }),
    );
    const chat = acquireChatLease(CHAT_ID);
    act(() =>
      chat.store.setState({
        accessVerdictEpoch: chat.store.getState().connectionEpoch,
        accessVerdict: { kind: "refused", code: "unchecked-unreachable" },
      }),
    );
    act(() =>
      recordNegotiatedHostManifest(CHAT_HOST_ID, {
        "epic.retryChatMigration": { major: 1, minor: 0 },
      }),
    );
    expect(retry).not.toHaveBeenCalled();
    act(() => handle.store.setState({ chatMigrationRetryPending: false }));
    expect(retry).not.toHaveBeenCalled();
    act(() =>
      handle.store.setState({
        chatMigration: {
          ...check,
          result: { ...check.result, outcome: "updating" },
        },
      }),
    );
    expect(retry).not.toHaveBeenCalled();
    const records = handle.store.getState().artifactRecordMode;
    expect(records).not.toBeNull();
    act(() =>
      handle.store.setState({ chatMigration: check, artifactRecordMode: null }),
    );
    expect(retry).not.toHaveBeenCalled();
    act(() => handle.store.setState({ artifactRecordMode: records }));
    expect(retry).toHaveBeenCalledTimes(1);
    act(() => handle.store.setState({ chatMigration: finishedCheck() }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it.each(["unchecked-no-evidence", "unchecked-unreachable"] as const)(
    "retries missing evidence once on first display with an initial %s verdict",
    async (initial) => {
      const { handle, retry } = buildParkableSession();
      __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
      handleHostIds.set(handle, CHAT_HOST_ID);
      recordNegotiatedHostManifest(CHAT_HOST_ID, {
        "epic.retryChatMigration": { major: 1, minor: 0 },
      });
      const chat = acquireChatLease(CHAT_ID);
      const answer = (code: typeof initial) =>
        chat.store.setState({
          accessVerdictEpoch: chat.store.getState().connectionEpoch,
          accessVerdict: { kind: "refused", code },
        });
      answer(initial);
      render(
        <EpicSurfaceActiveContext value>
          <BodyHarness handle={handle} fixture={fixture} />
        </EpicSurfaceActiveContext>,
      );
      expect(retry).not.toHaveBeenCalled();
      const finished = finishedCheck();
      const check = {
        ...finished,
        result: {
          ...finished.result,
          counts: { ...finished.result.counts, unchecked: 1 },
        },
      };
      act(() =>
        handle.store.setState({
          chatMigration: {
            ...check,
            result: { ...check.result, outcome: "updating" },
          },
        }),
      );
      expect(retry).not.toHaveBeenCalled();
      await act(async () => {
        handle.store.setState({ chatMigration: check });
        await vi.advanceTimersByTimeAsync(0);
      });
      if (initial === "unchecked-unreachable") {
        // Task status can settle before this same stream gets the new refusal.
        expect(retry).not.toHaveBeenCalled();
        act(() => answer("unchecked-no-evidence"));
      }
      expect(retry).toHaveBeenCalledTimes(1);
      act(() =>
        handle.store.setState({
          chatMigration: {
            ...check,
            result: { ...check.result, runId: 2, outcome: "updating" },
          },
        }),
      );
      await act(async () => {
        answer("unchecked-no-evidence");
        handle.store.setState({
          chatMigration: { ...check, result: { ...check.result, runId: 2 } },
        });
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(retry).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [CHAT_HOST_ID, "deleted", 0],
    [CHAT_HOST_ID, "revoked", 0],
    ["another-host", "deleted", 1],
  ] as const)(
    "handles %s reporting a chat %s before its stream closes",
    (host, reason, expected) => {
      const { handle, retry } = buildParkableSession();
      __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
      handleHostIds.set(handle, CHAT_HOST_ID);
      recordNegotiatedHostManifest(CHAT_HOST_ID, {
        "epic.retryChatMigration": { major: 1, minor: 0 },
      });
      const chat = acquireChatLease(CHAT_ID);
      chat.store.setState({
        accessVerdictEpoch: chat.store.getState().connectionEpoch,
        accessVerdict: { kind: "refused", code: "unchecked-no-evidence" },
      });
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "remove",
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          ownerUserId: VIEWER_ID,
          originHostId: host,
          ownerEpoch: 0,
          reason,
        },
      ]);
      expect(
        handle.store.getState().chatRetractions[CHAT_ID]?.[host]?.[VIEWER_ID],
      ).toBe(reason);
      handle.store.setState({ chatMigration: finishedCheck() });
      render(
        <EpicSurfaceActiveContext value>
          <BodyHarness handle={handle} fixture={fixture} />
        </EpicSurfaceActiveContext>,
      );
      expect(retry).toHaveBeenCalledTimes(expected);
    },
  );

  it("waits for demand on a visible reconnect and drops a resolved check", () => {
    const { handle } = buildParkableSession();
    __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
    handleHostIds.set(handle, CHAT_HOST_ID);
    const retry = vi.fn();
    recordNegotiatedHostManifest(CHAT_HOST_ID, {
      "epic.retryChatMigration": { major: 1, minor: 0 },
    });
    handle.store.setState({
      retryChatMigration: retry,
      chatMigration: finishedCheck(),
    });
    render(
      <EpicSurfaceActiveContext value>
        <BodyHarness handle={handle} fixture={fixture} />
      </EpicSurfaceActiveContext>,
    );
    const cycle = handle.store.getState().statusCycle;
    act(() => handle.store.setState({ statusCycle: cycle + 1 }));
    expect(retry).not.toHaveBeenCalled();
    const chat = acquireChatLease(CHAT_ID);
    act(() =>
      chat.store.setState({
        accessVerdictEpoch: chat.store.getState().connectionEpoch,
        accessVerdict: { kind: "refused", code: "unchecked-team" },
      }),
    );
    act(() =>
      chat.store.setState({
        accessVerdict: { kind: "refused", code: "unchecked-unreachable" },
      }),
    );
    expect(retry).not.toHaveBeenCalled();
    act(() =>
      handle.store.setState({
        statusCycle: cycle + 2,
        hostTransportStatus: "reconnecting",
      }),
    );
    expect(retry).not.toHaveBeenCalled();
    act(() => handle.store.setState({ hostTransportStatus: "open" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("waits for late demand even when another open chat is already writable", () => {
    const { handle } = buildParkableSession();
    __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
    handleHostIds.set(handle, CHAT_HOST_ID);
    const retry = vi.fn();
    recordNegotiatedHostManifest(CHAT_HOST_ID, {
      "epic.retryChatMigration": { major: 1, minor: 0 },
    });
    handle.store.setState({
      retryChatMigration: retry,
      chatMigration: finishedCheck(),
    });
    const other = acquireChatLease("writable");
    other.store.setState({
      accessVerdictEpoch: other.store.getState().connectionEpoch,
      accessVerdict: { kind: "allowed" },
    });
    render(
      <EpicSurfaceActiveContext value>
        <BodyHarness handle={handle} fixture={fixture} />
      </EpicSurfaceActiveContext>,
    );
    act(() =>
      handle.store.setState({
        statusCycle: handle.store.getState().statusCycle + 1,
      }),
    );
    expect(retry).not.toHaveBeenCalled();
    const chat = acquireChatLease(CHAT_ID);
    act(() =>
      chat.store.setState({
        accessVerdictEpoch: chat.store.getState().connectionEpoch,
        accessVerdict: { kind: "refused", code: "unchecked-unreachable" },
      }),
    );
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["done", "unchecked-unreachable", 1],
    ["could-not-finish", "unchecked-unreachable", 1],
    ["done", "unchecked-no-evidence", 1],
    ["could-not-finish", "unchecked-no-evidence", 1],
    ["done", "unchecked-team", 0],
    ["done", "not-owner", 0],
    ["done", "not-live-owner", 0],
    ["done", "task-denied", 0],
    ["done", "agent", 0],
  ] as const)(
    "keeps a warm return after %s until this connection answers %s",
    async (outcome, code, expected) => {
      const { handle, retry } = buildParkableSession();
      __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
      handleHostIds.set(handle, CHAT_HOST_ID);
      const check = finishedCheck();
      // A storage failure before listing any chat reports zero counts but
      // keeps the last unchecked verdict on the chat stream.
      const result =
        outcome === "done"
          ? check.result
          : {
              ...check.result,
              runId: 2,
              outcome,
              reason: "storage" as const,
              kindlessAreUpdating: true,
              counts: { ...check.result.counts, unchecked: 0 },
            };
      handle.store.setState({
        chatMigration: { ...check, result, lastFinished: result },
      });
      const chat = acquireChatLease(CHAT_ID);
      const epoch = chat.store.getState().connectionEpoch;
      chat.store.setState({
        accessVerdictEpoch: epoch,
        accessVerdict: { kind: "refused", code: "unchecked-unreachable" },
        connectionEpoch: epoch + 1,
      });
      recordNegotiatedHostManifest(CHAT_HOST_ID, {
        "epic.retryChatMigration": { major: 1, minor: 0 },
      });
      const body = (active: boolean) => (
        <EpicSurfaceActiveContext value={active}>
          <BodyHarness handle={handle} fixture={fixture} />
        </EpicSurfaceActiveContext>
      );
      const view = render(body(true));
      view.rerender(body(false));
      view.rerender(body(true));
      expect(retry).not.toHaveBeenCalled();

      await act(async () => {
        chat.store.setState({
          accessVerdictEpoch: epoch + 1,
          accessVerdict: { kind: "refused", code },
        });
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(retry).toHaveBeenCalledTimes(expected);
      view.rerender(body(true));
      act(() =>
        chat.store.setState({ accessVerdict: { kind: "refused", code } }),
      );
      expect(retry).toHaveBeenCalledTimes(expected);
      act(() => recordNegotiatedHostManifest(CHAT_HOST_ID, {}));
    },
  );

  it("retries once on a warm tab or window return for unanswered open chats on the lane host", async () => {
    const { handle } = buildParkableSession();
    __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
    handleHostIds.set(handle, CHAT_HOST_ID);
    const retry = vi.fn();
    handle.store.setState({
      retryChatMigration: retry,
      chatMigration: finishedCheck(),
    });
    const chats = [acquireChatLease(CHAT_ID), acquireChatLease("second")];
    for (const chat of chats) {
      chat.store.setState({
        accessVerdictEpoch: chat.store.getState().connectionEpoch,
        accessVerdict: { kind: "refused", code: "unchecked-unreachable" },
      });
    }
    const body = (active: boolean) => (
      <EpicSurfaceActiveContext value={active}>
        <BodyHarness handle={handle} fixture={fixture} />
      </EpicSurfaceActiveContext>
    );
    recordNegotiatedHostManifest(CHAT_HOST_ID, {});
    const view = render(body(true));
    view.rerender(body(false));
    view.rerender(body(true));
    expect(retry).not.toHaveBeenCalled();
    view.unmount();
    recordNegotiatedHostManifest(CHAT_HOST_ID, {
      "epic.retryChatMigration": { major: 1, minor: 0 },
    });
    const warm = render(body(true));
    expect(retry).not.toHaveBeenCalled();
    warm.rerender(body(false));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_POLL_INTERVAL_MS * 2);
    });
    expect(retry).not.toHaveBeenCalled();
    warm.rerender(body(true));
    warm.rerender(body(true));
    expect(retry).toHaveBeenCalledTimes(1);
    act(() => __setBrowserDocumentHiddenForTests(true));
    act(() => __setBrowserDocumentHiddenForTests(false));
    expect(retry).toHaveBeenCalledTimes(2);
    for (const chat of chats)
      chat.store.setState({
        accessVerdict: { kind: "refused", code: "unchecked-team" },
      });
    warm.rerender(body(false));
    warm.rerender(body(true));
    expect(retry).toHaveBeenCalledTimes(2);
    act(() => recordNegotiatedHostManifest(CHAT_HOST_ID, {}));
  });

  it("keeps the 20s poll on the wire while hidden, and stops it dead at the park", async () => {
    // The cadence this test does arithmetic with is the table's, not a number
    // invented here.
    expect(HOST_METHOD_POLL_TABLE["epic.listChatRecords"].poll).toEqual({
      kind: "fixed",
      intervalMs: RECORD_POLL_INTERVAL_MS,
    });

    const session = buildParkableSession();
    __getOpenEpicRegistryForTests().acquireMounted(
      EPIC_ID,
      () => session.handle,
    );
    acquireChatLease(CHAT_ID);

    render(<BodyHarness handle={session.handle} fixture={fixture} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    // The mount read, on the wire.
    expect(fixture.chatCalls.value).toBe(1);

    hideEpicTab();

    // ── Arm 1: 4:59 hidden. Hidden-but-not-parked still polls, which is the
    // deliberate placement OUTSIDE `props.active` that the component
    // documents - a background epic that stopped hearing about its own chats
    // would lose the rows again the moment it was swept.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS - 1_000);
    });

    expect(isEpicParked(EPIC_ID)).toBe(false);
    expect(session.disposed).toBe(false);
    expect(
      __getChatSessionRegistryForTests().peek(EPIC_ID, CHAT_ID, CHAT_HOST_ID),
    ).not.toBeNull();
    // 299s at 20s is fourteen further reads; asserted as "the interval fired
    // repeatedly" rather than an exact count, because the exact count is a
    // property of TanStack's scheduling and not of anything this pin is about.
    // What matters is that it is not 1 - a dead interval reads exactly 1 here,
    // which is what makes the arm below evidence of anything.
    const chatCallsWhileHidden = fixture.chatCalls.value;
    expect(chatCallsWhileHidden).toBeGreaterThan(1);

    // ── Arm 2: the remaining second - now 5:00 hidden, and parked.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(isEpicParked(EPIC_ID)).toBe(true);
    expect(session.disposed).toBe(true);
    expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).toBeNull();
    expect(
      __getChatSessionRegistryForTests().peek(EPIC_ID, CHAT_ID, CHAT_HOST_ID),
    ).toBeNull();
    const chatCallsAtPark = fixture.chatCalls.value;

    // Three more poll intervals with the tab still open and still hidden. Not
    // one further frame: the query stopped being an OBSERVER, so there is no
    // `refetchInterval` left to fire and no visible lease to rebuild the slot
    // the park just released.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_POLL_INTERVAL_MS * 3);
    });
    expect(fixture.chatCalls.value).toBe(chatCallsAtPark);
  });

  it("re-reads the records and re-arms the poll when the parked tab is shown again", async () => {
    const parked = buildParkableSession();
    __getOpenEpicRegistryForTests().acquireMounted(
      EPIC_ID,
      () => parked.handle,
    );

    const view = render(
      <BodyHarness handle={parked.handle} fixture={fixture} />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    hideEpicTab();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
    });
    expect(isEpicParked(EPIC_ID)).toBe(true);
    const chatCallsAtPark = fixture.chatCalls.value;

    // Showing the tab unparks synchronously.
    act(() => {
      setEpicSurfaceVisibility(EPIC_ID, VIEW_TAB_ID, true);
    });
    expect(isEpicParked(EPIC_ID)).toBe(false);

    // On show the provider re-acquires: the parked session was disposed, so
    // what comes back is a FRESH store generation, not the one that was
    // released. Re-rendering the harness against it is exactly that.
    const shown = buildParkableSession();
    __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => shown.handle);
    view.rerender(<BodyHarness handle={shown.handle} fixture={fixture} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    // A real re-read, on the wire - not a remounted hook serving the answer it
    // had before the park.
    expect(fixture.chatCalls.value).toBeGreaterThan(chatCallsAtPark);

    // And the cadence is armed again rather than the read being one-shot: one
    // further interval, one further frame.
    const chatCallsAfterShow = fixture.chatCalls.value;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECORD_POLL_INTERVAL_MS);
    });
    expect(fixture.chatCalls.value).toBeGreaterThan(chatCallsAfterShow);
  });
});

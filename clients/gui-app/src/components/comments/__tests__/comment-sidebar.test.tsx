import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { setMobileApp } from "@/lib/mobile-app";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  CommentThreadWire,
  ListCommentThreadsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import {
  CommentSidebar,
  type CommentSidebarProps,
} from "@/components/comments/comment-sidebar";
import { useEpicCommentRoomAvailability } from "@/lib/epic-selectors";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { type OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { Doc } from "yjs";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { openCommentThread } from "@/lib/comments/open-comment-thread";
import {
  useEpicLaneCommentThreads,
  useEpicLaneCommentThreadsDroppedAt,
} from "@/hooks/comments/use-lane-comment-threads";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import type { EpicStateStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { EpicStatusStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
  silentLaneFactories,
  type LanePermissionRole,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openArtifactAnchorReporter,
  useAnchorPositionsStore,
} from "@/stores/comments/anchor-positions-store";
import { CommentSidebarPanel } from "@/components/comments/comment-sidebar-panel";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";

const EPIC_ID = "epic-1";
const ARTIFACT_ID = "artifact-1";
const SECOND_ARTIFACT_ID = "artifact-2";
const QUOTED_TEXT = "the sentence this thread hangs off";

// The client is a PROP now, not an ambient read. `CommentSidebar` is mounted
// from `epic-sidebar.tsx`, which is a sibling of the canvas and therefore
// outside every `<TabHostProvider>`; its owner resolves the EPIC SESSION's
// client and hands it down (D15). Nothing under `components/comments/` reads a
// host itself any more, so the `@/lib/host/runtime` mock this file used to
// carry is gone - and its absence is the positive control: a re-added app-wide
// read would throw outside a provider instead of quietly answering.
//
// Everything else stays real - the real `useEpicCommentThreadsForClient`, the
// real `useHostQuery`, the real query client and the real error path - which is
// the point: the defect under test is what the component does with a query
// result the host actually produced.
const hostClientRef: { current: HostClient<HostRpcRegistry> | null } = {
  current: null,
};

// A SECOND live client on a DIFFERENT host, standing in for the app-wide one
// during an A->B re-point. Nothing this file renders may reach it: the sidebar
// is handed the Epic session's client and every hook below it takes that
// client as an argument.
const otherHostClientRef: { current: HostClient<HostRpcRegistry> | null } = {
  current: null,
};
let otherHostListCalls = 0;

// Read behavior for the next `epic.listCommentThreads` call. Tests swap this
// mid-flight to model an outage arriving after a successful read.
let respondToListThreads: () =>
  | ListCommentThreadsResponse
  | Promise<ListCommentThreadsResponse> = () => ({
  threads: [],
});

function unavailableHost(): never {
  // What the host really throws while the artifact room's collab provider is
  // null: `comment-thread-rpc-core.ts` raises `no_active_session`, the resolver
  // rethrows, and the client sees an RPC error with no body.
  throw new Error("no_active_session");
}

function threadFixture(): CommentThreadWire {
  return threadFixtureWith("thread-1", QUOTED_TEXT);
}

function threadFixtureWith(
  threadId: string,
  quotedText: string,
): CommentThreadWire {
  return {
    threadId,
    resolved: false,
    createdAt: 1,
    comments: [
      {
        commentId: "comment-1",
        content: { type: "doc", content: [] },
        createdAt: 1,
        updatedAt: null,
        author: { userId: "user-1", fallbackHandle: "someone" },
      },
    ],
    data: { createdByUserId: "user-1", quotedText },
  };
}

let queryClient: QueryClient;
let messenger: MockHostMessenger<HostRpcRegistry>;
let listCommentThreadsCalls: number;
let listReadDeleteCounts: number[];
let deleteCommentThreadCalls: number;
let deletedThreadIds: string[];
let respondToDeleteCommentThread: () =>
  | { readonly ok: true }
  | Promise<{ readonly ok: true }>;
/** Cloud-homed open-epic session for the read-failure suite: the sidebar now
 *  reads durability via `useEpicDurabilityStatus`, which requires a live
 *  epic session. Default is non-local so those cases still exercise the RPC
 *  path rather than the local-mode gate. */
let defaultEpicHandle: OpenEpicStoreHandle;
let liveLaneHandle: OpenedStoreForTest | null = null;

beforeEach(() => {
  // A cloud-backed room (the default handle below leaves durability unset)
  // is reachable only under a cloud verdict; the unverified cases set their
  // own status.
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "U", email: "u@example.com" },
      { userId: "user-1", username: "U" },
      [],
    );
  respondToListThreads = () => ({ threads: [] });
  listCommentThreadsCalls = 0;
  listReadDeleteCounts = [];
  deleteCommentThreadCalls = 0;
  deletedThreadIds = [];
  respondToDeleteCommentThread = () => ({ ok: true });
  queryClient = createAppQueryClient();
  let requestCount = 0;
  messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `req-${String((requestCount += 1))}`,
    handlers: {
      "epic.listCommentThreads": () => {
        listCommentThreadsCalls += 1;
        listReadDeleteCounts.push(deleteCommentThreadCalls);
        return respondToListThreads();
      },
      "epic.deleteCommentThread": ({ threadId }) => {
        deleteCommentThreadCalls += 1;
        deletedThreadIds.push(threadId);
        return respondToDeleteCommentThread();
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
  hostClientRef.current = spine.createRequester(mockLocalHostEntry);
  defaultEpicHandle = openStoreForTest({
    epicId: EPIC_ID,
    userId: "user-1",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  // Cloud-backed epics leave durability unset; only local lifecycle states
  // populate this field. That keeps the normal list-query assertions below.
  defaultEpicHandle.store.setState({ durabilityStatus: null });

  otherHostListCalls = 0;
  let otherRequestCount = 0;
  const otherSpine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockRemoteHostEntry.hostId ? mockRemoteHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-other-${String((otherRequestCount += 1))}`,
      handlers: {
        "epic.listCommentThreads": () => {
          otherHostListCalls += 1;
          return { threads: [] };
        },
      },
    }),
  });
  otherSpine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-2" }),
  );
  otherHostClientRef.current = otherSpine.createRequester(mockRemoteHostEntry);
});

afterEach(() => {
  cleanup();
  useNewConversationModalOpenStore.getState().close();
  useNewConversationModalStore.getState().resetForTests();
  vi.restoreAllMocks();
  setMobileApp(false);
  useAuthStore.getState().setSignedOut();
  queryClient.clear();
  hostClientRef.current = null;
  defaultEpicHandle.dispose();
  liveLaneHandle?.dispose();
  liveLaneHandle = null;
  otherHostClientRef.current = null;
  useCommentThreadsStore.setState({
    activeByEpicId: {},
    hoverByEpicId: {},
    flashByEpicId: {},
    openedByEpicId: {},
    draftByEpicId: {},
    artifactByEpicId: {},
  });
});

/**
 * `commentRoomAvailability` moved from an internal read to a prop
 * (`CommentSidebarPanel` now resolves it and passes it down). This harness
 * resolves it the same way the panel does - the real hook, reading whatever
 * `EpicSessionContext` the caller wrapped it in - so these tests keep
 * exercising the real gate rather than a fixed stand-in.
 */
function CommentSidebarWithRealAvailability(
  props: Omit<CommentSidebarProps, "commentRoomAvailability">,
) {
  const commentRoomAvailability = useEpicCommentRoomAvailability();
  return (
    <CommentSidebar
      {...props}
      commentRoomAvailability={commentRoomAvailability}
    />
  );
}

function renderSidebar(
  epicHandle: OpenEpicStoreHandle,
  laneThreads: readonly CommentThreadWire[] | null,
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={epicHandle}>
        <CommentSidebarWithRealAvailability
          epicId={EPIC_ID}
          hostClient={hostClientRef.current}
          artifactType="spec"
          artifactId={ARTIFACT_ID}
          laneThreads={laneThreads}
          laneDroppedAt={null}
          anchorPositions={{ positions: new Map() }}
          anchorsRead
          currentUserId="user-1"
          canModerate={false}
          onActivateThread={() => undefined}
        />
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
}

function StoreBackedSidebar(props: { readonly artifactId: string }) {
  const laneThreads = useEpicLaneCommentThreads(props.artifactId);
  const laneDroppedAt = useEpicLaneCommentThreadsDroppedAt();
  return (
    <CommentSidebar
      epicId={EPIC_ID}
      hostClient={hostClientRef.current}
      artifactType="spec"
      artifactId={props.artifactId}
      laneThreads={laneThreads}
      laneDroppedAt={laneDroppedAt}
      commentRoomAvailability={{ kind: "available" }}
      anchorPositions={{ positions: new Map() }}
      anchorsRead
      currentUserId="user-1"
      canModerate={false}
      onActivateThread={() => undefined}
    />
  );
}

function LaneDropTimestampProbe() {
  const laneDroppedAt = useEpicLaneCommentThreadsDroppedAt();
  return (
    <span
      data-testid="records-lane-drop"
      data-dropped-at={laneDroppedAt ?? "live"}
    />
  );
}

function stateBackedThread(threadId: string, quote: string, revision: number) {
  const unary = threadFixtureWith(threadId, quote);
  return {
    artifactId: ARTIFACT_ID,
    ...unary,
    revision,
  };
}

async function settleLane(handle: OpenedStoreForTest): Promise<void> {
  await handle.flush();
  await handle.flush();
  await handle.flush();
}

function openCommentRecordsLane(): {
  readonly handle: OpenedStoreForTest;
  readonly statusCallbacks: EpicStatusStreamCallbacks;
  readonly stateCallbacks: EpicStateStreamCallbacks;
} {
  const streams: {
    status: EpicStatusStreamCallbacks | null;
    state: EpicStateStreamCallbacks | null;
  } = { status: null, state: null };
  const laneSelection: EpicLaneSelectionSources = {
    support: () => "supported",
    subscribeSupport: () => () => undefined,
    unaries: absentLaneUnaries(),
    statusStreamClientFactory: (_epicId, callbacks) => {
      streams.status = callbacks;
      return { close: () => undefined };
    },
    stateStreamClientFactory: (_epicId, callbacks) => {
      streams.state = callbacks;
      return { close: () => undefined };
    },
    artifactStreamClientFactory: () => ({
      applyUpdate: () => undefined,
      awareness: () => undefined,
      close: () => undefined,
    }),
  };
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: "user-1",
    factories: {
      laneSelection,
    },
    writeCommand: null,
  });
  liveLaneHandle = handle;
  const { status: statusCallbacks, state: stateCallbacks } = streams;
  if (statusCallbacks === null || stateCallbacks === null) {
    throw new Error("records lane factories were not invoked");
  }
  statusCallbacks.onConnectionStatus("open", null, null, null);
  stateCallbacks.onConnectionStatus("open", null, null, null);
  const status = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: "comments-epoch",
    securityEpoch: 1,
    permissionRole: "editor",
    cloudSyncStatus: "connected",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
  });
  if (status.kind !== "snapshot") throw new Error("expected status snapshot");
  statusCallbacks.onSnapshot(status, true);
  return { handle, statusCallbacks, stateCallbacks };
}

describe("a second window's rendered comment list", () => {
  it("uses unary rows for a cold unread room, then renders a new live thread and reply without refresh", async () => {
    const {
      handle: liveHandle,
      statusCallbacks,
      stateCallbacks,
    } = openCommentRecordsLane();
    const snapshot = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      basis: "cold",
      position: 1,
      reconciledWithCloud: true,
      artifactRecords: [
        {
          kind: "spec",
          id: ARTIFACT_ID,
          folderName: "Artifact",
          title: "Artifact",
          createdAt: 1,
          updatedAt: 1,
          createdManually: true,
          parentId: null,
          revision: 1,
        },
        {
          kind: "spec",
          id: SECOND_ARTIFACT_ID,
          folderName: "Second artifact",
          title: "Second artifact",
          createdAt: 1,
          updatedAt: 1,
          createdManually: true,
          parentId: null,
          revision: 1,
        },
      ],
      deletedArtifacts: [],
      commentThreads: [
        {
          ...stateBackedThread("snapshot-thread", "Snapshot thread", 1),
          artifactId: SECOND_ARTIFACT_ID,
        },
      ],
      epicMeta: { revision: 1, meta: { title: "Epic", updatedAt: 1 } },
    });
    if (snapshot.kind !== "snapshot")
      throw new Error("expected state snapshot");
    stateCallbacks.onSnapshot(snapshot);
    await settleLane(liveHandle);

    respondToListThreads = () => ({
      threads: [threadFixtureWith("unary-thread", "Unary fallback")],
    });
    const mounted = render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={liveHandle}>
          <StoreBackedSidebar artifactId={ARTIFACT_ID} />
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Unary fallback")).not.toBeNull();
    expect(listCommentThreadsCalls).toBe(1);

    const added = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      seq: 2,
      artifactUpserts: [],
      artifactTombstones: [],
      commentThreadUpserts: [
        stateBackedThread("live-thread", "Live thread", 1),
      ],
      commentThreadRemovals: [],
      epicMeta: null,
    });
    if (added.kind !== "delta") throw new Error("expected state delta");
    act(() => stateCallbacks.onDelta(added));
    await settleLane(liveHandle);

    expect(await screen.findByText("Live thread")).not.toBeNull();
    expect(screen.queryByText("Unary fallback")).toBeNull();
    expect(screen.getByText("1 comment")).not.toBeNull();

    const replied = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      seq: 3,
      artifactUpserts: [],
      artifactTombstones: [],
      commentThreadUpserts: [
        {
          ...stateBackedThread("live-thread", "Live thread", 2),
          comments: [
            ...stateBackedThread("live-thread", "Live thread", 1).comments,
            {
              commentId: "reply-1",
              content: { type: "doc", content: [] },
              createdAt: 2,
              updatedAt: null,
              author: { userId: "user-2", fallbackHandle: "reply-author" },
            },
          ],
        },
      ],
      commentThreadRemovals: [],
      epicMeta: null,
    });
    if (replied.kind !== "delta") throw new Error("expected state delta");
    act(() => stateCallbacks.onDelta(replied));
    await settleLane(liveHandle);

    expect(await screen.findByText("2 comments")).not.toBeNull();
    expect(listCommentThreadsCalls).toBe(1);
    mounted.unmount();

    const snapshotMounted = render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={liveHandle}>
          <StoreBackedSidebar artifactId={SECOND_ARTIFACT_ID} />
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Snapshot thread")).not.toBeNull();

    const removed = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      seq: 4,
      artifactUpserts: [],
      artifactTombstones: [],
      commentThreadUpserts: [],
      commentThreadRemovals: [
        {
          artifactId: SECOND_ARTIFACT_ID,
          threadId: "snapshot-thread",
          revision: 2,
        },
      ],
      epicMeta: null,
    });
    if (removed.kind !== "delta") throw new Error("expected state delta");
    act(() => stateCallbacks.onDelta(removed));
    await settleLane(liveHandle);
    await waitFor(() => expect(emptyPanel()).not.toBeNull());
    expect(screen.queryByText("Snapshot thread")).toBeNull();

    const beforeReplacement = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      seq: 5,
      artifactUpserts: [],
      artifactTombstones: [],
      commentThreadUpserts: [
        {
          ...stateBackedThread(
            "replacement-thread",
            "Replacement live thread",
            1,
          ),
          artifactId: SECOND_ARTIFACT_ID,
        },
      ],
      commentThreadRemovals: [],
      epicMeta: null,
    });
    if (beforeReplacement.kind !== "delta") {
      throw new Error("expected state delta");
    }
    act(() => stateCallbacks.onDelta(beforeReplacement));
    await settleLane(liveHandle);
    expect(await screen.findByText("Replacement live thread")).not.toBeNull();

    const replacementStatus = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch-2",
      securityEpoch: 2,
      permissionRole: "editor",
      cloudSyncStatus: "connected",
      dirty: false,
      migration: null,
      deletion: { state: "none" },
    });
    if (replacementStatus.kind !== "snapshot") {
      throw new Error("expected replacement status snapshot");
    }
    statusCallbacks.onSnapshot(replacementStatus, true);
    const replacement = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch-2",
      basis: "authorityEpochChanged",
      position: 1,
      reconciledWithCloud: true,
      artifactRecords: [
        {
          kind: "spec",
          id: ARTIFACT_ID,
          folderName: "Artifact",
          title: "Artifact",
          createdAt: 1,
          updatedAt: 1,
          createdManually: true,
          parentId: null,
          revision: 2,
        },
        {
          kind: "spec",
          id: SECOND_ARTIFACT_ID,
          folderName: "Second artifact",
          title: "Second artifact",
          createdAt: 1,
          updatedAt: 1,
          createdManually: true,
          parentId: null,
          revision: 2,
        },
      ],
      deletedArtifacts: [],
      commentThreads: [],
      epicMeta: { revision: 1, meta: { title: "Epic", updatedAt: 2 } },
    });
    if (replacement.kind !== "snapshot") {
      throw new Error("expected replacement state snapshot");
    }
    act(() => stateCallbacks.onSnapshot(replacement));
    await settleLane(liveHandle);
    expect(
      Object.hasOwn(
        liveHandle.store.getState().commentThreads.byArtifactId,
        SECOND_ARTIFACT_ID,
      ),
    ).toBe(false);
    expect(screen.queryByText("Replacement live thread")).toBeNull();
    expect(await screen.findByText("Unary fallback")).not.toBeNull();
    snapshotMounted.unmount();

    queryClient.clear();
    respondToListThreads = () => ({
      threads: [threadFixtureWith("legacy-thread", "Legacy fallback")],
    });
    render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={defaultEpicHandle}>
          <StoreBackedSidebar artifactId={SECOND_ARTIFACT_ID} />
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Legacy fallback")).not.toBeNull();
  });

  it("does not resurrect the last deleted lane thread from a pre-drop poll that resolves late", async () => {
    let clock = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const { handle, stateCallbacks } = openCommentRecordsLane();
    const snapshot = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      basis: "cold",
      position: 1,
      reconciledWithCloud: true,
      artifactRecords: [
        {
          kind: "spec",
          id: ARTIFACT_ID,
          folderName: "Artifact",
          title: "Artifact",
          createdAt: 1,
          updatedAt: 1,
          createdManually: true,
          parentId: null,
          revision: 1,
        },
      ],
      deletedArtifacts: [],
      commentThreads: [],
      epicMeta: { revision: 1, meta: { title: "Epic", updatedAt: 1 } },
    });
    if (snapshot.kind !== "snapshot") {
      throw new Error("expected state snapshot");
    }
    stateCallbacks.onSnapshot(snapshot);
    await settleLane(handle);

    const pending: ((response: ListCommentThreadsResponse) => void)[] = [];
    const requestTimes: number[] = [];
    respondToListThreads = () => {
      requestTimes.push(Date.now());
      return new Promise<ListCommentThreadsResponse>((resolve) => {
        pending.push(resolve);
      });
    };
    render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={handle}>
          <StoreBackedSidebar artifactId={ARTIFACT_ID} />
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(requestTimes).toHaveLength(1));
    expect(requestTimes[0]).toBe(1_000);

    const laneUpdate = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      seq: 2,
      artifactUpserts: [],
      artifactTombstones: [],
      commentThreadUpserts: [
        stateBackedThread("deleted-thread", "Deleted lane thread", 1),
      ],
      commentThreadRemovals: [],
      epicMeta: null,
    });
    if (laneUpdate.kind !== "delta") {
      throw new Error("expected state delta");
    }
    act(() => stateCallbacks.onDelta(laneUpdate));
    await settleLane(handle);
    expect(await screen.findByText("Deleted lane thread")).not.toBeNull();

    const laneRemoval = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      seq: 3,
      artifactUpserts: [],
      artifactTombstones: [],
      commentThreadUpserts: [],
      commentThreadRemovals: [
        { artifactId: ARTIFACT_ID, threadId: "deleted-thread", revision: 2 },
      ],
      epicMeta: null,
    });
    if (laneRemoval.kind !== "delta") {
      throw new Error("expected state delta");
    }
    act(() => stateCallbacks.onDelta(laneRemoval));
    await settleLane(handle);
    expect(emptyPanel()).not.toBeNull();

    clock = 2_000;
    const droppedAt = Date.now();
    act(() => stateCallbacks.onConnectionStatus("closed", null, null, null));
    clock = 3_000;
    const oldPoll = {
      threads: [threadFixtureWith("deleted-thread", "Old poll resurrection")],
    };
    await act(async () => {
      pending[0](oldPoll);
      await Promise.resolve();
    });

    const query = queryClient
      .getQueryCache()
      .getAll()
      .find((entry) => entry.queryKey.includes("epic.listCommentThreads"));
    if (query === undefined) {
      throw new Error("comment-thread query was not cached");
    }
    await waitFor(() =>
      expect(query.state.data).toMatchObject({
        threads: oldPoll.threads,
        requestedAt: requestTimes[0],
      }),
    );
    expect(query.state.dataUpdatedAt).toBeGreaterThan(droppedAt);
    expect(listCommentThreadsCalls).toBe(1);
    expect(emptyPanel()).not.toBeNull();
    expect(screen.queryByText("Old poll resurrection")).toBeNull();

    clock = 4_000;
    const refetch = queryClient.refetchQueries({
      queryKey: query.queryKey,
      type: "active",
    });
    await waitFor(() => expect(requestTimes).toHaveLength(2));
    expect(requestTimes[1]).toBeGreaterThan(droppedAt);
    const freshPoll = {
      threads: [threadFixtureWith("new-poll", "New fallback poll")],
    };
    await act(async () => {
      pending[1](freshPoll);
      await refetch;
    });
    expect(await screen.findByText("New fallback poll")).not.toBeNull();
    expect(emptyPanel()).toBeNull();
    expect(listCommentThreadsCalls).toBe(2);
  });

  it("hides an acknowledged own delete after records drop even when its refetch fails", async () => {
    queryClient.setQueryDefaults(
      ["host", mockLocalHostEntry.hostId, "epic.listCommentThreads"],
      { retryDelay: 0 },
    );
    let clock = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const { handle, stateCallbacks } = openCommentRecordsLane();
    const sessionHandle = {
      ...handle,
      hostId: mockLocalHostEntry.hostId,
    };
    const snapshot = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      basis: "cold",
      position: 1,
      reconciledWithCloud: true,
      artifactRecords: [
        {
          kind: "spec",
          id: ARTIFACT_ID,
          folderName: "Artifact",
          title: "Artifact",
          createdAt: 1,
          updatedAt: 1,
          createdManually: true,
          parentId: null,
          revision: 1,
        },
      ],
      deletedArtifacts: [],
      commentThreads: [
        stateBackedThread("delete-target", "Target lane-only wording", 1),
        stateBackedThread("unrelated-lane", "Unrelated retained wording", 1),
      ],
      epicMeta: { revision: 1, meta: { title: "Epic", updatedAt: 1 } },
    });
    if (snapshot.kind !== "snapshot") {
      throw new Error("expected state snapshot");
    }
    stateCallbacks.onSnapshot(snapshot);
    await settleLane(handle);

    respondToListThreads = () => ({
      threads: [threadFixtureWith("delete-target", "Older unary target")],
    });
    const mounted = render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={sessionHandle}>
          <StoreBackedSidebar artifactId={ARTIFACT_ID} />
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Target lane-only wording")).not.toBeNull();
    expect(screen.getByText("Unrelated retained wording")).not.toBeNull();
    await waitFor(() => expect(listCommentThreadsCalls).toBe(1));
    const pollQuery = queryClient
      .getQueryCache()
      .getAll()
      .find((entry) => entry.queryKey.includes("epic.listCommentThreads"));
    if (pollQuery === undefined) {
      throw new Error("comment-thread query was not cached");
    }
    await waitFor(() =>
      expect(pollQuery.state.data).toMatchObject({
        threads: [threadFixtureWith("delete-target", "Older unary target")],
        requestedAt: 1_000,
      }),
    );

    clock = 2_000;
    act(() => stateCallbacks.onConnectionStatus("closed", null, null, null));
    await settleLane(handle);
    expect(handle.store.getState().recordsTransportStatus).toBe("closed");
    respondToListThreads = unavailableHost;
    fireEvent.click(
      screen.getByRole("button", { name: /Target lane-only wording/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete thread" }));

    await waitFor(() => expect(deleteCommentThreadCalls).toBe(1));
    await waitFor(() => expect(listReadDeleteCounts).toContain(1));
    await waitFor(() => {
      expect(pollQuery.state).toMatchObject({
        status: "error",
        fetchStatus: "idle",
        fetchFailureCount: 2,
      });
    });
    expect(deletedThreadIds).toEqual(["delete-target"]);
    expect(pollQuery.state.data).toMatchObject({
      threads: [],
      requestedAt: 1_000,
    });

    expect(screen.queryByText("Target lane-only wording")).toBeNull();
    expect(screen.getByText("Unrelated retained wording")).not.toBeNull();

    mounted.unmount();
    queryClient.removeQueries({ queryKey: pollQuery.queryKey, exact: true });
    const readsBeforeReopen = listCommentThreadsCalls;
    const reopened = render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={sessionHandle}>
          <>
            <StoreBackedSidebar artifactId={ARTIFACT_ID} />
            <LaneDropTimestampProbe />
          </>
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );
    const reopenedQuery = queryClient
      .getQueryCache()
      .getAll()
      .find((entry) => entry.queryKey.includes("epic.listCommentThreads"));
    if (reopenedQuery === undefined) {
      throw new Error("reopened comment-thread query was not cached");
    }
    await waitFor(() => {
      expect(listCommentThreadsCalls).toBeGreaterThan(readsBeforeReopen);
      expect(reopenedQuery.state).toMatchObject({
        status: "error",
        fetchStatus: "idle",
        fetchFailureCount: 2,
      });
    });
    expect(screen.queryByText("Target lane-only wording")).toBeNull();
    expect(screen.getByText("Unrelated retained wording")).not.toBeNull();

    const dropTimestamp = screen
      .getByTestId("records-lane-drop")
      .getAttribute("data-dropped-at");
    if (dropTimestamp === null || dropTimestamp === "live") {
      throw new Error("expected the records lane to have a drop timestamp");
    }
    expect(dropTimestamp).toBe("2000");
    const fallbackRequestedAt = Number(dropTimestamp) + 1;
    clock = fallbackRequestedAt;
    const successfulFallback = {
      threads: [
        threadFixtureWith("delete-target", "Older unary target"),
        threadFixtureWith("unrelated-lane", "Unrelated fallback wording"),
      ],
    };
    respondToListThreads = () => successfulFallback;
    await act(async () => {
      await queryClient.refetchQueries({
        queryKey: reopenedQuery.queryKey,
        exact: true,
        type: "active",
      });
    });

    expect(reopenedQuery.state.data).toMatchObject({
      threads: [
        threadFixtureWith("unrelated-lane", "Unrelated fallback wording"),
      ],
      requestedAt: fallbackRequestedAt,
    });
    expect(screen.queryByText("Target lane-only wording")).toBeNull();
    expect(screen.queryByText("Older unary target")).toBeNull();
    expect(
      await screen.findByText("Unrelated fallback wording"),
    ).not.toBeNull();
    expect(screen.queryByText("Unrelated retained wording")).toBeNull();
    reopened.unmount();
  });

  it("keeps a unary delete masked when an unread lane later accepts the old row, until replacement", async () => {
    const clock = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const { handle, statusCallbacks, stateCallbacks } =
      openCommentRecordsLane();
    const sessionHandle = {
      ...handle,
      hostId: mockLocalHostEntry.hostId,
    };
    respondToListThreads = () => ({
      threads: [threadFixtureWith("unread-delete", "Unary-only deleted row")],
    });
    render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={sessionHandle}>
          <StoreBackedSidebar artifactId={ARTIFACT_ID} />
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Unary-only deleted row")).not.toBeNull();
    await waitFor(() => expect(listCommentThreadsCalls).toBe(1));
    expect(
      Object.hasOwn(
        handle.store.getState().commentThreads.byArtifactId,
        ARTIFACT_ID,
      ),
    ).toBe(false);

    fireEvent.click(
      screen.getByRole("button", { name: /Unary-only deleted row/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete thread" }));
    await waitFor(() => expect(deleteCommentThreadCalls).toBe(1));
    await waitFor(() => expect(listReadDeleteCounts).toContain(1));
    expect(screen.queryByText("Unary-only deleted row")).toBeNull();
    expect(
      Object.hasOwn(
        handle.store.getState().commentThreads.byArtifactId,
        ARTIFACT_ID,
      ),
    ).toBe(false);

    const coldSnapshot = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      basis: "cold",
      position: 1,
      reconciledWithCloud: true,
      artifactRecords: [
        {
          kind: "spec",
          id: ARTIFACT_ID,
          folderName: "Artifact",
          title: "Artifact",
          createdAt: 1,
          updatedAt: 1,
          createdManually: true,
          parentId: null,
          revision: 1,
        },
      ],
      deletedArtifacts: [],
      commentThreads: [],
      epicMeta: { revision: 1, meta: { title: "Epic", updatedAt: 1 } },
    });
    if (coldSnapshot.kind !== "snapshot") {
      throw new Error("expected cold state snapshot");
    }
    stateCallbacks.onSnapshot(coldSnapshot);
    await settleLane(handle);
    expect(
      Object.hasOwn(
        handle.store.getState().commentThreads.byArtifactId,
        ARTIFACT_ID,
      ),
    ).toBe(false);

    const delayedOldRow = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      seq: 2,
      artifactUpserts: [],
      artifactTombstones: [],
      commentThreadUpserts: [
        stateBackedThread("unread-delete", "Delayed old lane row", 1),
      ],
      commentThreadRemovals: [],
      epicMeta: null,
    });
    if (delayedOldRow.kind !== "delta") {
      throw new Error("expected delayed comment delta");
    }
    act(() => stateCallbacks.onDelta(delayedOldRow));
    await settleLane(handle);
    expect(screen.queryByText("Delayed old lane row")).toBeNull();

    const replacementStatus = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch-2",
      securityEpoch: 2,
      permissionRole: "editor",
      cloudSyncStatus: "connected",
      dirty: false,
      migration: null,
      deletion: { state: "none" },
    });
    if (replacementStatus.kind !== "snapshot") {
      throw new Error("expected replacement status snapshot");
    }
    statusCallbacks.onSnapshot(replacementStatus, true);
    const replacement = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch-2",
      basis: "authorityEpochChanged",
      position: 1,
      reconciledWithCloud: true,
      artifactRecords: [
        {
          kind: "spec",
          id: ARTIFACT_ID,
          folderName: "Artifact",
          title: "Artifact",
          createdAt: 1,
          updatedAt: 2,
          createdManually: true,
          parentId: null,
          revision: 2,
        },
      ],
      deletedArtifacts: [],
      commentThreads: [
        stateBackedThread("unread-delete", "Replacement lane row", 1),
      ],
      epicMeta: { revision: 1, meta: { title: "Epic", updatedAt: 2 } },
    });
    if (replacement.kind !== "snapshot") {
      throw new Error("expected replacement state snapshot");
    }
    stateCallbacks.onSnapshot(replacement);
    await settleLane(handle);
    expect(await screen.findByText("Replacement lane row")).not.toBeNull();
  });

  it("keeps an unseen deleted unary row masked across another artifact's update and a delayed lane upsert", async () => {
    let clock = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const { handle, stateCallbacks } = openCommentRecordsLane();
    const sessionHandle = {
      ...handle,
      hostId: mockLocalHostEntry.hostId,
    };
    const snapshot = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      basis: "cold",
      position: 1,
      reconciledWithCloud: true,
      artifactRecords: [
        {
          kind: "spec",
          id: ARTIFACT_ID,
          folderName: "Artifact",
          title: "Artifact",
          createdAt: 1,
          updatedAt: 1,
          createdManually: true,
          parentId: null,
          revision: 1,
        },
        {
          kind: "spec",
          id: SECOND_ARTIFACT_ID,
          folderName: "Second artifact",
          title: "Second artifact",
          createdAt: 1,
          updatedAt: 1,
          createdManually: true,
          parentId: null,
          revision: 1,
        },
      ],
      deletedArtifacts: [],
      commentThreads: [
        stateBackedThread("known-lane-row", "Known lane row A", 1),
      ],
      epicMeta: { revision: 1, meta: { title: "Epic", updatedAt: 1 } },
    });
    if (snapshot.kind !== "snapshot") {
      throw new Error("expected state snapshot");
    }
    stateCallbacks.onSnapshot(snapshot);
    await settleLane(handle);

    respondToListThreads = () => ({ threads: [] });
    render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={sessionHandle}>
          <StoreBackedSidebar artifactId={ARTIFACT_ID} />
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Known lane row A")).not.toBeNull();
    await waitFor(() => expect(listCommentThreadsCalls).toBe(1));

    clock = 2_000;
    act(() => stateCallbacks.onConnectionStatus("closed", null, null, null));
    await settleLane(handle);
    const droppedAt = clock;
    clock = 3_000;
    const postDropUnary = {
      threads: [threadFixtureWith("unseen-delete", "Post-drop unary B")],
    };
    respondToListThreads = () => postDropUnary;
    const query = queryClient
      .getQueryCache()
      .getAll()
      .find((entry) => entry.queryKey.includes("epic.listCommentThreads"));
    if (query === undefined) {
      throw new Error("comment-thread query was not cached");
    }
    await act(async () => {
      await queryClient.refetchQueries({
        queryKey: query.queryKey,
        exact: true,
        type: "active",
      });
    });
    expect(await screen.findByText("Post-drop unary B")).not.toBeNull();
    expect(screen.queryByText("Known lane row A")).toBeNull();
    expect(query.state.data).toMatchObject({
      threads: postDropUnary.threads,
      requestedAt: clock,
    });
    expect(clock).toBeGreaterThan(droppedAt);

    fireEvent.click(screen.getByRole("button", { name: /Post-drop unary B/ }));
    fireEvent.click(screen.getByRole("button", { name: "Delete thread" }));
    await waitFor(() => expect(deleteCommentThreadCalls).toBe(1));
    await waitFor(() =>
      expect(query.state.data).toMatchObject({ threads: [] }),
    );
    expect(screen.queryByText("Post-drop unary B")).toBeNull();

    act(() => stateCallbacks.onConnectionStatus("open", null, null, null));
    const otherArtifactChanged = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      seq: 2,
      artifactUpserts: [],
      artifactTombstones: [],
      commentThreadUpserts: [
        {
          ...stateBackedThread("other-artifact-row", "Other artifact row", 1),
          artifactId: SECOND_ARTIFACT_ID,
        },
      ],
      commentThreadRemovals: [],
      epicMeta: null,
    });
    if (otherArtifactChanged.kind !== "delta") {
      throw new Error("expected state delta");
    }
    act(() => stateCallbacks.onDelta(otherArtifactChanged));
    await settleLane(handle);
    expect(
      handle.store
        .getState()
        .commentThreads.byArtifactId[ARTIFACT_ID]?.map(
          (thread) => thread.threadId,
        ),
    ).toEqual(["known-lane-row"]);
    expect(
      handle.store
        .getState()
        .commentThreads.byArtifactId[SECOND_ARTIFACT_ID]?.map(
          (thread) => thread.threadId,
        ),
    ).toEqual(["other-artifact-row"]);
    expect(await screen.findByText("Known lane row A")).not.toBeNull();

    const delayedB = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      seq: 3,
      artifactUpserts: [],
      artifactTombstones: [],
      commentThreadUpserts: [
        stateBackedThread("unseen-delete", "Delayed lane row B", 1),
      ],
      commentThreadRemovals: [],
      epicMeta: null,
    });
    if (delayedB.kind !== "delta") {
      throw new Error("expected state delta");
    }
    act(() => stateCallbacks.onDelta(delayedB));
    await settleLane(handle);
    expect(
      handle.store
        .getState()
        .commentThreads.byArtifactId[ARTIFACT_ID]?.map(
          (thread) => thread.threadId,
        ),
    ).toEqual(["known-lane-row"]);
    expect(screen.queryByText("Delayed lane row B")).toBeNull();
    expect(await screen.findByText("Known lane row A")).not.toBeNull();
  });

  it("settles a held delete against its original binding after same-host replacement", async () => {
    const { handle, statusCallbacks, stateCallbacks } =
      openCommentRecordsLane();
    const sessionHandle = {
      ...handle,
      hostId: mockLocalHostEntry.hostId,
    };
    const initialSnapshot = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch",
      basis: "cold",
      position: 1,
      reconciledWithCloud: true,
      artifactRecords: [
        {
          kind: "spec",
          id: ARTIFACT_ID,
          folderName: "Artifact",
          title: "Artifact",
          createdAt: 1,
          updatedAt: 1,
          createdManually: true,
          parentId: null,
          revision: 1,
        },
      ],
      deletedArtifacts: [],
      commentThreads: [
        stateBackedThread("binding-delete", "Original binding row", 1),
      ],
      epicMeta: { revision: 1, meta: { title: "Epic", updatedAt: 1 } },
    });
    if (initialSnapshot.kind !== "snapshot") {
      throw new Error("expected initial state snapshot");
    }
    stateCallbacks.onSnapshot(initialSnapshot);
    await settleLane(handle);

    respondToListThreads = () =>
      listCommentThreadsCalls === 1
        ? {
            threads: [
              threadFixtureWith("binding-delete", "Original unary row"),
            ],
          }
        : {
            threads: [
              threadFixtureWith("binding-delete", "New binding unary row"),
            ],
          };
    render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext.Provider value={sessionHandle}>
          <StoreBackedSidebar artifactId={ARTIFACT_ID} />
        </EpicSessionContext.Provider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Original binding row")).not.toBeNull();
    await waitFor(() => expect(listCommentThreadsCalls).toBe(1));
    const originalQuery = queryClient
      .getQueryCache()
      .getAll()
      .find((entry) => entry.queryKey.includes("epic.listCommentThreads"));
    if (originalQuery === undefined) {
      throw new Error("original comment-thread query was not cached");
    }
    await waitFor(() =>
      expect(originalQuery.state.data).toMatchObject({
        threads: [threadFixtureWith("binding-delete", "Original unary row")],
      }),
    );

    const heldDelete: {
      resolve: ((value: { readonly ok: true }) => void) | null;
    } = { resolve: null };
    respondToDeleteCommentThread = () =>
      new Promise((resolve) => {
        heldDelete.resolve = resolve;
      });
    fireEvent.click(
      screen.getByRole("button", { name: /Original binding row/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete thread" }));
    await waitFor(() => expect(deleteCommentThreadCalls).toBe(1));
    const resolveDelete = heldDelete.resolve;
    if (resolveDelete === null) {
      throw new Error("delete RPC did not hold its reply");
    }

    const replacementStatus = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch-2",
      securityEpoch: 2,
      permissionRole: "editor",
      cloudSyncStatus: "connected",
      dirty: false,
      migration: null,
      deletion: { state: "none" },
    });
    if (replacementStatus.kind !== "snapshot") {
      throw new Error("expected replacement status snapshot");
    }
    act(() => statusCallbacks.onSnapshot(replacementStatus, true));
    const replacement = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: "comments-epoch-2",
      basis: "authorityEpochChanged",
      position: 1,
      reconciledWithCloud: true,
      artifactRecords: [
        {
          kind: "spec",
          id: ARTIFACT_ID,
          folderName: "Artifact",
          title: "Artifact",
          createdAt: 1,
          updatedAt: 2,
          createdManually: true,
          parentId: null,
          revision: 2,
        },
      ],
      deletedArtifacts: [],
      commentThreads: [
        stateBackedThread("binding-delete", "New binding lane row", 1),
      ],
      epicMeta: { revision: 1, meta: { title: "Epic", updatedAt: 2 } },
    });
    if (replacement.kind !== "snapshot") {
      throw new Error("expected replacement state snapshot");
    }
    act(() => stateCallbacks.onSnapshot(replacement));
    await settleLane(handle);
    expect(await screen.findByText("New binding lane row")).not.toBeNull();
    await waitFor(() => expect(listCommentThreadsCalls).toBe(2));

    const replacementQuery = queryClient
      .getQueryCache()
      .getAll()
      .find(
        (entry) =>
          entry !== originalQuery &&
          entry.queryKey.includes("epic.listCommentThreads"),
      );
    if (replacementQuery === undefined) {
      throw new Error("replacement comment-thread query was not cached");
    }
    expect(replacementQuery.queryKey).not.toEqual(originalQuery.queryKey);
    await waitFor(() =>
      expect(replacementQuery.state.data).toMatchObject({
        threads: [threadFixtureWith("binding-delete", "New binding unary row")],
      }),
    );
    expect(replacementQuery.isActive()).toBe(true);

    await act(async () => {
      resolveDelete({ ok: true });
      await waitFor(() =>
        expect(originalQuery.state.data).toMatchObject({ threads: [] }),
      );
    });
    expect(replacementQuery.state.data).toMatchObject({
      threads: [threadFixtureWith("binding-delete", "New binding unary row")],
    });
    expect(
      handle.store
        .getState()
        .commentThreads.byArtifactId[ARTIFACT_ID]?.map(
          (thread) => thread.data.quotedText,
        ),
    ).toEqual(["New binding lane row"]);
    expect(await screen.findByText("New binding lane row")).not.toBeNull();
    expect(screen.queryByText("Original binding row")).toBeNull();
  });
});

// Queried by role, which is also the assertion that the correction is
// announced: it is the only `status` region the sidebar renders. The empty and
// loading panels below stay on `data-slot` deliberately — neither is a live
// region, and giving static content a `status` role to make it queryable would
// announce "No open comments" as if something had just changed.
function unavailablePanel(): Element | null {
  return screen.queryByRole("status");
}

function emptyPanel(): Element | null {
  return document.querySelector('[data-slot="comment-sidebar-empty"]');
}

function loadingPanel(): Element | null {
  return document.querySelector('[data-slot="comment-sidebar-loading"]');
}

// The query client keeps production defaults (one retry, ~1s backoff), so an
// error verdict needs more than the 1s `waitFor` default.
const ERROR_SETTLE_TIMEOUT_MS = 8_000;

function queryStatuses(): ReadonlyArray<string> {
  return queryClient
    .getQueryCache()
    .getAll()
    .map((query) => query.state.status);
}

describe("<CommentSidebar /> read failures", () => {
  it("includes the Windows/Linux comment shortcut in the empty-state guidance", async () => {
    setMobileApp(false);
    renderSidebar(defaultEpicHandle, null);

    expect(
      await screen.findByText(
        `No open comments. Select text in the editor and click 💬 to start a thread (${formatChordForDisplay("mod+alt+m")}).`,
      ),
    ).not.toBeNull();
  });

  it("keeps the spinner visible for an enabled cold query that is actively fetching", async () => {
    let resolveResponse = (_response: ListCommentThreadsResponse): void => {
      throw new Error("missing pending response");
    };
    respondToListThreads = () =>
      new Promise<ListCommentThreadsResponse>((resolve) => {
        resolveResponse = resolve;
      });

    renderSidebar(defaultEpicHandle, null);

    await waitFor(() => {
      expect(loadingPanel()).not.toBeNull();
    });
    expect(unavailablePanel()).toBeNull();
    expect(emptyPanel()).toBeNull();

    await act(async () => {
      resolveResponse({ threads: [] });
      // Flush the query promise's resolution INSIDE `act`, so the state update
      // it triggers is covered rather than firing after act has exited (which
      // React reports as an un-acted update). Also what makes this arrow
      // genuinely async - `require-await` correctly rejected it without this.
      await Promise.resolve();
    });
    expect(await screen.findByText(/No open comments/)).not.toBeNull();
  });

  it("says comments could not be loaded when the cold query is disabled without a host client", async () => {
    hostClientRef.current = null;

    renderSidebar(defaultEpicHandle, null);

    expect(
      await screen.findByText("Comments couldn't be loaded."),
    ).not.toBeNull();
    expect(screen.queryByText(/No open comments/)).toBeNull();
    expect(screen.queryByText(/No comments on this artifact yet/)).toBeNull();
    expect(emptyPanel()).toBeNull();
    expect(unavailablePanel()).not.toBeNull();
  });

  it("says comments could not be LOADED - never that there are none - when the cold read fails", async () => {
    respondToListThreads = unavailableHost;

    renderSidebar(defaultEpicHandle, null);

    expect(
      await screen.findByText(
        "Comments couldn't be loaded.",
        {},
        { timeout: ERROR_SETTLE_TIMEOUT_MS },
      ),
    ).not.toBeNull();
    // The regression this pins: a user with live threads being told, in the
    // same window the host treats as a normal reconnect, that they have none.
    expect(screen.queryByText(/No open comments/)).toBeNull();
    expect(screen.queryByText(/No comments on this artifact yet/)).toBeNull();
    expect(emptyPanel()).toBeNull();
    const panel = unavailablePanel();
    expect(panel).not.toBeNull();
    // Announced once the reader finishes, not by interrupting.
    expect(panel?.getAttribute("aria-live")).toBe("polite");
  });

  it("still renders the empty state when the read SUCCEEDS with no threads", async () => {
    respondToListThreads = () => ({ threads: [] });

    renderSidebar(defaultEpicHandle, null);

    expect(await screen.findByText(/No open comments/)).not.toBeNull();
    expect(unavailablePanel()).toBeNull();
    expect(emptyPanel()).not.toBeNull();
  });

  it("shows the empty-state hint without offering to discard a floating draft", async () => {
    const bodyDoc = new Doc();
    const draft = {
      draftId: "dirty-draft",
      tileId: "tile-1",
      artifactId: ARTIFACT_ID,
      bodyDoc,
      composer: {
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Unsaved comment" }],
            },
          ],
        },
        dirty: true,
        pending: false,
      },
      from: 0,
      to: 1,
      quotedText: "selected text",
    };
    try {
      useCommentThreadsStore.getState().setDraft(EPIC_ID, draft);
      renderSidebar(defaultEpicHandle, []);
      await screen.findByText(/No open comments. Select text in the editor/);
      expect(screen.queryByRole("button", { name: "Got it" })).toBeNull();

      expect(
        useCommentThreadsStore.getState().draftByEpicId[EPIC_ID]?.composer
          ?.content,
      ).toEqual(draft.composer.content);
    } finally {
      bodyDoc.destroy();
    }
  });

  it("keeps the last successful threads on screen when a REFETCH fails", async () => {
    respondToListThreads = () => ({ threads: [threadFixture()] });

    renderSidebar(defaultEpicHandle, null);
    expect(await screen.findByText(QUOTED_TEXT)).not.toBeNull();

    respondToListThreads = unavailableHost;
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    // Non-vacuous: the query really is in the error state - it just still
    // holds data, which is what separates this from the cold read above.
    await waitFor(
      () => {
        expect(queryStatuses()).toContain("error");
      },
      { timeout: ERROR_SETTLE_TIMEOUT_MS },
    );
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .every((query) => query.state.data !== undefined),
    ).toBe(true);

    expect(unavailablePanel()).toBeNull();
    expect(screen.getByText(QUOTED_TEXT)).not.toBeNull();
  });
});

describe("<CommentSidebar /> local durability honesty", () => {
  let epicHandle: OpenEpicStoreHandle | null = null;
  let listThreadsCalls = 0;

  beforeEach(() => {
    listThreadsCalls = 0;
    respondToListThreads = () => {
      listThreadsCalls += 1;
      return { threads: [threadFixture()] };
    };
    epicHandle = openStoreForTest({
      epicId: EPIC_ID,
      userId: "user-1",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
  });

  afterEach(() => {
    epicHandle?.dispose();
    epicHandle = null;
  });

  it("loads local-home comments through the enabled query path", async () => {
    if (epicHandle === null) {
      throw new Error("expected open epic handle");
    }
    // Real open-epic store slot the sidebar reads via useEpicDurabilityStatus.
    epicHandle.store.setState({ durabilityStatus: "local" });

    renderSidebar(epicHandle, null);

    expect(await screen.findByText(QUOTED_TEXT)).not.toBeNull();
    expect(listThreadsCalls).toBeGreaterThan(0);
    // A local home has a usable provider, so the former cloud-room gate must
    // stay absent and the sidebar must not show an unavailable panel.
    expect(
      screen.queryByText("Comments need a cloud room, and this epic has none."),
    ).toBeNull();
    expect(
      screen.queryByText("Comments are temporarily unavailable."),
    ).toBeNull();
    expect(unavailablePanel()).toBeNull();
    expect(queryStatuses()).not.toContain("error");
  });

  it("still loads threads for a non-local epic through the real query path", async () => {
    if (epicHandle === null) {
      throw new Error("expected open epic handle");
    }
    epicHandle.store.setState({ durabilityStatus: null });

    renderSidebar(epicHandle, null);

    expect(await screen.findByText(QUOTED_TEXT)).not.toBeNull();
    expect(listThreadsCalls).toBeGreaterThan(0);
    expect(
      screen.queryByText("Comments need a cloud room, and this epic has none."),
    ).toBeNull();
  });

  it("withholds a cloud-backed room - and its poll - from a session without a cloud verdict", async () => {
    // A cloud-homed epic stays mounted after `signed-in` -> `unverified`. The
    // structural gate still says the room exists, but the poll and every
    // write would ride the local-host context, which carries no renderer
    // verdict. The gate closes on the verdict and the poll never fires.
    if (epicHandle === null) {
      throw new Error("expected open epic handle");
    }
    epicHandle.store.setState({ durabilityStatus: "cloud" });
    useAuthStore
      .getState()
      .setUnverifiedSession(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
      );

    renderSidebar(epicHandle, null);

    expect(
      await screen.findByText("Comments need a verified sign-in."),
    ).not.toBeNull();
    expect(unavailablePanel()).not.toBeNull();
    // A settled tick: a poll that WAS going to fire has fired by now.
    await act(async () => {
      await Promise.resolve();
    });
    expect(listThreadsCalls).toBe(0);
    expect(screen.queryByText(QUOTED_TEXT)).toBeNull();
  });

  it("keeps a local-homed room readable without a cloud verdict", async () => {
    // The exemption: the room is on this disk, and the lane serving it needs
    // no verdict - the same rule the rename gates apply.
    if (epicHandle === null) {
      throw new Error("expected open epic handle");
    }
    epicHandle.store.setState({ durabilityStatus: "local" });
    useAuthStore
      .getState()
      .setUnverifiedSession(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
      );

    renderSidebar(epicHandle, null);

    expect(await screen.findByText(QUOTED_TEXT)).not.toBeNull();
    expect(listThreadsCalls).toBeGreaterThan(0);
    expect(unavailablePanel()).toBeNull();
  });

  it("keeps comments gated while promotion is in flight", async () => {
    if (epicHandle === null) {
      throw new Error("expected open epic handle");
    }
    // The reserved-but-pre-cutover state: promotion is recorded and the upload
    // is in flight, so the selector marks the room as temporarily unusable.
    epicHandle.store.setState({
      durabilityStatus: "promoting",
      durabilityPromotionState: "active",
    });

    renderSidebar(epicHandle, null);

    expect(
      await screen.findByText("Comments are temporarily unavailable."),
    ).not.toBeNull();
    // The copy states the condition rather than predicting cloud sync.
    expect(
      screen.getByText("This task is still uploading to the cloud."),
    ).not.toBeNull();
    // The defect was a generic failure standing in for a known boundary.
    expect(screen.queryByText("Comments couldn't be loaded.")).toBeNull();
    // Arrangement fidelity: the RPC was never issued, so this is the known
    // promotion boundary rather than a generic read failure.
    expect(listThreadsCalls).toBe(0);
    expect(queryStatuses()).not.toContain("error");
  });

  it("keeps the uploading copy through a reconnect reset of promoting status", async () => {
    if (epicHandle === null) {
      throw new Error("expected open epic handle");
    }
    epicHandle.store.setState({
      durabilityStatus: "promoting",
      durabilityPauseReason: null,
      durabilityPromotionState: "active",
    });

    renderSidebar(epicHandle, null);
    expect(
      await screen.findByText("This task is still uploading to the cloud."),
    ).not.toBeNull();

    act(() => {
      epicHandle?.store.setState({
        durabilityStatus: null,
        durabilityPauseReason: null,
        durabilityPromotionState: null,
        durabilityLegsNegotiated: false,
        retainedDurabilityStatus: "promoting",
        retainedDurabilityPauseReason: null,
      });
    });

    expect(
      await screen.findByText("This task is still uploading to the cloud."),
    ).not.toBeNull();
    expect(
      screen.queryByText("This epic's cloud room is no longer available."),
    ).toBeNull();
    expect(listThreadsCalls).toBe(0);
  });

  it("uses closed recovery copy for a cloud-deleted orphaned room", async () => {
    if (epicHandle === null) {
      throw new Error("expected open epic handle");
    }
    epicHandle.store.setState({
      durabilityStatus: "paused",
      durabilityPauseReason: "orphaned-local-edits-after-cloud-delete",
      durabilityLegsNegotiated: true,
    });

    renderSidebar(epicHandle, null);

    expect(await screen.findByText("Comments are unavailable.")).not.toBeNull();
    expect(
      screen.getByText(
        "This task's cloud room was deleted. Export or recover the preserved local edits manually.",
      ),
    ).not.toBeNull();
    expect(
      screen.queryByText("Comments are temporarily unavailable."),
    ).toBeNull();
    expect(listThreadsCalls).toBe(0);
  });

  it("shows checking copy when durability status is negotiated without a statement", async () => {
    if (epicHandle === null) {
      throw new Error("expected open epic handle");
    }
    epicHandle.store.setState({
      durabilityStatus: null,
      durabilityPauseReason: null,
      retainedDurabilityStatus: null,
      retainedDurabilityPauseReason: null,
      // `@1.6` legs imply the earlier `@1.4` status capability. This is a
      // manually seeded pre-status window, so preserve both negotiated facts
      // the real `open` transition publishes together.
      durabilityLegsNegotiated: true,
      durabilityStatusNegotiated: true,
    });

    renderSidebar(epicHandle, null);

    expect(await screen.findByText("Comments are unavailable.")).not.toBeNull();
    expect(
      screen.getByText("This task's comment room is still being checked."),
    ).not.toBeNull();
    expect(
      screen.queryByText("This task is still uploading to the cloud."),
    ).toBeNull();
    expect(listThreadsCalls).toBe(0);
  });
});

// D15. The sidebar sits outside every `<TabHostProvider>`, so before this it
// read the app-wide client - and during an A->B re-point the A-backed Epic kept
// rendering while that client already answered B, sending
// `epic.listCommentThreads` to the wrong machine and caching the answer under
// B's key. Both clients below are live; only the one passed as a prop may be
// reached.
describe("<CommentSidebar /> host scope", () => {
  it("reads threads on the PASSED client and keys the cache under ITS host", async () => {
    respondToListThreads = () => ({ threads: [threadFixture()] });

    render(
      <QueryClientProvider client={queryClient}>
        <CommentSidebarWithRealAvailability
          epicId={EPIC_ID}
          hostClient={hostClientRef.current}
          artifactType="spec"
          artifactId={ARTIFACT_ID}
          laneThreads={null}
          laneDroppedAt={null}
          anchorPositions={{ positions: new Map() }}
          anchorsRead
          currentUserId="user-1"
          canModerate={false}
          onActivateThread={() => undefined}
        />
      </QueryClientProvider>,
    );

    // The session host answered...
    expect(await screen.findByText(QUOTED_TEXT)).not.toBeNull();
    // ...and the other host - live, and one prop away from being asked - did
    // not. Asserting the miss as well as the hit is what makes this arm fail
    // when the read goes ambient again rather than merely when it breaks.
    expect(otherHostListCalls).toBe(0);
    expect(otherHostClientRef.current?.getActiveHostId()).toBe(
      mockRemoteHostEntry.hostId,
    );

    const keys = queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain(mockLocalHostEntry.hostId);
    expect(keys[0]).not.toContain(mockRemoteHostEntry.hostId);
  });
});

/** The task holds one bot, so Send to names it. */
function holdHelperBot(handle: OpenEpicStoreHandle): void {
  handleHostIds.set(handle, mockLocalHostEntry.hostId);
  act(() => {
    handle.store.setState({
      chats: {
        allIds: ["bot-1"],
        byId: {
          "bot-1": chatProjection("bot-1", {
            chatKind: "bot",
            title: "Helper",
          }),
        },
      },
    });
  });
}

const CHOOSE_WHO = { name: "Choose who to send to" };

function shareableThreads(threads: readonly CommentThreadWire[]) {
  return threadList("html", threads, () => undefined);
}

function threadList(
  artifactType: CommentSidebarProps["artifactType"],
  threads: readonly CommentThreadWire[] | null,
  onActivateThread: (threadId: string) => void,
) {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={defaultEpicHandle}>
        <EpicViewTabContext value="tab-1">
          <CommentSidebarWithRealAvailability
            epicId={EPIC_ID}
            hostClient={hostClientRef.current}
            artifactType={artifactType}
            artifactId={ARTIFACT_ID}
            laneThreads={threads}
            laneDroppedAt={null}
            anchorPositions={{ positions: new Map() }}
            anchorsRead
            currentUserId="user-2"
            canModerate={false}
            onActivateThread={onActivateThread}
          />
        </EpicViewTabContext>
      </EpicSessionContext>
    </QueryClientProvider>
  );
}

it("quotes the saved HTML discussion as it was when the list opened", async () => {
  holdHelperBot(defaultEpicHandle);
  const thread = threadFixture();
  const comments = ["Looks cluttered", "Group the controls"].map(
    (text, index) => ({
      ...thread.comments[0],
      commentId: String(index),
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
    }),
  );
  const view = render(shareableThreads([{ ...thread, comments }]));
  fireEvent.click(await screen.findByText(QUOTED_TEXT));
  expect(
    screen.getByRole("button", { name: /^Send to\s*Helper$/ }),
  ).toBeTruthy();
  fireEvent.pointerDown(screen.getByRole("button", CHOOSE_WHO), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
  view.rerender(
    shareableThreads([{ ...thread, comments: comments.slice(0, 1) }]),
  );
  expect(screen.queryByText("Group the controls")).toBeNull();
  fireEvent.click(await screen.findByRole("menuitem", { name: "New bot" }));
  expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
    epicId: EPIC_ID,
    tabId: "tab-1",
  });
  const draft =
    useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
  expect(draft?.content).toMatchObject({
    content: [
      {
        type: "sourcedQuote",
        attrs: { sourceType: "html", sourceId: ARTIFACT_ID },
        content: [
          `Comments on ${QUOTED_TEXT}`,
          "someone: Looks cluttered",
          "someone: Group the controls",
          "Thread: .comments/thread-1.md",
        ].map((text) => ({ content: [{ text }] })),
      },
      {
        type: "paragraph",
        content: [
          { type: "mention", attrs: { artifactId: ARTIFACT_ID } },
          { type: "text", text: " " },
        ],
      },
    ],
  });
});

it("selects only visible threads and appends the checked discussions together with one citation", async () => {
  holdHelperBot(defaultEpicHandle);
  render(
    shareableThreads([
      threadFixtureWith("a", "Header"),
      threadFixtureWith("b", "Navigation"),
      { ...threadFixtureWith("c", "Footer"), resolved: true },
    ]),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Select all" }));
  expect(
    screen.getByRole("button", { name: /^Send 2 to\s*Helper$/ }),
  ).toBeTruthy();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "All" }), {
    button: 0,
    ctrlKey: false,
  });
  expect(screen.getAllByRole("checkbox", { checked: false })).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Select all" }));
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Select thread: Navigation" }),
  );
  fireEvent.pointerDown(screen.getByRole("button", CHOOSE_WHO), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
  fireEvent.click(await screen.findByRole("menuitem", { name: "New bot" }));
  const draft =
    useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
  expect(draft?.content?.content).toMatchObject([
    { type: "sourcedQuote" },
    {
      type: "paragraph",
      content: [
        { type: "mention", attrs: { artifactId: ARTIFACT_ID } },
        { type: "text", text: " " },
      ],
    },
  ]);
  const quote = JSON.stringify(draft?.content?.content?.[0]);
  expect(quote).toContain(".comments/a.md");
  expect(quote).toContain(".comments/c.md");
  expect(quote).not.toContain(".comments/b.md");
  expect(screen.getAllByRole("checkbox", { checked: false })).toHaveLength(3);
});

// The list RPC is the released floor - every host serves it - and the state
// lane is the newer, pushed source that only lane-serving hosts also answer.
// These pin `resolveArtifactCommentThreads` (`use-lane-comment-threads.ts`) as
// wired into the sidebar: which source wins, and that a missing lane key is
// UNKNOWN, never "zero comments".
describe("<CommentSidebar /> state-lane threads", () => {
  it("renders the lane's thread over the poll's when both answer", async () => {
    respondToListThreads = () => ({
      threads: [threadFixtureWith("poll-thread", "the poll's answer")],
    });

    renderSidebar(defaultEpicHandle, [
      threadFixtureWith("lane-thread", "the lane's answer"),
    ]);

    expect(await screen.findByText("the lane's answer")).not.toBeNull();
    expect(screen.queryByText("the poll's answer")).toBeNull();
  });

  it("renders the poll's thread when the lane has said nothing - the ordinary case on a poll-only host", async () => {
    respondToListThreads = () => ({ threads: [threadFixture()] });

    renderSidebar(defaultEpicHandle, null);

    expect(await screen.findByText(QUOTED_TEXT)).not.toBeNull();
  });

  it("does not render the empty state off a missing lane key while the poll is still in flight", async () => {
    let resolveResponse = (_response: ListCommentThreadsResponse): void => {
      throw new Error("missing pending response");
    };
    respondToListThreads = () =>
      new Promise<ListCommentThreadsResponse>((resolve) => {
        resolveResponse = resolve;
      });

    renderSidebar(defaultEpicHandle, null);

    await waitFor(() => {
      expect(loadingPanel()).not.toBeNull();
    });
    expect(emptyPanel()).toBeNull();
    expect(unavailablePanel()).toBeNull();

    await act(async () => {
      resolveResponse({ threads: [] });
      await Promise.resolve();
    });

    // Same missing lane key as above, now beside a poll that answered zero -
    // the two truths render differently even though both hold zero threads.
    expect(await screen.findByText(/No open comments/)).not.toBeNull();
    expect(emptyPanel()).not.toBeNull();
  });

  it("renders the empty state off an empty lane answer, even with the poll erroring", async () => {
    respondToListThreads = unavailableHost;

    renderSidebar(defaultEpicHandle, []);

    expect(await screen.findByText(/No open comments/)).not.toBeNull();
    expect(emptyPanel()).not.toBeNull();
    expect(unavailablePanel()).toBeNull();
  });

  it("keeps a lane-served list on screen through a poll outage", async () => {
    respondToListThreads = unavailableHost;

    renderSidebar(defaultEpicHandle, [
      threadFixtureWith("lane-thread", "the lane's answer"),
    ]);

    expect(await screen.findByText("the lane's answer")).not.toBeNull();
    expect(unavailablePanel()).toBeNull();
    expect(loadingPanel()).toBeNull();
  });
});

function openTaskAs(
  permissionRole: LanePermissionRole,
  otherThreads: readonly CommentThreadWire[],
): void {
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: "user-1",
    factories: lanes.factories,
    writeCommand: null,
  });
  liveLaneHandle = handle;
  lanes.serve(
    laneTask({
      permissionRole,
      artifactRecords: [
        laneArtifactRecord({
          kind: "spec",
          id: ARTIFACT_ID,
          title: "Artifact",
          parentId: null,
          revision: 1,
        }),
      ],
    }),
  );
  const thread = threadFixture();
  respondToListThreads = () => ({
    threads: [
      {
        ...thread,
        data: { ...thread.data, createdByUserId: "reader-1" },
      },
      ...otherThreads,
    ],
  });
  render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={handle}>
        <EpicSessionHostClientContext.Provider value={hostClientRef.current}>
          <CommentSidebarPanel
            epicId={EPIC_ID}
            viewTabId="tab-1"
            tileInstanceId="tile-1"
            activeArtifactId={ARTIFACT_ID}
            activeArtifactType="spec"
          />
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
}

describe("<CommentSidebarPanel /> and a thread's missing anchor", () => {
  function textSyncing(syncing: boolean): void {
    const bodySyncingByArtifactId: Record<string, true> = {};
    if (syncing) bodySyncingByArtifactId[ARTIFACT_ID] = true;
    act(() => {
      liveLaneHandle?.store.setState((state) => ({
        artifactRooms: { ...state.artifactRooms, bodySyncingByArtifactId },
      }));
    });
  }

  it("says nothing before a surface has reported", async () => {
    openTaskAs("owner", []);

    await screen.findByText(QUOTED_TEXT);

    expect(screen.queryByText("Anchor missing")).toBeNull();
  });

  it("says nothing of a thread whose file is still being read, only of another that has no place", async () => {
    openTaskAs("owner", [threadFixtureWith("thread-2", "a read file's text")]);
    const read = await screen.findByText("a read file's text");
    const unread = screen.getByText(QUOTED_TEXT);
    onTestFinished(() =>
      useAnchorPositionsStore.getState().clearForArtifact(EPIC_ID, ARTIFACT_ID),
    );
    const badgeOn = (quote: HTMLElement): boolean => {
      const card = quote.closest<HTMLElement>(
        '[data-slot="comment-thread-card"]',
      );
      if (card === null) throw new Error("expected a thread card");
      return within(card).queryByText("Anchor missing") !== null;
    };

    act(() =>
      useAnchorPositionsStore.getState().setForArtifact(EPIC_ID, ARTIFACT_ID, {
        positions: new Map(),
        unread: new Set(["thread-1"]),
      }),
    );

    expect(badgeOn(unread)).toBe(false);
    expect(badgeOn(read)).toBe(true);
  });

  it("says nothing of a reported surface's text until it has stopped syncing", async () => {
    openTaskAs("owner", []);
    await screen.findByText(QUOTED_TEXT);
    textSyncing(true);
    const reporter = openArtifactAnchorReporter(EPIC_ID, ARTIFACT_ID);
    onTestFinished(() => reporter.close());

    act(() => reporter.report({ positions: new Map() }));
    expect(screen.queryByText("Anchor missing")).toBeNull();

    textSyncing(false);
    expect(screen.getByText("Anchor missing")).toBeTruthy();
  });
});

describe("<CommentSidebarPanel /> managing a thread somebody else started", () => {
  it.each([
    { role: "owner" as const, manages: true },
    { role: "editor" as const, manages: true },
    { role: null, manages: false },
  ])(
    "offers Resolve and Delete to the role $role: $manages",
    async ({ role, manages }) => {
      openTaskAs(role, []);

      fireEvent.click(await screen.findByText(QUOTED_TEXT));

      expect(screen.getByRole("button", { name: /^Reply/ })).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Resolve" }) !== null).toBe(
        manages,
      );
      expect(
        screen.queryByRole("button", { name: "Delete thread" }) !== null,
      ).toBe(manages);
    },
  );
});

describe("<CommentSidebar /> filter on an opened comment", () => {
  const open = threadFixtureWith("open-one", "still open");
  const settled = {
    ...threadFixtureWith("settled-one", "already settled"),
    resolved: true,
  };

  /** What a pin, a toast or a notification does to the store. */
  function openThread(threadId: string): void {
    act(() => {
      const store = useCommentThreadsStore.getState();
      store.setActiveThread(EPIC_ID, threadId);
      store.setFlashThread(EPIC_ID, threadId);
    });
  }

  function pickFilter(name: "Open" | "All" | "Resolved"): void {
    fireEvent.mouseDown(screen.getByRole("tab", { name }), {
      button: 0,
      ctrlKey: false,
    });
  }

  const selectedFilter = () =>
    screen.getByRole("tab", { selected: true }).textContent;

  it("selects Resolved for a resolved comment opened while Open is selected, then leaves a picked filter alone", () => {
    const view = render(shareableThreads([open, settled]));

    openThread(settled.threadId);

    expect(selectedFilter()).toBe("Resolved");
    expect(screen.getByText("already settled")).toBeTruthy();

    pickFilter("Open");
    view.rerender(shareableThreads([open, { ...settled }]));
    expect(selectedFilter()).toBe("Open");

    pickFilter("All");
    openThread(settled.threadId);
    expect(selectedFilter()).toBe("All");
  });

  it("selects the filter for a comment opened before the panel was mounted and listed after its flash ended", () => {
    openThread(settled.threadId);
    const flash = useCommentThreadsStore.getState().flashByEpicId[EPIC_ID];
    useCommentThreadsStore
      .getState()
      .clearFlashThread(EPIC_ID, flash?.nonce ?? Number.NaN);

    const view = render(shareableThreads([]));
    view.rerender(shareableThreads([open, settled]));

    expect(selectedFilter()).toBe("Resolved");
    expect(screen.getByText("already settled")).toBeTruthy();
  });

  it("brings the card into view once at each opening, also of the thread open already", () => {
    const scroll = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);
    const list = () =>
      threadList("html", [open], (threadId) =>
        useCommentThreadsStore.getState().setFlashThread(EPIC_ID, threadId),
      );
    const view = render(list());
    const header = () =>
      screen.getByRole("button", { expanded: true, name: /still open/ });

    openThread(open.threadId);
    expect(scroll).toHaveBeenCalledTimes(1);
    openThread(open.threadId);
    expect(scroll).toHaveBeenCalledTimes(2);
    view.rerender(list());
    expect(scroll).toHaveBeenCalledTimes(2);

    const toggle = header();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(scroll).toHaveBeenCalledTimes(3);
    scroll.mockRestore();
  });

  it("leaves the open card where it is when another thread is only flashed", () => {
    const scroll = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);
    render(threadList("html", [open], () => undefined));
    openThread(open.threadId);
    scroll.mockClear();

    // What Edit on a closed card does.
    act(() => {
      useCommentThreadsStore
        .getState()
        .setFlashThread(EPIC_ID, settled.threadId);
    });
    expect(scroll).not.toHaveBeenCalled();

    openThread(open.threadId);
    expect(scroll).toHaveBeenCalledTimes(1);
    scroll.mockRestore();
  });

  it("keeps a filter picked while the opened comment is not listed yet", () => {
    const view = render(shareableThreads([]));
    openThread(open.threadId);

    pickFilter("Resolved");
    view.rerender(shareableThreads([open]));

    expect(selectedFilter()).toBe("Resolved");
    expect(screen.queryByText("still open")).toBeNull();
  });
});

describe("<CommentSidebar /> at a thread that was deleted", () => {
  it.each(
    (["spec", "html", "canvas", "file"] as const).flatMap((artifactType) => [
      {
        artifactType,
        left: "the other open thread",
        threads: [threadFixture()],
        shows: new RegExp(QUOTED_TEXT),
      },
      {
        artifactType,
        left: "the empty text of Open",
        threads: [],
        shows: /^No open comments\./,
      },
    ]),
  )(
    "brings up the comments panel of a $artifactType with $left and no thread opened",
    async ({ artifactType, threads, shows }) => {
      const panels = useLeftPanelStore.getState();
      onTestFinished(() => {
        useLeftPanelStore.setState(panels);
      });
      respondToListThreads = () => ({ threads });

      openCommentThread(
        {
          epicId: EPIC_ID,
          artifactId: ARTIFACT_ID,
          viewTabId: "tab-1",
          tileInstanceId: "tile-1",
          usesModal: false,
        },
        "deleted-thread",
      );
      // No lane rows: the list is what the computer answers.
      render(threadList(artifactType, null, () => undefined));

      expect(await screen.findByText(shows)).toBeTruthy();
      expect(useLeftPanelStore.getState().getActivePanelId("tab-1")).toBe(
        "comments",
      );
      expect(screen.getByRole("tab", { selected: true }).textContent).toBe(
        "Open",
      );
      expect(screen.queryByRole("button", { expanded: true })).toBeNull();
      expect(loadingPanel()).toBeNull();
      expect(unavailablePanel()).toBeNull();
    },
  );
});

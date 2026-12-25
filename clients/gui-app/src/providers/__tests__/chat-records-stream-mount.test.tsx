/**
 * The record-change PUSH stream's mount (multi-host-chats record layer).
 *
 * Three things live here and nowhere else: WHEN a subscription is opened at
 * all (the degrade arm), WHERE a delta is routed (frames name their epic; the
 * subscription is host-scoped), and WHAT happens to a delta for an epic nobody
 * has open. The stream client itself is exercised in
 * `clients/shared/host-transport/__tests__/chat-records-stream-client.test.ts`;
 * here it is stubbed at the class boundary so a delta can be emitted by hand.
 *
 * The open-epic sessions are REAL, so a delta that reaches one is asserted by
 * reading the record table it was supposed to change - the same table
 * `epic.listChatRecords` fills. So is the record of whom a stream client was
 * built for, which is where the mount reads a frame's viewer.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import type {
  ChatRecordSummaryStreamV112,
  ChatRecordSummaryV17,
} from "@traycer/protocol/host/epic/chat-records";
import type { RecordListRevision } from "@traycer/protocol/host/epic/record-list-revision";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  hostConnectionRefCountForTest,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { recordStreamClientViewer } from "@/lib/host/stream-runtime-context";
import { HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicChatRetraction } from "@/lib/epic-selectors";
import { ChatRecordsStreamMount } from "@/providers/chat-records-stream-mount";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { subscribeRecordListDeltaStamps } from "@/lib/records/record-list-delta-stamps";
import {
  applyScoped,
  listUnarchived,
  unarchivedStamp,
} from "@/lib/chats/__tests__/scoped-snapshot-fixture";
import { lookupRow } from "@/lib/chats/__tests__/chat-lookup-fixture";

interface OpenedStream {
  readonly emit: (
    delta: ChatRecordDelta,
    listRevision: RecordListRevision,
  ) => void;
  readonly emitStatus: (
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
    continuity: StreamContinuity,
  ) => void;
  readonly emitInvalid: () => void;
}

interface StreamState {
  /** One entry per `ChatRecordsStreamClient` construction. */
  readonly opened: Array<OpenedStream>;
  closes: number;
  support: StreamMethodSupport | null;
  hostId: string | null;
  /**
   * The app-wide stream client the mount sits under. ONE object across renders:
   * the mount keys its effect on the client's identity, so a mock that minted
   * one per render would re-run the effect on EVERY rerender - and the
   * host-change test below could then pass because the client changed, not
   * because `hostId` did.
   */
  client: IHostStreamClient<HostStreamRpcRegistry> | null;
}

const streamState = vi.hoisted((): StreamState => ({
  opened: [],
  closes: 0,
  support: "supported",
  hostId: "host-A",
  client: null,
}));

vi.mock(
  "@traycer-clients/shared/host-transport/chat-records-stream-client",
  () => ({
    ChatRecordsStreamClient: class {
      constructor(options: {
        readonly callbacks: {
          readonly onDelta: (
            d: ChatRecordDelta,
            listRevision: RecordListRevision,
          ) => void;
          readonly onConnectionStatus: (
            status: StreamConnectionStatus,
            reason: StreamCloseReason | null,
            continuity: StreamContinuity,
          ) => void;
          readonly onInvalidFrame: () => void;
        };
      }) {
        streamState.opened.push({
          emit: options.callbacks.onDelta,
          emitStatus: options.callbacks.onConnectionStatus,
          emitInvalid: options.callbacks.onInvalidFrame,
        });
      }
      close(): void {
        streamState.closes += 1;
      }
    },
  }),
);

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => streamState.client,
  useStreamMethodSupport: () => streamState.support,
  // The mount now reads its host id off the SAME `StreamRuntimeBinding` as
  // the client (`useStreamHostId`), not the separately-updating
  // `useAddressableHostId` - so the stub lives on this mock, not a second one.
  useStreamHostId: () => streamState.hostId,
}));

const { observeOwnHistoryRecordChange } = vi.hoisted(() => ({
  observeOwnHistoryRecordChange: vi.fn(),
}));

// The real module with its one recording edge spied, so the History bump is
// read off the call the mount actually makes.
vi.mock(
  "@/hooks/home/use-optimistic-activity-history-items",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/home/use-optimistic-activity-history-items")
      >();
    observeOwnHistoryRecordChange.mockImplementation(
      actual.observeOwnHistoryRecordChange,
    );
    return { ...actual, observeOwnHistoryRecordChange };
  },
);

function record(
  overrides: Partial<ChatRecordSummaryStreamV112>,
): ChatRecordSummaryStreamV112 {
  return {
    chatId: "chat-1",
    ownerUserId: "user-a",
    originHostId: "host-A",
    title: "A chat",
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
    pendingMove: false,
    publicId: null,
    ownerEpoch: 0,
    ...overrides,
  };
}

/**
 * The `epic.listChatRecords@1.7` poll's row - what `applyChatRecords` (as
 * opposed to a stream delta, which carries the BASE `record()` shape above)
 * takes. `docResident: false` by default: a registry answer.
 */
function pollRecord(
  overrides: Partial<ChatRecordSummaryV17>,
): ChatRecordSummaryV17 & Pick<ChatRecordSummaryStreamV112, "ownerEpoch"> {
  return {
    ...record({}),
    docResident: false,
    evicted: false,
    ...overrides,
  };
}

/**
 * `hostId` is explicit at every call because it is load-bearing: the mount
 * applies a delta only to a session stamped with the stream's own host, which
 * `epic-session-provider.tsx` does for every handle it creates. A helper that
 * defaulted it would hide the one input the routing gate reads.
 */
// Returns what the REGISTRY returns, which narrows to the production handle
// type whatever it was handed. Nothing here reads the harness's extra members.
function openEpic(epicId: string, hostId: string | null): OpenEpicStoreHandle {
  const handle = getOpenEpicRegistry().acquire(epicId, (id) =>
    openStoreForTest({
      epicId: id,
      userId: null,
      factories: silentLaneFactories(),
      // Explicit: `null` means this suite never writes, so a write in
      // one that said so fails rather than resolving quietly.
      writeCommand: null,
    }),
  );
  handleHostIds.set(handle, hostId);
  return handle;
}

const STAMP: RecordListRevision = { epoch: "E", revision: 1 };

/** Tasks posted through a `MessageChannel`, run by hand: {@link runPosted}. */
const posted: Array<() => void> = [];

class PostedTaskChannel {
  readonly port1: { onmessage: (() => void) | null; close: () => void } = {
    onmessage: null,
    close: () => {
      this.port1.onmessage = null;
    },
  };
  readonly port2 = {
    postMessage: () => {
      posted.push(() => this.port1.onmessage?.());
    },
  };
}

/** The task the browser runs once the queued socket messages are delivered. */
function runPosted(): void {
  act(() => {
    for (const task of posted.splice(0)) task();
  });
}

/** Hands `stream` one frame and leaves it waiting for {@link runPosted}. */
function arrive(
  stream: OpenedStream | undefined,
  delta: ChatRecordDelta,
  listRevision: RecordListRevision,
): void {
  if (stream === undefined) throw new Error("no stream opened");
  act(() => {
    stream.emit(delta, listRevision);
  });
}

function emit(delta: ChatRecordDelta, listRevision: RecordListRevision): void {
  arrive(streamState.opened.at(-1), delta, listRevision);
  runPosted();
}

function emitStatus(
  status: StreamConnectionStatus,
  reason: StreamCloseReason | null,
  continuity: StreamContinuity,
): void {
  const stream = streamState.opened.at(-1);
  if (stream === undefined) throw new Error("no stream opened");
  act(() => {
    stream.emitStatus(status, reason, continuity);
  });
}

function emitInvalid(): void {
  const stream = streamState.opened.at(-1);
  if (stream === undefined) throw new Error("no stream opened");
  act(() => {
    stream.emitInvalid();
  });
}

function fatalClose(code: string): StreamCloseReason {
  return {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code,
      reason: `test close: ${code}`,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
}

function signedInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

/** The app-wide stream client as a build for `userId` leaves it. */
function streamClientBuiltFor(userId: string): void {
  const client = new FakeStreamClient(true);
  recordStreamClientViewer(client, userId);
  streamState.client = client;
}

/** Signed in as `userId`, on a stream client built for that account. */
function signedInOnOwnStream(userId: string): void {
  signedInAs(userId);
  streamClientBuiltFor(userId);
}

let queryClient = new QueryClient();

/** The mount, under the query client its record deltas may invalidate lists on. */
function MountUnderQueries(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <ChatRecordsStreamMount />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal("MessageChannel", PostedTaskChannel);
  queryClient = new QueryClient();
  signedInOnOwnStream("user-a");
});

afterEach(() => {
  useAuthStore.getState().setSignedOut();
  observeOwnHistoryRecordChange.mockClear();
  cleanup();
  posted.length = 0;
  vi.unstubAllGlobals();
  getOpenEpicRegistry().disposeAll();
  resetHostConnectionRegistryForTest();
  streamState.opened.length = 0;
  streamState.closes = 0;
  streamState.support = "supported";
  streamState.hostId = "host-A";
  streamState.client = null;
});

describe("<ChatRecordsStreamMount />", () => {
  it("opens exactly one host-scoped subscription and closes it on unmount", () => {
    const { unmount } = render(<MountUnderQueries />);
    expect(streamState.opened).toHaveLength(1);
    unmount();
    expect(streamState.closes).toBe(1);
  });

  it("routes an upsert into the named epic's record table, leaving the other alone", () => {
    const one = openEpic("epic-1", "host-A");
    const two = openEpic("epic-2", "host-A");
    render(<MountUnderQueries />);

    emit(
      {
        kind: "upsert",
        epicId: "epic-1",
        record: record({ chatId: "pushed", title: "Pushed" }),
      },
      STAMP,
    );

    expect(one.store.getState().chats.byId.pushed.title).toBe("Pushed");
    // Frames name their epic precisely BECAUSE one subscription covers them
    // all; a mount that ignored `epicId` would put every host's delta in every
    // open epic.
    expect(two.store.getState().chats.allIds).toEqual([]);
  });

  it("drops the old viewer's creator upsert after the next viewer's snapshot", () => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-a", userName: "user-a", email: "a@example.com" },
        { userId: "user-a", username: "user-a" },
        [],
      );
    const handle = openEpic("epic-1", "host-A");
    render(<MountUnderQueries />);

    handle.store.getState().applyChatRecords(
      [
        pollRecord({
          chatId: "environment-chat",
          ownerUserId: "env_team",
          origin: "own",
          revision: 7,
        }),
      ],
      null,
    );
    expect(handle.store.getState().chats.allIds).toEqual(["environment-chat"]);

    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-b", userName: "user-b", email: "b@example.com" },
        { userId: "user-b", username: "user-b" },
        [],
      );
    handle.store.getState().applyChatRecords(
      [
        pollRecord({
          chatId: "environment-chat",
          ownerUserId: "env_team",
          origin: "foreign",
          revision: 7,
        }),
      ],
      null,
    );
    expect(handle.store.getState().chats.allIds).toEqual([]);

    emit(
      {
        kind: "upsert",
        epicId: "epic-1",
        record: record({
          chatId: "environment-chat",
          ownerUserId: "env_team",
          origin: "own",
          revision: 7,
        }),
      },
      STAMP,
    );
    expect(handle.store.getState().chats.allIds).toEqual([]);
  });

  it("routes a remove, and the retraction reason with it", () => {
    const handle = openEpic("epic-1", "host-A");
    handle.store
      .getState()
      .applyChatRecords([pollRecord({ chatId: "gone" })], null);
    render(<MountUnderQueries />);

    emit(
      {
        kind: "remove",
        epicId: "epic-1",
        chatId: "gone",
        ownerUserId: "user-a",
        originHostId: "host-A",
        ownerEpoch: 0,
        reason: "revoked",
      },
      STAMP,
    );

    expect(handle.store.getState().chats.allIds).toEqual([]);
    expect(handle.store.getState().chatRetractions).toEqual({
      gone: { "host-A": { "user-a": "revoked" } },
    });
  });

  it("keeps another owner's same-ID chat unretracted when one owner's chat is revoked on that host", () => {
    const handle = openEpic("epic-1", "host-A");
    handle.store.getState().applyChatRecords(
      [
        pollRecord({
          chatId: "shared-id",
          ownerUserId: "user-a",
          origin: "foreign",
          visibility: "task",
        }),
        pollRecord({
          chatId: "shared-id",
          ownerUserId: "user-b",
          origin: "own",
          visibility: "private",
        }),
      ],
      null,
    );
    render(<MountUnderQueries />);

    emit(
      {
        kind: "remove",
        epicId: "epic-1",
        chatId: "shared-id",
        ownerUserId: "user-a",
        originHostId: "host-A",
        ownerEpoch: 0,
        reason: "revoked",
      },
      STAMP,
    );

    const wrapper = ({
      children,
    }: {
      readonly children: React.ReactNode;
    }): React.JSX.Element => (
      <EpicSessionContext value={handle}>{children}</EpicSessionContext>
    );
    const forOwnerB = renderHook(
      () => useEpicChatRetraction("shared-id", "host-A", "user-b"),
      { wrapper },
    );
    const forLiveUntagged = renderHook(
      () => useEpicChatRetraction("shared-id", "host-A", null),
      { wrapper },
    );
    const forOwnerA = renderHook(
      () => useEpicChatRetraction("shared-id", "host-A", "user-a"),
      { wrapper },
    );

    expect(forOwnerB.result.current).toBeNull();
    expect(forLiveUntagged.result.current).toBeNull();
    expect(forOwnerA.result.current).toBe("revoked");
  });

  it("drops a delta for a session bound to a DIFFERENT host than the stream", () => {
    // The A/B case: this subscription is dialling host-A (`streamState.hostId`)
    // while the open session is still pinned to host-B - a re-point in flight,
    // or a tab reopened on its original host. B's session must not ingest A's
    // rows: the record does not exist on B's plane, and every affordance the
    // row renders would address the wrong host.
    //
    // Ablation: drop the stamp comparison in the mount and the assertion
    // below flips - the row lands.
    const foreign = openEpic("epic-1", "host-B");
    render(<MountUnderQueries />);

    emit(
      {
        kind: "upsert",
        epicId: "epic-1",
        record: record({ chatId: "from-host-a" }),
      },
      STAMP,
    );

    expect(foreign.store.getState().chats.allIds).toEqual([]);
  });

  it("routes a delta once the session's stamp matches the stream's host", () => {
    // The positive control for the test above: same epic, same frame, and the
    // only difference is which host the session is stamped with - so the drop
    // above is attributable to the stamp and not to some unrelated gate.
    const bound = openEpic("epic-1", "host-A");
    render(<MountUnderQueries />);

    emit(
      {
        kind: "upsert",
        epicId: "epic-1",
        record: record({ chatId: "from-host-a" }),
      },
      STAMP,
    );

    expect(bound.store.getState().chats.allIds).toEqual(["from-host-a"]);
  });

  it("drops a delta for an epic with no live session rather than acquiring one", () => {
    render(<MountUnderQueries />);

    emit(
      {
        kind: "upsert",
        epicId: "epic-closed",
        record: record({ chatId: "chat-x" }),
      },
      STAMP,
    );

    // Constructing a session (Y.Doc replica + stream) because a record changed
    // in an epic nobody is looking at is exactly the background work the
    // open-epic sync scope rules out. The epic re-reads the whole list on open.
    expect(getOpenEpicRegistry().peek("epic-closed")).toBeNull();
    expect(getOpenEpicRegistry().size()).toBe(0);
  });

  it("opens NOTHING when the host does not support the method - the poll carries on alone", () => {
    // The whole degrade contract: a host predating the stream never advertises
    // it, so there is no subscription, no error, and no empty state. The 20s
    // `epic.listChatRecords` poll is untouched by this component and remains
    // the record table's only refresh.
    //
    // Ablation: drop the `support === "unsupported"` arm and the mount dials a
    // method the host will refuse on every reconnect.
    streamState.support = "unsupported";
    const handle = openEpic("epic-1", "host-A");
    handle.store
      .getState()
      .applyChatRecords([pollRecord({ chatId: "polled" })], null);

    render(<MountUnderQueries />);

    expect(streamState.opened).toHaveLength(0);
    // The poll's rows are still exactly what the record table holds.
    expect(handle.store.getState().chats.allIds).toEqual(["polled"]);
    handle.store
      .getState()
      .applyChatRecords(
        [
          pollRecord({ chatId: "polled" }),
          pollRecord({ chatId: "polled-again" }),
        ],
        null,
      );
    expect(handle.store.getState().chats.allIds.slice().sort()).toEqual([
      "polled",
      "polled-again",
    ]);
  });

  it("waits for a transport and a bound host before subscribing", () => {
    const client = streamState.client;
    streamState.client = null;
    const first = render(<MountUnderQueries />);
    expect(streamState.opened).toHaveLength(0);
    first.unmount();

    streamState.client = client;
    streamState.hostId = null;
    const second = render(<MountUnderQueries />);
    expect(streamState.opened).toHaveLength(0);
    second.unmount();
  });

  it("re-subscribes when the active host changes, so a previous host's rows cannot leak", () => {
    const view = render(<MountUnderQueries />);
    expect(streamState.opened).toHaveLength(1);

    streamState.hostId = "host-B";
    view.rerender(<MountUnderQueries />);

    expect(streamState.closes).toBe(1);
    expect(streamState.opened).toHaveLength(2);
  });
});

/**
 * The list-revision announcement (`publishRecordListDeltaStamp`) - the
 * seam that lets the two record-list hooks stop re-reading a list on every
 * unrelated change. Announced AFTER the rows are routed, and ONLY on the paths
 * that routed them - see `chat-records-stream-mount.tsx`'s doc for why the two
 * early-return drops (no session, wrong host) must never announce.
 */
describe("<ChatRecordsStreamMount /> the list revision announcement", () => {
  function stampSpy(epicId: string): {
    readonly calls: RecordListRevision[];
    readonly unsubscribe: () => void;
  } {
    const calls: RecordListRevision[] = [];
    const unsubscribe = subscribeRecordListDeltaStamps(epicId, (revision) => {
      calls.push(revision);
    });
    return { calls, unsubscribe };
  }

  it("announces the stamp of a delta it actually routed", () => {
    openEpic("epic-1", "host-A");
    render(<MountUnderQueries />);
    const spy = stampSpy("epic-1");

    const stamp: RecordListRevision = { epoch: "E", revision: 5 };
    emit(
      {
        kind: "upsert",
        epicId: "epic-1",
        record: record({ chatId: "pushed" }),
      },
      stamp,
    );

    expect(spy.calls).toEqual([stamp]);
    spy.unsubscribe();
  });

  it("announces nothing for a delta dropped because no session is open for the epic", () => {
    render(<MountUnderQueries />);
    const spy = stampSpy("epic-closed");

    emit(
      {
        kind: "upsert",
        epicId: "epic-closed",
        record: record({ chatId: "chat-x" }),
      },
      { epoch: "E", revision: 5 },
    );

    expect(spy.calls).toEqual([]);
    spy.unsubscribe();
  });

  it("announces nothing for a delta dropped because the session is bound to a DIFFERENT host", () => {
    openEpic("epic-1", "host-B");
    render(<MountUnderQueries />);
    const spy = stampSpy("epic-1");

    emit(
      {
        kind: "upsert",
        epicId: "epic-1",
        record: record({ chatId: "from-host-a" }),
      },
      { epoch: "E", revision: 5 },
    );

    expect(spy.calls).toEqual([]);
    spy.unsubscribe();
  });
});

/**
 * The reopen lane: a terminal close used to leave this mount's subscription
 * dead until reload (new agents stopped appearing until the 20s poll's next
 * success, or not at all while the poll was failing too). It now opens a
 * reopen lane on the host's shared reconnect engine, mirroring the
 * notification-family stores (`notifications-session-provider.test.tsx`'s
 * "reopens activity after a recoverable terminal close").
 */
describe("<ChatRecordsStreamMount /> the viewer's cloud chat list", () => {
  /** The list as `epic.listCloudChats` answered it, observed so a refetch can run. */
  async function listedWithCollaboratorChat(): Promise<{
    readonly isRefetching: () => boolean;
  }> {
    const key = cloudChatListQueryKey({
      hostId: "host-A",
      viewerUserId: "user-a",
      taskId: "epic-1",
    });
    const answer = {
      chats: [
        {
          identity: {
            taskId: "epic-1",
            chatId: "chat-1",
            ownerUserId: "user-b",
          },
          visibility: "task",
        },
      ],
    };
    const observer = new QueryObserver(queryClient, {
      queryKey: key,
      queryFn: () => Promise.resolve(answer),
      staleTime: Infinity,
    });
    onTestFinished(observer.subscribe(() => undefined));
    await vi.waitFor(() => {
      expect(observer.getCurrentResult().isSuccess).toBe(true);
    });
    return {
      isRefetching: () => queryClient.isFetching({ queryKey: key }) > 0,
    };
  }

  it("reads the list again when a collaborator's chat goes private on the stream", async () => {
    openEpic("epic-1", "host-A");
    const list = await listedWithCollaboratorChat();
    render(<MountUnderQueries />);

    emit(
      {
        kind: "upsert",
        epicId: "epic-1",
        record: record({
          chatId: "chat-1",
          ownerUserId: "user-b",
          visibility: "private",
        }),
      },
      STAMP,
    );

    expect(list.isRefetching()).toBe(true);
  });

  it("leaves the list alone for the viewer's own chat", async () => {
    openEpic("epic-1", "host-A");
    const list = await listedWithCollaboratorChat();
    render(<MountUnderQueries />);

    emit(
      {
        kind: "upsert",
        epicId: "epic-1",
        record: record({
          chatId: "chat-1",
          ownerUserId: "user-a",
          visibility: "private",
        }),
      },
      STAMP,
    );

    expect(list.isRefetching()).toBe(false);
  });
});

describe("<ChatRecordsStreamMount /> reopen lane", () => {
  it("rebuilds the client after a reopenable terminal close, once the backoff elapses", () => {
    vi.useFakeTimers();
    try {
      render(<MountUnderQueries />);
      expect(streamState.opened).toHaveLength(1);

      emitStatus("closed", fatalClose("UNAUTHORIZED"), null);
      // Not yet - the reopen lane waits out its backoff first.
      expect(streamState.opened).toHaveLength(1);

      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(streamState.opened).toHaveLength(2);
      expect(streamState.closes).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not reopen after a non-reopenable close (CLIENT_CLOSED)", () => {
    vi.useFakeTimers();
    try {
      render(<MountUnderQueries />);
      expect(streamState.opened).toHaveLength(1);

      emitStatus("closed", fatalClose("CLIENT_CLOSED"), null);
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS * 10);
      });
      expect(streamState.opened).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("disposes the reopen lane and releases the host connection on unmount", () => {
    vi.useFakeTimers();
    try {
      const { unmount } = render(<MountUnderQueries />);
      expect(streamState.opened).toHaveLength(1);
      expect(hostConnectionRefCountForTest("host-A")).toBe(1);

      emitStatus("closed", fatalClose("UNAUTHORIZED"), null);
      unmount();
      expect(hostConnectionRefCountForTest("host-A")).toBe(0);

      // The reopen timer was armed but not yet fired; disposal on unmount
      // must cancel it rather than let it construct a client for an unmounted
      // mount.
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS * 10);
      });
      expect(streamState.opened).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets the reopen lane's backoff after a close that followed a healthy (>=30s open) session", () => {
    // HEALTHY_SESSION_RESET_MS is module-local (30_000) - not exported, so
    // pinned here by literal value, same as the provisioning ladder's
    // private constants above.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      render(<MountUnderQueries />);
      expect(streamState.opened).toHaveLength(1);

      // First close never reported "open" at all, so it is not healthy - the
      // lane's backoff is untouched (still its initial 5s) for THIS
      // schedule, then doubles to 10s for the next one.
      emitStatus("closed", fatalClose("UNAUTHORIZED"), null);
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(streamState.opened).toHaveLength(2);

      // Second client: report "open", let it dwell >= 30s, then close.
      emitStatus("open", null, null);
      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      emitStatus("closed", fatalClose("UNAUTHORIZED"), null);

      // Without the healthy-dwell reset this close would inherit the doubled
      // 10s backoff from the first close - advancing only the INITIAL 5s
      // here is what proves the reset happened.
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(streamState.opened).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not reset the reopen lane's backoff after a quick (<30s) close", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      render(<MountUnderQueries />);
      expect(streamState.opened).toHaveLength(1);

      // First close (also not healthy): schedules at the initial 5s, then
      // doubles to 10s for the next one.
      emitStatus("closed", fatalClose("UNAUTHORIZED"), null);
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(streamState.opened).toHaveLength(2);

      // Second client: opens, but closes almost immediately - well under the
      // 30s healthy dwell - so the backoff must NOT reset.
      emitStatus("open", null, null);
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      emitStatus("closed", fatalClose("UNAUTHORIZED"), null);

      // The doubled 10s backoff is still in force: the initial 5s alone is
      // not enough to reopen.
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(streamState.opened).toHaveLength(2);

      // The remaining 5s completes the 10s window.
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(streamState.opened).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("<ChatRecordsStreamMount /> the chat references of the viewer its stream client was built for", () => {
  const STAMP: RecordListRevision = { epoch: "E", revision: 5 };

  function upsert(chatId: string): ChatRecordDelta {
    return {
      kind: "upsert",
      epicId: "epic-1",
      record: record({ chatId, ownerUserId: "user-a" }),
    };
  }

  function announcedStamps(): RecordListRevision[] {
    const announced: RecordListRevision[] = [];
    onTestFinished(
      subscribeRecordListDeltaStamps("epic-1", (revision) => {
        announced.push(revision);
      }),
    );
    return announced;
  }

  /** Upsert and remove frames, each announcing its own revision. */
  function emitEveryFrameKind(): readonly RecordListRevision[] {
    const stamps: readonly RecordListRevision[] = [
      { epoch: "E", revision: 5 },
      { epoch: "E", revision: 6 },
      { epoch: "E", revision: 7 },
    ];
    emit(upsert("chat-pushed"), stamps[0]);
    emit(upsert("chat-second"), stamps[1]);
    emit(
      {
        kind: "remove",
        epicId: "epic-1",
        chatId: "chat-second",
        ownerUserId: "user-a",
        originHostId: "host-A",
        ownerEpoch: 0,
        reason: "deleted",
      },
      stamps[2],
    );
    return stamps;
  }

  it("announces the stamp of upsert and remove frames from a client built for the signed-in viewer", () => {
    openEpic("epic-1", "host-A");
    const announced = announcedStamps();
    render(<MountUnderQueries />);

    const stamps = emitEveryFrameKind();

    expect(announced).toEqual(stamps);
  });

  function remove(chatId: string): ChatRecordDelta {
    return {
      kind: "remove",
      epicId: "epic-1",
      chatId,
      ownerUserId: "user-a",
      originHostId: "host-A",
      ownerEpoch: 0,
      reason: "deleted",
    };
  }

  const stampAt = (revision: number): RecordListRevision => ({
    epoch: "E",
    revision,
  });

  it("applies the frames that arrived together as one change, in their order, and then announces each stamp", () => {
    const handle = openEpic("epic-1", "host-A");
    render(<MountUnderQueries />);
    const stream = streamState.opened.at(-1);
    const chatLists = new Set([handle.store.getState().chats]);
    onTestFinished(
      handle.store.subscribe((state) => {
        chatLists.add(state.chats);
      }),
    );
    const announced: { readonly revision: number; readonly shown: string[] }[] =
      [];
    onTestFinished(
      subscribeRecordListDeltaStamps("epic-1", ({ revision }) => {
        announced.push({
          revision,
          shown: [...handle.store.getState().chats.allIds].sort(),
        });
      }),
    );

    arrive(stream, upsert("chat-1"), stampAt(5));
    arrive(stream, upsert("chat-2"), stampAt(6));
    arrive(stream, remove("chat-1"), stampAt(7));
    arrive(stream, upsert("chat-3"), stampAt(8));
    expect(posted).toHaveLength(1);
    expect(handle.store.getState().chats.allIds).toEqual([]);
    expect(announced).toEqual([]);

    runPosted();

    const shown = ["chat-2", "chat-3"];
    expect(announced).toEqual(
      [5, 6, 7, 8].map((revision) => ({ revision, shown })),
    );
    expect(chatLists.size).toBe(2);
    expect(handle.store.getState().chatRetractions).toEqual({
      "chat-1": { "host-A": { "user-a": "deleted" } },
    });
    expect(
      Object.keys(handle.store.getState().chatRecordRefs.byKey).sort(),
    ).toEqual(shown.map((id) => chatRecordKey("user-a", "host-A", id)));

    arrive(stream, upsert("chat-4"), stampAt(9));
    runPosted();
    expect(handle.store.getState().chats.allIds).toContain("chat-4");
  });

  it("applies the frames of two tasks that arrived together to their own task", () => {
    const first = openEpic("epic-1", "host-A");
    const second = openEpic("epic-2", "host-A");
    render(<MountUnderQueries />);
    const stream = streamState.opened.at(-1);

    arrive(stream, upsert("chat-1"), stampAt(5));
    arrive(stream, { ...upsert("chat-2"), epicId: "epic-2" }, stampAt(2));
    arrive(stream, upsert("chat-3"), stampAt(6));
    runPosted();

    expect([...first.store.getState().chats.allIds].sort()).toEqual([
      "chat-1",
      "chat-3",
    ]);
    expect(second.store.getState().chats.allIds).toEqual(["chat-2"]);
  });

  it("applies what had arrived when the mount goes away, once", () => {
    const handle = openEpic("epic-1", "host-A");
    const announced = announcedStamps();
    const view = render(<MountUnderQueries />);
    arrive(streamState.opened.at(-1), upsert("chat-1"), stampAt(5));

    view.unmount();
    runPosted();

    expect(handle.store.getState().chats.allIds).toEqual(["chat-1"]);
    expect(announced).toEqual([stampAt(5)]);
  });

  it("applies what had arrived when the stream then closed for good", () => {
    const handle = openEpic("epic-1", "host-A");
    render(<MountUnderQueries />);
    arrive(streamState.opened.at(-1), upsert("chat-1"), stampAt(5));

    emitStatus("closed", fatalClose("UNAUTHORIZED"), null);
    runPosted();

    expect(handle.store.getState().chats.allIds).toEqual(["chat-1"]);
  });

  it("drops what had arrived for a viewer who left before it was applied, though the same account is back", () => {
    const handle = openEpic("epic-1", "host-A");
    const announced = announcedStamps();
    render(<MountUnderQueries />);
    arrive(streamState.opened.at(-1), upsert("chat-1"), stampAt(5));

    act(() => {
      useAuthStore.getState().setSignedOut();
      signedInAs("user-a");
    });
    runPosted();

    expect(handle.store.getState().chatRecordRefs.byKey).toEqual({});
    expect(handle.store.getState().chats.allIds).toEqual([]);
    expect(announced).toEqual([]);
  });

  it("rejects delayed stream upserts and removals from the same user after A→null→A", () => {
    const handle = openEpic("epic-1", "host-A");
    const announced = announcedStamps();
    const view = render(<MountUnderQueries />);
    const oldStream = streamState.opened.at(-1);
    if (oldStream === undefined) throw new Error("initial stream did not open");

    act(() => {
      useAuthStore.getState().setSignedOut();
      signedInAs("user-a");
    });
    act(() => {
      oldStream.emit(upsert("late-old-upsert"), { epoch: "E", revision: 8 });
    });
    runPosted();
    expect(handle.store.getState().chatRecordRefs.byKey).toEqual({});

    streamClientBuiltFor("user-a");
    view.rerender(<MountUnderQueries />);
    const currentStream = streamState.opened.at(-1);
    if (currentStream === undefined || currentStream === oldStream)
      throw new Error("replacement stream did not open");
    act(() => {
      currentStream.emit(upsert("current-chat"), { epoch: "E", revision: 9 });
    });
    runPosted();
    expect(handle.store.getState().chatRecordRefs.byKey).toHaveProperty(
      chatRecordKey("user-a", "host-A", "current-chat"),
    );

    act(() => {
      oldStream.emit(
        {
          kind: "remove",
          epicId: "epic-1",
          chatId: "current-chat",
          ownerUserId: "user-a",
          originHostId: "host-A",
          ownerEpoch: 0,
          reason: "deleted",
        },
        { epoch: "E", revision: 10 },
      );
    });
    runPosted();
    expect(handle.store.getState().chatRecordRefs.byKey).toHaveProperty(
      chatRecordKey("user-a", "host-A", "current-chat"),
    );
    expect(handle.store.getState().chats.byId["current-chat"]).toMatchObject({
      id: "current-chat",
      title: "A chat",
      hostId: "host-A",
    });
    expect(announced).toEqual([{ epoch: "E", revision: 9 }]);
  });

  it("does not let an old stream remove tombstone the same user's replacement chat after A→null→A", () => {
    const handle = openEpic("epic-1", "host-A");
    const announced = announcedStamps();
    const view = render(<MountUnderQueries />);
    const oldStream = streamState.opened.at(-1);
    if (oldStream === undefined) throw new Error("initial stream did not open");

    act(() => {
      useAuthStore.getState().setSignedOut();
      signedInAs("user-a");
    });
    act(() => {
      oldStream.emit(
        {
          kind: "remove",
          epicId: "epic-1",
          chatId: "current-chat",
          ownerUserId: "user-a",
          originHostId: "host-A",
          ownerEpoch: 0,
          reason: "deleted",
        },
        { epoch: "E", revision: 8 },
      );
    });
    runPosted();

    streamClientBuiltFor("user-a");
    view.rerender(<MountUnderQueries />);
    const currentStream = streamState.opened.at(-1);
    if (currentStream === undefined || currentStream === oldStream)
      throw new Error("replacement stream did not open");
    act(() => {
      currentStream.emit(upsert("current-chat"), { epoch: "E", revision: 9 });
    });
    runPosted();
    expect(handle.store.getState().chatRecordRefs.byKey).toHaveProperty(
      chatRecordKey("user-a", "host-A", "current-chat"),
    );
    expect(handle.store.getState().chats.byId["current-chat"]).toMatchObject({
      id: "current-chat",
      title: "A chat",
      hostId: "host-A",
    });
    expect(announced).toEqual([{ epoch: "E", revision: 9 }]);
  });

  it("takes a frame while that viewer is signed in, and after an account switch drops the next one and announces no stamp for it", () => {
    const handle = openEpic("epic-1", "host-A");
    const announced = announcedStamps();
    render(<MountUnderQueries />);

    emit(upsert("before"), STAMP);
    expect(Object.keys(handle.store.getState().chatRecordRefs.byKey)).toEqual([
      chatRecordKey("user-a", "host-A", "before"),
    ]);

    signedInAs("user-b");
    expect(handle.store.getState().chatRecordRefs.byKey).toEqual({});
    emit(upsert("after"), { epoch: "E", revision: 6 });

    expect(handle.store.getState().chatRecordRefs.byKey).toEqual({});
    expect(announced).toEqual([STAMP]);
  });

  it.each([
    {
      client: "built for another account than the one signed in",
      arrange: (): void => {
        signedInAs("user-b");
      },
    },
    {
      client: "whose builder recorded no viewer",
      arrange: (): void => {
        streamState.client = new FakeStreamClient(true);
      },
    },
  ])(
    "changes no chat reference and announces no stamp for a chat, terminal-agent or terminal-removal frame from a client $client",
    ({ arrange }) => {
      arrange();
      const handle = openEpic("epic-1", "host-A");
      const announced = announcedStamps();
      render(<MountUnderQueries />);
      const before = handle.store.getState().chatRecordRefs;

      // Ineligible clients must not open a stream at all. If the baseline
      // still opens one, exercise its callback too so the refs/stamp checks
      // remain meaningful alongside the admission assertion.
      if (streamState.opened.length > 0) emitEveryFrameKind();

      expect(streamState.opened).toHaveLength(0);
      expect(handle.store.getState().chatRecordRefs).toBe(before);
      expect(announced).toEqual([]);
    },
  );
});

describe("<ChatRecordsStreamMount /> the History edge of a team host's chat", () => {
  it("bumps for an environment-owned `own` row, though its owner is not the viewer", () => {
    signedInOnOwnStream("user-b");
    render(<MountUnderQueries />);

    emit(
      {
        kind: "upsert",
        epicId: "epic-1",
        record: record({
          chatId: "env-chat",
          ownerUserId: "env_team",
          updatedAt: 77,
        }),
      },
      STAMP,
    );

    expect(observeOwnHistoryRecordChange).toHaveBeenCalledWith(
      "user-b",
      "epic-1",
      77,
    );
  });

  it("does not attribute a team row the stream answered for the previous account to the account signed in at delivery", () => {
    render(<MountUnderQueries />);

    // Control: with the opening account still signed in, the same shape of
    // frame is the viewer's own and is observed for them.
    emit(
      {
        kind: "upsert",
        epicId: "epic-1",
        record: record({
          chatId: "env-chat",
          ownerUserId: "env_team",
          updatedAt: 77,
        }),
      },
      STAMP,
    );
    expect(observeOwnHistoryRecordChange).toHaveBeenCalledTimes(1);
    expect(observeOwnHistoryRecordChange).toHaveBeenCalledWith(
      "user-a",
      "epic-1",
      77,
    );

    // The cross-window projection swaps the account with no remount: the
    // stream session opened as user-a is still the one delivering.
    signedInAs("user-b");
    emit(
      {
        kind: "upsert",
        epicId: "epic-1",
        record: record({
          chatId: "env-chat",
          ownerUserId: "env_team",
          updatedAt: 88,
        }),
      },
      STAMP,
    );

    expect(observeOwnHistoryRecordChange).not.toHaveBeenCalledWith(
      "user-b",
      "epic-1",
      88,
    );
  });

  it("does not bump for a collaborator's `foreign` row", () => {
    signedInOnOwnStream("user-b");
    render(<MountUnderQueries />);

    emit(
      {
        kind: "upsert",
        epicId: "epic-1",
        record: record({
          chatId: "theirs",
          ownerUserId: "user-c",
          origin: "foreign",
        }),
      },
      STAMP,
    );

    expect(observeOwnHistoryRecordChange).not.toHaveBeenCalled();
  });
});

/**
 * A warm task: a registry handle with no surface mounted, under `unarchived`
 * coverage, holding the stamp of a real accepted scoped answer.
 */
async function warmStamped(
  epicId: string,
  hostId: string,
  revision: number,
): Promise<OpenEpicStoreHandle> {
  const handle = openEpic(epicId, hostId);
  handle.store.setState({
    chatListCoverage: "unarchived",
    snapshotLoaded: true,
  });
  await applyScoped(
    handle.store,
    listUnarchived(
      handle.store,
      [lookupRow("a", {})],
      unarchivedStamp("E", revision),
    ),
  );
  expect(handle.store.getState().scopedChatListStamp).not.toBeNull();
  return handle;
}

describe("<ChatRecordsStreamMount /> the scoped list stamp across stream loss", () => {
  it("clears a warm task's stamp when the subscription starts, and leaves another host's task alone", async () => {
    const here = await warmStamped("epic-here", "host-A", 1);
    const there = await warmStamped("epic-there", "host-B", 1);

    render(<MountUnderQueries />);

    expect(here.store.getState().scopedChatListStamp).toBeNull();
    expect(here.store.getState().chatRecordsStreamInvalidationSeq).toBe(1);
    expect(there.store.getState().scopedChatListStamp).not.toBeNull();
    expect(there.store.getState().chatRecordsStreamInvalidationSeq).toBe(0);
  });

  it.each([
    {
      name: "a reconnecting transition that loses the subscription",
      lose: () => {
        emitStatus("reconnecting", null, null);
      },
    },
    {
      name: "a malformed frame",
      lose: () => {
        emitInvalid();
      },
    },
    {
      name: "a terminal close",
      lose: () => {
        emitStatus("closed", fatalClose("CLIENT_CLOSED"), null);
      },
    },
  ])(
    "clears the stamp and advances the fence on $name, for this host's tasks only",
    async ({ lose }) => {
      render(<MountUnderQueries />);
      const here = await warmStamped("epic-here", "host-A", 1);
      const there = await warmStamped("epic-there", "host-B", 1);
      const before = here.store.getState().chatRecordsStreamInvalidationSeq;

      lose();

      expect(here.store.getState().scopedChatListStamp).toBeNull();
      expect(here.store.getState().chatRecordsStreamInvalidationSeq).toBe(
        before + 1,
      );
      expect(there.store.getState().scopedChatListStamp).not.toBeNull();
      expect(there.store.getState().chatRecordsStreamInvalidationSeq).toBe(0);
    },
  );

  it("fences both the loss and the fresh open of a same-object reconnect, and a fresh cut between them holds", async () => {
    render(<MountUnderQueries />);
    const task = await warmStamped("epic-here", "host-A", 1);
    const start = task.store.getState().chatRecordsStreamInvalidationSeq;

    emitStatus("reconnecting", null, null);
    expect(task.store.getState().chatRecordsStreamInvalidationSeq).toBe(
      start + 1,
    );
    const fresh = listUnarchived(
      task.store,
      [lookupRow("a", { revision: 2 })],
      unarchivedStamp("E", 2),
    );
    await applyScoped(task.store, fresh);
    expect(task.store.getState().scopedChatListStamp).toEqual(fresh.stamp);

    emitStatus("open", null, null);
    expect(task.store.getState().chatRecordsStreamInvalidationSeq).toBe(
      start + 2,
    );
    expect(task.store.getState().scopedChatListStamp).toBeNull();
  });

  it("keeps the stamp across a held reconnect and a continued open", async () => {
    render(<MountUnderQueries />);
    const task = await warmStamped("epic-here", "host-A", 1);
    const stamp = task.store.getState().scopedChatListStamp;
    const before = task.store.getState().chatRecordsStreamInvalidationSeq;

    emitStatus("reconnecting", null, "held");
    emitStatus("open", null, "continued");

    expect(task.store.getState().scopedChatListStamp).toEqual(stamp);
    expect(task.store.getState().chatRecordsStreamInvalidationSeq).toBe(before);
  });

  it("advances the fence for a routed delta that jumps the list revision from E1 to E3, though its stale row does not overwrite the projected one", async () => {
    render(<MountUnderQueries />);
    const task = await warmStamped("epic-here", "host-A", 1);
    const before = task.store.getState().chatRecordsStreamInvalidationSeq;

    emit(
      {
        kind: "upsert",
        epicId: "epic-here",
        record: record({
          chatId: "a",
          revision: 0,
          originHostId: "host-1",
          title: "stale title",
        }),
      },
      { epoch: "E", revision: 3 },
    );

    expect(task.store.getState().chats.byId.a.title).toBe("a");
    expect(task.store.getState().scopedChatListStamp).toBeNull();
    expect(task.store.getState().chatRecordsStreamInvalidationSeq).toBe(
      before + 1,
    );
  });

  it("ignores a replaced client's callbacks", async () => {
    vi.useFakeTimers();
    try {
      render(<MountUnderQueries />);
      const stale = streamState.opened.at(0);
      if (stale === undefined) throw new Error("no stream opened");
      emitStatus("closed", fatalClose("UNAUTHORIZED"), null);
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(streamState.opened).toHaveLength(2);
      const task = await warmStamped("epic-here", "host-A", 1);
      const stamp = task.store.getState().scopedChatListStamp;
      const before = task.store.getState().chatRecordsStreamInvalidationSeq;

      act(() => {
        stale.emitInvalid();
        stale.emitStatus("reconnecting", null, null);
      });

      expect(task.store.getState().scopedChatListStamp).toEqual(stamp);
      expect(task.store.getState().chatRecordsStreamInvalidationSeq).toBe(
        before,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { coverage: "unarchived" as const },
    { coverage: "whole" as const },
  ])(
    "recovers on the same stream after a recoverable team-admission close with $coverage coverage, applying a fresh row before any replacement",
    async ({ coverage }) => {
      render(<MountUnderQueries />);
      const task =
        coverage === "unarchived"
          ? await warmStamped("epic-here", "host-A", 1)
          : openEpic("epic-here", "host-A");
      task.store.setState({ chatListCoverage: coverage });
      const wrappers = streamState.opened.length;

      emitStatus("closed", fatalClose("TEAM_MEMBERSHIP_REQUIRED"), null);
      expect(task.store.getState().scopedChatListStamp).toBeNull();
      expect(streamState.opened).toHaveLength(wrappers);

      emitStatus("reconnecting", null, null);
      emitStatus("open", null, null);
      emit(
        {
          kind: "upsert",
          epicId: "epic-here",
          record: record({
            chatId: "fresh",
            revision: 1,
            originHostId: "host-1",
            title: "after admission",
          }),
        },
        STAMP,
      );

      expect(task.store.getState().chats.byId.fresh.title).toBe(
        "after admission",
      );
      expect(streamState.opened).toHaveLength(wrappers);
    },
  );

  it("leaves a whole-coverage task's fence alone", () => {
    render(<MountUnderQueries />);
    const whole = openEpic("epic-whole", "host-A");
    whole.store.setState({ chatListCoverage: "whole" });

    emitStatus("reconnecting", null, null);
    emitInvalid();

    expect(whole.store.getState().chatRecordsStreamInvalidationSeq).toBe(0);
    expect(whole.store.getState().scopedChatListStamp).toBeNull();
  });
});

/**
 * A task's list read as its unarchived rows first, with the switch on
 * (`UNARCHIVED_FIRST_LIST_ENABLED`): which hosts are asked for it, what the
 * read sends and how its answer is held, and what keeps a whole list and a
 * scoped one from standing in for each other across a change of coverage or
 * host. With the switch off, the whole read is unchanged: that guard is in
 * `record-list-revision-gating.test.tsx`.
 *
 * Real `QueryClient`, `HostClient` over `MockHostMessenger`, a real open-epic
 * store and the real chat record hook, as in that file; `MockHostMessenger`
 * records the params of every dispatch, which is how the wire is asserted.
 * Polls are driven by invalidating the method's reads, which holds the stamp;
 * a mutation's invalidation (`invalidateEpicChatRecords`) asks for a snapshot.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import {
  focusManager,
  QueryClientProvider,
  type QueryClient,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  renderHook,
  type RenderHookResult,
} from "@testing-library/react";
import type {
  RecordListStamp,
  RecordListRecencyPatch,
} from "@traycer/protocol/host/epic/record-list-revision";
import {
  chatRecordSummaryStreamV115Schema,
  type ChatRecordSummaryV116,
  type UnarchivedRecordListStamp,
} from "@traycer/protocol/host/epic/chat-records";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { createAppQueryClient } from "@/lib/query-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useAuthStore } from "@/stores/auth/auth-store";
import { signInLookupViewer } from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  invalidateEpicChatRecords,
  useEpicSyncChatRecords,
} from "@/hooks/chats/use-epic-chat-records";
import { botDeletePlan } from "@/lib/task-bots/bot-delete-guard";
import { selectNestedAgentsKnown } from "@/lib/epic-tree-cascade";
import { listedAgentMatch } from "@/components/chat/located-agent-open";

const EPIC_ID = "epic-unarchived-first";
const VIEWER_ID = "viewer-1";
const HOST_ID = mockLocalHostEntry.hostId;
const OTHER_HOST_ID = mockRemoteHostEntry.hostId;
const POOL = poolHostDirectoryEntry("wss://pool.invalid/rpc");

type ChatListRequest = RequestOfMethod<HostRpcRegistry, "epic.listChatRecords">;
type ChatListResponse = ResponseOfMethod<
  HostRpcRegistry,
  "epic.listChatRecords"
>;

// The switch is a constant of the build; this file is the one that reads it on.
vi.mock("@/hooks/chats/unarchived-first-list-switch", () => ({
  UNARCHIVED_FIRST_LIST_ENABLED: true,
}));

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

function chatRow(
  overrides: Partial<ChatRecordSummaryV116>,
): ChatRecordSummaryV116 {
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
    ownerEpoch: 0,
    parentKind: "none",
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    ...overrides,
  };
}

function recordStamp(revision: number): RecordListStamp {
  return { epoch: "E", revision, touchRevision: 0 };
}

function unarchivedStamp(revision: number): UnarchivedRecordListStamp {
  return { scope: "unarchived", cutAt: recordStamp(revision) };
}

/** An unarchived snapshot cut in `epoch`: another epoch than the one applied replaces the held list. */
function unarchivedSnapshotIn(
  epoch: string,
  rows: readonly ChatRecordSummaryV116[],
  revision: number,
): ChatListResponse {
  return {
    kind: "unarchivedSnapshot",
    publicationRedirectRevision: null,
    listStamp: {
      scope: "unarchived",
      cutAt: { epoch, revision, touchRevision: 0 },
    },
    chats: [...rows],
  };
}

function unarchivedSnapshot(
  rows: readonly ChatRecordSummaryV116[],
  revision: number,
): ChatListResponse {
  return unarchivedSnapshotIn("E", rows, revision);
}

function unarchivedUnchanged(
  revision: number,
  touched: readonly RecordListRecencyPatch[],
): ChatListResponse {
  return {
    kind: "unarchivedUnchanged",
    publicationRedirectRevision: null,
    listStamp: unarchivedStamp(revision),
    touched: [...touched],
  };
}

function wholeSnapshot(
  rows: readonly ChatRecordSummaryV116[],
  revision: number,
): ChatListResponse {
  return {
    kind: "snapshot",
    publicationRedirectRevision: null,
    listStamp: recordStamp(revision),
    chats: [...rows],
  };
}

/** Negotiates `epic.listChatRecords` at `major.minor` for `hostId`. */
function negotiate(hostId: string, major: number, minor: number): void {
  recordNegotiatedHostManifest(hostId, {
    "epic.listChatRecords": { major, minor },
  });
}

function newSession(): OpenedStoreForTest {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Epic unarchived first",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: VIEWER_ID,
    factories: lanes.factories,
    writeCommand: null,
  });
  lanes.serve(
    laneTask({ title: "Epic unarchived first", permissionRole: "editor" }),
  );
  return handle;
}

interface Fixture {
  readonly queryClient: QueryClient;
  readonly handle: OpenedStoreForTest;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly impl: {
    current: (
      params: ChatListRequest,
    ) => ChatListResponse | Promise<ChatListResponse>;
  };
  /** The session's host client: the one the hook reads, which a case may swap. */
  readonly session: { client: HostClient<HostRpcRegistry> };
  readonly clients: {
    readonly local: HostClient<HostRpcRegistry>;
    readonly other: HostClient<HostRpcRegistry>;
    readonly pool: HostClient<HostRpcRegistry> | null;
  };
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

function createFixture(): Fixture {
  const impl: Fixture["impl"] = {
    current: () => unarchivedSnapshot([], 1),
  };
  const queryClient = createAppQueryClient();
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retryDelay: 0 },
  });
  const requestSeq = { value: 0 };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestSeq.value += 1;
      return `req-${String(requestSeq.value)}`;
    },
    handlers: {
      "epic.listChatRecords": (params) => impl.current(params),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => {
      if (hostId === mockLocalHostEntry.hostId) return mockLocalHostEntry;
      if (hostId === mockRemoteHostEntry.hostId) return mockRemoteHostEntry;
      return POOL !== null && hostId === POOL.hostId ? POOL : null;
    },
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const clients = {
    local: spine.createRequester(mockLocalHostEntry),
    other: spine.createRequester(mockRemoteHostEntry),
    pool: POOL === null ? null : spine.createRequester(POOL),
  };
  runtime.client = clients.local;
  const handle = newSession();
  const session = { client: clients.local };
  negotiate(HOST_ID, 1, 17);
  negotiate(OTHER_HOST_ID, 1, 17);
  return {
    queryClient,
    handle,
    messenger,
    impl,
    session,
    clients,
    Wrapper: (props) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          EpicSessionContext.Provider,
          { value: handle },
          createElement(
            EpicSessionHostClientContext.Provider,
            { value: session.client },
            props.children,
          ),
        ),
      ),
  };
}

let fixture: Fixture;

function useRecordSync(): void {
  useEpicSyncChatRecords(EPIC_ID);
}

type MountedView = RenderHookResult<void, unknown>;

function mount(): MountedView {
  return renderHook(useRecordSync, { wrapper: fixture.Wrapper });
}

function store() {
  return fixture.handle.store;
}

function calls(): ChatListRequest[] {
  return fixture.messenger.calls
    .filter((call) => call.method === "epic.listChatRecords")
    .map((call) => call.params as ChatListRequest);
}

/** The reads that asked for the unarchived rows, and the whole list, in the order sent. */
function selectKinds(): Array<"unarchived" | "whole"> {
  return calls().map((call) =>
    call.select?.kind === "unarchived" ? "unarchived" : "whole",
  );
}

/** The stamp a read sent with its unarchived select, `"none"` for a read that asks for the whole list. */
function unarchivedStampSent(
  call: ChatListRequest,
): UnarchivedRecordListStamp | null | "none" {
  return call.select?.kind === "unarchived"
    ? call.select.knownRevision
    : "none";
}

/** Each read sent, as one line, so a failed count shows what was asked. */
function sentSummaries(): string[] {
  return calls().map((call) => {
    if (call.select?.kind !== "unarchived") return "whole";
    const stamp = call.select.knownRevision;
    return stamp === null
      ? "unarchived, no stamp"
      : `unarchived, stamp ${stamp.cutAt.epoch}/${String(stamp.cutAt.revision)}`;
  });
}

/** The list poll's refetch: a held stamp goes out. */
function repoll(): void {
  void fixture.queryClient.invalidateQueries({
    queryKey: hostQueryKeys.methodScope(HOST_ID, "epic.listChatRecords"),
  });
}

/**
 * Re-checks `assertion` on every store write, request phase and query-cache
 * event until it holds, so a wait ends at the event that satisfies it.
 */
async function waitFor(assertion: () => void): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let lastError = new Error("no event satisfied the assertion");
    const stops: Array<() => void> = [];
    const stop = (): void => {
      clearTimeout(timeout);
      for (const unsubscribe of stops) unsubscribe();
    };
    const check = (): void => {
      try {
        assertion();
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        return;
      }
      stop();
      resolve();
    };
    stops.push(
      store().subscribe(check),
      fixture.messenger.subscribe(check),
      fixture.queryClient.getQueryCache().subscribe(check),
    );
    const timeout = setTimeout(() => {
      stop();
      reject(lastError);
    }, 2_000);
    check();
  });
}

/** Settles when `count` list reads have reached the host. */
async function whenReadsSent(count: number): Promise<void> {
  await waitFor(() => {
    expect(calls()).toHaveLength(count);
  });
}

/** Past the worker's publication of what the hook has applied. */
async function settled(): Promise<void> {
  await fixture.handle.flush();
  await act(async () => {
    await Promise.resolve();
  });
}

/** `tabs` tabs of the task mounted, the first answer applied, its stamp held and its facts settled. */
async function mountedTabsWithFirstAnswer(
  rows: readonly ChatRecordSummaryV116[],
  tabs: number,
): Promise<MountedView> {
  fixture.impl.current = () => unarchivedSnapshot(rows, 1);
  const view = mount();
  for (let tab = 1; tab < tabs; tab += 1) mount();
  await waitFor(() => {
    expect(store().getState().scopedChatListStamp).toEqual(unarchivedStamp(1));
  });
  await settled();
  return view;
}

/** The first answer applied, its stamp held and its facts settled. */
function mountedWithFirstAnswer(
  rows: readonly ChatRecordSummaryV116[],
): Promise<MountedView> {
  return mountedTabsWithFirstAnswer(rows, 1);
}

interface ReadGate {
  readonly release: () => void;
  /** Settles when the first matching read is out and held. */
  readonly whenHeld: Promise<void>;
}

/** Holds the first read that `matches`, and answers it and every other by `impl` as it was. */
function holdReadsWhere(
  matches: (params: ChatListRequest) => boolean,
  answer: ChatListResponse,
): ReadGate {
  const base = fixture.impl.current;
  const gate = Promise.withResolvers<void>();
  const out = Promise.withResolvers<void>();
  let held = 0;
  fixture.impl.current = async (params) => {
    if (held > 0 || !matches(params)) return base(params);
    held += 1;
    out.resolve();
    await gate.promise;
    return answer;
  };
  return {
    release: () => gate.resolve(),
    whenHeld: out.promise,
  };
}

/** The rows the hook gives the store, per kind of list, in order. */
function watchAppliedRows(): {
  readonly scoped: string[][];
  readonly whole: string[][];
} {
  const scoped: string[][] = [];
  const whole: string[][] = [];
  const state = store().getState();
  store().setState({
    applyScopedChatListSnapshot: (answer) => {
      scoped.push(answer.records.map((row) => row.chatId));
      return state.applyScopedChatListSnapshot(answer);
    },
    applyChatRecordSnapshot: (snapshot) => {
      whole.push(snapshot.rows.map((row) => row.chatId));
      state.applyChatRecordSnapshot(snapshot);
    },
  });
  return { scoped, whole };
}

/** Whether each scoped snapshot the hook handed the store was taken, in the order it settled. */
function watchScopedOutcomes(): boolean[] {
  const outcomes: boolean[] = [];
  const state = store().getState();
  store().setState({
    applyScopedChatListSnapshot: (answer) => {
      const applied = state.applyScopedChatListSnapshot(answer);
      void applied.then((taken) => {
        outcomes.push(taken);
      });
      return applied;
    },
  });
  return outcomes;
}

/** Each whole-list confirmation the hook asks for: its result and what was proven when it settled. */
function watchConfirmations(): {
  readonly invoked: () => number;
  readonly settled: Array<{ whole: boolean; proven: string }>;
  readonly whenSettled: (count: number) => Promise<void>;
} {
  const invoked = { count: 0 };
  const results: Array<{ whole: boolean; proven: string }> = [];
  const waiters: Array<{ count: number; resolve: () => void }> = [];
  const confirm = store().getState().confirmWholeChatListCoverage;
  store().setState({
    confirmWholeChatListCoverage: (epoch, dispatchSeq) => {
      invoked.count += 1;
      const confirming = confirm(epoch, dispatchSeq);
      void confirming.then((whole) => {
        results.push({ whole, proven: store().getState().chatListCoverage });
        for (const waiter of waiters) {
          if (results.length >= waiter.count) waiter.resolve();
        }
      });
      return confirming;
    },
  });
  return {
    invoked: () => invoked.count,
    settled: results,
    whenSettled: (count) =>
      results.length >= count
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            waiters.push({ count, resolve });
          }),
  };
}

function holdWorkerReads(): {
  readonly release: () => void;
  /** Settles when the first worker read is held at the bridge. */
  readonly whenHeld: Promise<void>;
} {
  const out = Promise.withResolvers<void>();
  const release = fixture.handle.holdMainFramesFrom((message) => {
    const matches =
      isMainToWorkerFrame(message) &&
      message.frame === "call" &&
      message.call.kind === "chat-creations/read";
    if (matches) out.resolve();
    return matches;
  });
  return { release, whenHeld: out.promise };
}

function archivedStreamRecord(chatId: string) {
  const {
    docResident: _home,
    evicted: _evicted,
    ...record
  } = chatRow({
    chatId,
    archived: true,
    archivedAt: 3,
  });
  return chatRecordSummaryStreamV115Schema.parse(record);
}

/** A later revision of a row the task holds: a complete frame, which introduces nothing unstated. */
function revisedStreamRecord(chatId: string, revision: number) {
  const {
    docResident: _home,
    evicted: _evicted,
    ...record
  } = chatRow({
    chatId,
    revision,
    updatedAt: revision + 3,
  });
  return chatRecordSummaryStreamV115Schema.parse(record);
}

/** A complete stream frame for a held row, taken by the record table and the chat references both. */
function applyCompleteFrame(
  chatId: string,
  revision: number,
  viewerId: string,
): void {
  const frame = {
    kind: "upsert",
    epicId: EPIC_ID,
    record: revisedStreamRecord(chatId, revision),
  } as const;
  store().getState().applyChatRecordDeltas([frame]);
  store().getState().applyChatRecordRefDeltas([frame], viewerId);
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
  fixture = createFixture();
});

afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  cleanup();
  fixture.handle.store.getState().dispose();
  runtime.client = null;
  getOpenEpicRegistry().disposeAll();
  resetHostConnectionRegistryForTest();
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("a host that negotiated @1.17, with the switch on", () => {
  it("asks for the unarchived rows first, and applies the snapshot through the scoped path", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);

    const [first] = calls();
    expect(first.select).toEqual({ kind: "unarchived", knownRevision: null });
    expect(first.knownRevision).toBeNull();
    const state = store().getState();
    expect(state.requestedChatListCoverage).toBe("unarchived");
    expect(state.chatListCoverage).toBe("unarchived");
    expect(state.chatListCoverageEpoch).toBe(1);
    expect(state.chats.byId["chat-a"]).toBeDefined();
    expect(state.chatRecordListAuthoritative).toBe(true);

    view.unmount();
  });

  it("sends the held unarchived stamp with the next poll, and none at the top level", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    fixture.impl.current = () => unarchivedUnchanged(2, []);

    repoll();

    await waitFor(() => {
      expect(calls()).toHaveLength(2);
    });
    expect(calls()[1].select).toEqual({
      kind: "unarchived",
      knownRevision: unarchivedStamp(1),
    });
    expect(calls()[1].knownRevision).toBeNull();

    view.unmount();
  });

  it("sends no held stamp after a mutation invalidated the list, which asks for a snapshot", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    expect(store().getState().scopedChatListStamp).toEqual(unarchivedStamp(1));
    fixture.impl.current = () =>
      unarchivedSnapshot([chatRow({ chatId: "chat-a" })], 2);

    act(() => {
      invalidateEpicChatRecords(fixture.queryClient, HOST_ID);
    });

    await waitFor(() => {
      expect(calls()).toHaveLength(2);
    });
    expect(unarchivedStampSent(calls()[1])).toBeNull();

    view.unmount();
  });

  it("applies an unchanged answer's touch to a held archived row, and keeps the rows", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    // An archived row the task holds, which the unarchived list never states.
    // The stream's frame drops the held stamp, so the next read is a snapshot.
    act(() => {
      store()
        .getState()
        .applyChatRecordDeltas([
          {
            kind: "upsert",
            epicId: EPIC_ID,
            record: archivedStreamRecord("chat-z"),
          },
        ]);
    });
    fixture.impl.current = () =>
      unarchivedSnapshot([chatRow({ chatId: "chat-a" })], 2);
    repoll();
    await waitFor(() => {
      expect(store().getState().scopedChatListStamp).toEqual(
        unarchivedStamp(2),
      );
    });
    await settled();
    fixture.impl.current = () =>
      unarchivedUnchanged(3, [
        { id: "chat-z", ownerUserId: VIEWER_ID, updatedAt: 99, revision: 5 },
      ]);

    repoll();

    await waitFor(() => {
      expect(store().getState().chats.byId["chat-z"]?.updatedAt).toBe(99);
    });
    const touchRead = calls().at(-1);
    if (touchRead === undefined) throw new Error("no read was sent");
    expect(unarchivedStampSent(touchRead)).toEqual(unarchivedStamp(2));
    expect(store().getState().chats.allIds).toEqual(
      expect.arrayContaining(["chat-a", "chat-z"]),
    );

    view.unmount();
  });

  /** An `unarchivedUnchanged` reply held in flight while `overtake` moves the store, then released. */
  async function overtakenUnchanged(
    overtake: () => void,
    tabs: number,
  ): Promise<{ readonly view: MountedView }> {
    const view = await mountedTabsWithFirstAnswer(
      [chatRow({ chatId: "chat-a" })],
      tabs,
    );
    fixture.impl.current = () =>
      unarchivedSnapshot([chatRow({ chatId: "chat-a" })], 3);
    const gate = holdReadsWhere(
      (params) => params.select?.kind === "unarchived",
      unarchivedUnchanged(2, [
        { id: "chat-a", ownerUserId: VIEWER_ID, updatedAt: 99, revision: 5 },
      ]),
    );
    repoll();
    await gate.whenHeld;
    expect(unarchivedStampSent(calls()[1])).toEqual(unarchivedStamp(1));
    overtake();
    gate.release();
    return { view };
  }

  async function expectOvertakenReplyRefused(
    view: MountedView,
    rowUpdatedAt: number | null,
  ): Promise<void> {
    await waitFor(() => {
      expect(store().getState().scopedChatListStamp).toEqual(
        unarchivedStamp(3),
      );
    });
    expect(calls()).toHaveLength(3);
    expect(unarchivedStampSent(calls()[2])).toBeNull();
    // The reply's touch (updatedAt 99) is never applied.
    expect(store().getState().chats.byId["chat-a"]?.updatedAt).not.toBe(99);
    if (rowUpdatedAt !== null) {
      expect(store().getState().chats.byId["chat-a"]?.updatedAt).toBe(
        rowUpdatedAt,
      );
    }
    view.unmount();
  }

  it("does not apply an unchanged reply a complete stream frame overtook, and asks again with no stamp", async () => {
    const { view } = await overtakenUnchanged(() => {
      const before = store().getState().chatDeltaIncompleteSeq;
      // The frame is for a row the task holds, so it takes whole and moves no
      // incomplete counter: only the stream invalidation overtakes the reply.
      act(() => {
        applyCompleteFrame("chat-a", 2, VIEWER_ID);
      });
      expect(store().getState().chatDeltaIncompleteSeq).toBe(before);
      // The held read is still the only one out, and the frame dropped the stamp.
      expect(calls()).toHaveLength(2);
      expect(store().getState().scopedChatListStamp).toBeNull();
    }, 1);

    await expectOvertakenReplyRefused(view, null);
  });

  it("asks again with no stamp, before the old reply is released, when a delta the store took incomplete lands while a stamped read is out (the gap refetch)", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    fixture.impl.current = () =>
      unarchivedSnapshot([chatRow({ chatId: "chat-a" })], 3);
    const gate = holdReadsWhere(
      (params) => params.select?.kind === "unarchived",
      unarchivedUnchanged(2, [
        { id: "chat-a", ownerUserId: VIEWER_ID, updatedAt: 99, revision: 5 },
      ]),
    );
    repoll();
    await gate.whenHeld;
    expect(unarchivedStampSent(calls()[1])).toEqual(unarchivedStamp(1));

    store().setState((s) => ({
      chatDeltaIncompleteSeq: s.chatDeltaIncompleteSeq + 1,
    }));
    // The replacement is asked for while the old reply is still held: only the gap effect can send it.
    await whenReadsSent(3);
    expect(unarchivedStampSent(calls()[2])).toBeNull();
    gate.release();

    await waitFor(() => {
      expect(store().getState().scopedChatListStamp).toEqual(
        unarchivedStamp(3),
      );
    });
    await waitFor(() => {
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    expect(calls()).toHaveLength(3);
    expect(store().getState().chats.byId["chat-a"]?.updatedAt).toBe(2);
    view.unmount();
  });

  it("does not apply an unchanged reply an incomplete snapshot overtook, drops the held stamp, and asks again with no stamp", async () => {
    const { view } = await overtakenUnchanged(() => {
      store().setState((s) => ({
        chatSnapshotIncompleteSeq: s.chatSnapshotIncompleteSeq + 1,
      }));
      expect(store().getState().scopedChatListStamp).toEqual(
        unarchivedStamp(1),
      );
    }, 1);

    await expectOvertakenReplyRefused(view, 2);
  });

  it("re-asks once, not once per tab, when two tabs of the task share an overtaken unchanged reply", async () => {
    const { view } = await overtakenUnchanged(() => {
      store().setState((s) => ({
        chatSnapshotIncompleteSeq: s.chatSnapshotIncompleteSeq + 1,
      }));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    }, 2);

    // Past a second re-ask's dispatch, and short of the next poll.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    vi.useRealTimers();
    await expectOvertakenReplyRefused(view, 2);
    await settled();
    expect(calls()).toHaveLength(3);
  });

  it("neither records the redirect revision nor marks the list authoritative from an overtaken unchanged reply", async () => {
    const recorded: number[] = [];
    const marked: number[] = [];
    const { view } = await overtakenUnchanged(() => {
      const state = store().getState();
      const record = state.recordChatPublicationRedirectRevision;
      const mark = state.markChatRecordListAuthoritative;
      store().setState({
        recordChatPublicationRedirectRevision: (...args) => {
          recorded.push(args[2]);
          record(...args);
        },
        markChatRecordListAuthoritative: () => {
          marked.push(1);
          mark();
        },
        chatSnapshotIncompleteSeq: state.chatSnapshotIncompleteSeq + 1,
      });
    }, 1);

    // The repair's scoped snapshot is applied and its stamp held before either call is counted.
    await waitFor(() => {
      expect(store().getState().scopedChatListStamp).toEqual(
        unarchivedStamp(3),
      );
    });
    // Only the re-asked snapshot's answer reaches either; the overtaken reply's would be a second.
    expect(recorded).toHaveLength(1);
    expect(marked).toHaveLength(1);
    expect(store().getState().chats.byId["chat-a"]?.updatedAt).toBe(2);
    view.unmount();
  });

  it("asks for the unarchived rows only of a connection that negotiated @1.17, and the whole list of any", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    fixture.impl.current = () =>
      wholeSnapshot([chatRow({ chatId: "chat-a" })], 1);
    act(() => {
      negotiate(HOST_ID, 1, 16);
    });
    await waitFor(() => {
      expect(fixture.messenger.calls).toHaveLength(2);
    });

    const floors = fixture.messenger.calls.map(
      (call) => call.requiredHostMethodVersion,
    );
    expect(floors).toEqual([
      { method: "epic.listChatRecords", version: { major: 1, minor: 17 } },
      null,
    ]);

    view.unmount();
  });

  it.each([1, 2])(
    "refuses a replacement a stream frame overtook, asks again once, unstamped, and holds the new epoch's stamp, with %i tab(s) open",
    async (tabs) => {
      const view = await mountedTabsWithFirstAnswer(
        [chatRow({ chatId: "chat-a" })],
        tabs,
      );
      fixture.impl.current = () =>
        unarchivedSnapshotIn("E2", [chatRow({ chatId: "chat-a" })], 3);
      // Another epoch than the applied one: the answer replaces the list, so it is fenced on the refs.
      const gate = holdReadsWhere(
        (params) => params.select?.kind === "unarchived",
        unarchivedSnapshotIn("E2", [chatRow({ chatId: "chat-a" })], 2),
      );
      const outcomes = watchScopedOutcomes();
      repoll();
      await gate.whenHeld;
      const before = store().getState();
      const incompleteBefore = before.chatDeltaIncompleteSeq;
      const refsSeqBefore = before.chatRecordRefs.seq;

      // A complete frame for the held row: the table and the refs both take it.
      act(() => {
        applyCompleteFrame("chat-a", 2, VIEWER_ID);
      });
      await settled();
      expect(store().getState().chatDeltaIncompleteSeq).toBe(incompleteBefore);
      expect(store().getState().chatRecordRefs.seq).toBeGreaterThan(
        refsSeqBefore,
      );
      expect(sentSummaries()).toEqual([
        "unarchived, no stamp",
        "unarchived, stamp E/1",
      ]);
      gate.release();

      await waitFor(() => {
        expect(sentSummaries()).toHaveLength(3);
      });
      await waitFor(() => {
        expect(fixture.queryClient.isFetching()).toBe(0);
      });
      await settled();
      expect(sentSummaries()).toEqual([
        "unarchived, no stamp",
        "unarchived, stamp E/1",
        "unarchived, no stamp",
      ]);
      expect(outcomes[0]).toBe(false);
      expect(outcomes.at(-1)).toBe(true);
      expect(store().getState().scopedChatListStamp).toEqual({
        scope: "unarchived",
        cutAt: { epoch: "E2", revision: 3, touchRevision: 0 },
      });
      expect(store().getState().chatRecordListFailed).toBe(false);

      view.unmount();
    },
  );
});

describe("a whole answer read before an apply that held a row back", () => {
  /**
   * Answers the whole list and, from inside the handler (after the request's
   * fence was captured), applies a complete frame for the held row at the
   * revision the answer carries: the worker's request-time fence skips that
   * row, so the incomplete counter moves for real. Once per `skips` entry.
   */
  function wholeReadsFencedByFrames(skips: number): void {
    const answered = { whole: 0 };
    fixture.impl.current = (params) => {
      if (params.select !== undefined) {
        return unarchivedSnapshot([chatRow({ chatId: "chat-a" })], 1);
      }
      answered.whole += 1;
      const revision = 7 + 2 * answered.whole;
      if (answered.whole <= skips) {
        applyCompleteFrame("chat-a", revision, VIEWER_ID);
      }
      return wholeSnapshot(
        [chatRow({ chatId: "chat-a", revision, updatedAt: revision + 3 })],
        answered.whole,
      );
    };
  }

  it("is not proven whole while the fence skipped a row, and its one repair, asked at once and unstamped, projects the newer row and proves it", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    const repairHeld = Promise.withResolvers<void>();
    const repairGate = Promise.withResolvers<void>();
    const answered = { whole: 0 };
    fixture.impl.current = async (params) => {
      if (params.select !== undefined) {
        return unarchivedSnapshot([chatRow({ chatId: "chat-a" })], 1);
      }
      answered.whole += 1;
      if (answered.whole === 1) {
        applyCompleteFrame("chat-a", 9, VIEWER_ID);
        return wholeSnapshot(
          [chatRow({ chatId: "chat-a", revision: 9, updatedAt: 12 })],
          1,
        );
      }
      repairHeld.resolve();
      await repairGate.promise;
      return wholeSnapshot(
        [
          chatRow({
            chatId: "chat-a",
            revision: 10,
            updatedAt: 13,
            archived: true,
            archivedAt: 4,
          }),
        ],
        2,
      );
    };
    const counterBefore = store().getState().chatSnapshotIncompleteSeq;

    act(() => {
      negotiate(HOST_ID, 1, 16);
    });
    await repairHeld.promise;

    // The first whole answer was skipped by the fence, for real, so it did not prove the list.
    expect(store().getState().chatSnapshotIncompleteSeq).toBeGreaterThan(
      counterBefore,
    );
    expect(store().getState().chatListCoverage).toBe("unarchived");
    expect(selectKinds()).toEqual(["unarchived", "whole", "whole"]);
    expect(calls()[2].knownRevision).toBeNull();
    expect(store().getState().chats.byId["chat-a"]?.archivedAt).toBeNull();
    repairGate.resolve();
    await waitFor(() => {
      expect(store().getState().chatListCoverage).toBe("whole");
    });
    // Only the repair carries the archived row at revision 10.
    expect(store().getState().chats.byId["chat-a"]?.archivedAt).toBe(4);
    view.unmount();
  });

  it("leaves the epoch's one re-ask to the new viewer's held-back answer, and the old viewer's stale confirmation neither dispatches nor claims it", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    const answers = { whole: 0 };
    fixture.impl.current = (params) => {
      if (params.select !== undefined) {
        return unarchivedSnapshot([chatRow({ chatId: "chat-a" })], 1);
      }
      answers.whole += 1;
      return wholeSnapshot([chatRow({ chatId: "chat-a" })], answers.whole);
    };
    const confirmations = watchConfirmations();
    const workerReads = holdWorkerReads();
    act(() => {
      negotiate(HOST_ID, 1, 16);
    });
    await workerReads.whenHeld;
    expect(confirmations.invoked()).toBe(1);
    // The next whole read is the new viewer's own, held in flight.
    const viewerBRead = holdReadsWhere(
      (params) => params.select === undefined,
      wholeSnapshot([chatRow({ chatId: "chat-a" })], 2),
    );
    act(() => {
      signInLookupViewer("someone-else");
    });
    await viewerBRead.whenHeld;
    // A row is held back from the store while the new viewer's read is out.
    store().setState((s) => ({
      chatSnapshotIncompleteSeq: s.chatSnapshotIncompleteSeq + 1,
    }));

    workerReads.release();

    await confirmations.whenSettled(1);
    expect(confirmations.settled).toEqual([
      { whole: false, proven: "unarchived" },
    ]);
    await settled();
    // The old viewer's stale confirmation neither dispatched a read nor claimed
    // the epoch's one re-ask: only its own whole read and the held one were sent.
    expect(selectKinds().filter((kind) => kind === "whole")).toHaveLength(2);
    expect(confirmations.invoked()).toBe(1);

    viewerBRead.release();

    await waitFor(() => {
      expect(store().getState().chatListCoverage).toBe("whole");
    });
    // The new viewer's own confirmation fails, and its one re-ask proves the list.
    expect(confirmations.settled).toEqual([
      { whole: false, proven: "unarchived" },
      { whole: false, proven: "unarchived" },
      { whole: true, proven: "whole" },
    ]);
    expect(selectKinds().filter((kind) => kind === "whole")).toHaveLength(3);
    view.unmount();
  });

  it("is asked for once more only once in an epoch, then left to the poll", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    wholeReadsFencedByFrames(2);
    const confirmations = watchConfirmations();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => {
      negotiate(HOST_ID, 1, 16);
    });
    // Past a second repair's dispatch, and short of the next poll.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await confirmations.whenSettled(2);

    // Both confirmations failed; the second is not repaired in this epoch.
    expect(confirmations.settled.map((entry) => entry.whole)).toEqual([
      false,
      false,
    ]);
    expect(fixture.queryClient.isFetching()).toBe(0);
    expect(selectKinds()).toEqual(["unarchived", "whole", "whole"]);
    expect(store().getState().chatListCoverage).toBe("unarchived");

    view.unmount();
  });

  it("asks for nothing more when the session ended while the widening confirmation was out", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    wholeReadsFencedByFrames(1);
    const confirmations = watchConfirmations();
    const workerReads = holdWorkerReads();
    act(() => {
      negotiate(HOST_ID, 1, 16);
    });
    await workerReads.whenHeld;

    // The real path that ends a session: the transport is detached.
    act(() => {
      store().getState().detachTransport();
    });
    expect(store().getState().writeSessionEnded).toBe(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    workerReads.release();
    // Past a repair's dispatch, and short of the next poll.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await confirmations.whenSettled(1);

    // The confirmation failed, and with the session over nothing was asked for again.
    expect(confirmations.settled[0]?.whole).toBe(false);
    expect(fixture.queryClient.isFetching()).toBe(0);
    expect(selectKinds().filter((kind) => kind === "whole")).toHaveLength(1);
    view.unmount();
  });
});

describe("a host asked for the whole list although the switch is on", () => {
  async function mountAndExpectWhole(): Promise<void> {
    fixture.impl.current = () =>
      wholeSnapshot([chatRow({ chatId: "chat-a" })], 1);
    const view = mount();
    await waitFor(() => {
      expect(store().getState().chats.byId["chat-a"]).toBeDefined();
    });
    expect(selectKinds()).toEqual(["whole"]);
    expect(calls()[0].select).toBeUndefined();
    expect(store().getState().requestedChatListCoverage).toBe("whole");
    expect(store().getState().chatListCoverage).toBe("whole");
    view.unmount();
  }

  it("at @1.12, below the select read", async () => {
    negotiate(HOST_ID, 1, 16);

    await mountAndExpectWhole();
  });

  it("at major 2, whatever its minor", async () => {
    negotiate(HOST_ID, 2, 17);

    await mountAndExpectWhole();
  });

  it("with no negotiated version", async () => {
    resetNegotiatedManifests();

    await mountAndExpectWhole();
  });

  it("for the pool, though it negotiated @1.17", async () => {
    const pool = fixture.clients.pool;
    if (pool === null || POOL === null) throw new Error("no pool entry");
    negotiate(POOL.hostId, 1, 17);
    fixture.session.client = pool;

    await mountAndExpectWhole();
  });
});

describe("a whole refresh while the list proven is the unarchived rows", () => {
  const unheldArchived: ReferencedAgent = {
    identity: {
      taskId: EPIC_ID,
      chatId: "archived-x",
      ownerUserId: VIEWER_ID,
    },
    ownerHostId: HOST_ID,
    publicId: "agt-archived-x",
    title: "An archived agent",
  };

  const WITHDRAWN_X = {
    "withdrawn-x": { [HOST_ID]: { [VIEWER_ID]: "deleted" } },
  } as const;

  /** The first answer applied, some negative evidence recorded, and the list widened with its whole read held. */
  async function widenedWithWholeReadHeld(answer: ChatListResponse): Promise<{
    readonly view: MountedView;
    readonly gate: ReadGate;
  }> {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    const state = store().getState();
    state.recordAbsentChatIds(["gone-x"], state.absentIdsGeneration);
    store().setState({ chatRetractions: WITHDRAWN_X });
    const gate = holdReadsWhere(
      (params) => params.select === undefined,
      answer,
    );
    act(() => {
      negotiate(HOST_ID, 1, 16);
    });
    await gate.whenHeld;
    return { view, gate };
  }

  function expectStillProvenUnarchived(): void {
    const state = store().getState();
    expect(state.requestedChatListCoverage).toBe("whole");
    expect(state.chatListCoverage).toBe("unarchived");
    expect(state.absentIds.has("gone-x")).toBe(true);
    expect(state.chatRetractions).toEqual(WITHDRAWN_X);
    expect(selectNestedAgentsKnown(state)).toBe(false);
    expect(botDeletePlan(state, "chat-a").blocked).toBe("It is still loading.");
    expect(listedAgentMatch(state, unheldArchived, HOST_ID, null)).toBe(
      "pending",
    );
  }

  it("keeps the whole-only gates closed and the negative evidence until the whole list answers, then proves it whole only after the worker read", async () => {
    const { view, gate } = await widenedWithWholeReadHeld(
      wholeSnapshot([chatRow({ chatId: "chat-a" })], 1),
    );

    expectStillProvenUnarchived();
    const workerReads = holdWorkerReads();
    gate.release();
    await workerReads.whenHeld;
    expect(store().getState().chatListCoverage).toBe("unarchived");
    expect(selectNestedAgentsKnown(store().getState())).toBe(false);
    workerReads.release();
    await waitFor(() => {
      expect(store().getState().chatListCoverage).toBe("whole");
    });
    expect(
      listedAgentMatch(store().getState(), unheldArchived, HOST_ID, null),
    ).toBe("absent");

    view.unmount();
  });

  it("refuses a scoped answer dispatched before the widening", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    const gate = holdReadsWhere(
      (params) => params.select?.kind === "unarchived",
      unarchivedSnapshot([chatRow({ chatId: "chat-late" })], 2),
    );
    repoll();
    await gate.whenHeld;
    const applied = watchAppliedRows();

    act(() => {
      negotiate(HOST_ID, 1, 16);
    });
    gate.release();
    await waitFor(() => {
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    await settled();

    expect(applied.scoped).toEqual([]);
    expect(store().getState().chats.byId["chat-late"]).toBeUndefined();
    expect(store().getState().chatListCoverage).toBe("unarchived");

    view.unmount();
  });

  it("keeps the gates closed and the evidence when the whole refresh fails", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    const state = store().getState();
    state.recordAbsentChatIds(["gone-x"], state.absentIdsGeneration);
    store().setState({ chatRetractions: WITHDRAWN_X });
    const base = fixture.impl.current;
    fixture.impl.current = (params) => {
      if (params.select !== undefined) return base(params);
      throw new HostRpcError({
        code: "RPC_ERROR",
        message: "The record list is temporarily unavailable.",
        requestId: "req-whole-refresh-failed",
        method: "epic.listChatRecords",
        fatalDetails: null,
      });
    };

    act(() => {
      negotiate(HOST_ID, 1, 16);
    });

    await waitFor(() => {
      expect(store().getState().chatRecordListFailed).toBe(true);
    });
    expectStillProvenUnarchived();

    view.unmount();
  });
});

describe("an answer held across a change of coverage and back", () => {
  it("unarchived to whole to unarchived: the answer cached for the first epoch is refused, and asked for again", async () => {
    const view = await mountedWithFirstAnswer([
      chatRow({ chatId: "chat-stale" }),
    ]);
    fixture.impl.current = (params) =>
      params.select === undefined
        ? wholeSnapshot([chatRow({ chatId: "chat-whole" })], 1)
        : unarchivedSnapshot([chatRow({ chatId: "chat-fresh" })], 5);
    act(() => {
      negotiate(HOST_ID, 1, 16);
    });
    await waitFor(() => {
      expect(store().getState().chats.byId["chat-whole"]).toBeDefined();
    });
    await settled();
    const applied = watchAppliedRows();

    act(() => {
      negotiate(HOST_ID, 1, 17);
    });

    await waitFor(() => {
      expect(store().getState().scopedChatListStamp).toEqual(
        unarchivedStamp(5),
      );
    });
    expect(applied.scoped).toEqual([["chat-fresh"]]);
    expect(store().getState().chatListCoverageEpoch).toBe(3);
    expect(selectKinds()).toEqual(["unarchived", "whole", "unarchived"]);

    view.unmount();
  });

  it("whole to unarchived to whole: the whole answer cached for the first epoch is refused, asked for again and with no stamp", async () => {
    negotiate(HOST_ID, 1, 16);
    fixture.impl.current = () =>
      wholeSnapshot([chatRow({ chatId: "chat-stale" })], 7);
    const view = mount();
    await waitFor(() => {
      expect(store().getState().chats.byId["chat-stale"]).toBeDefined();
    });
    await settled();
    fixture.impl.current = () =>
      unarchivedSnapshot([chatRow({ chatId: "chat-scoped" })], 1);
    act(() => {
      negotiate(HOST_ID, 1, 17);
    });
    await waitFor(() => {
      expect(store().getState().scopedChatListStamp).toEqual(
        unarchivedStamp(1),
      );
    });
    await settled();
    fixture.impl.current = () =>
      wholeSnapshot([chatRow({ chatId: "chat-fresh" })], 8);
    const applied = watchAppliedRows();

    act(() => {
      negotiate(HOST_ID, 1, 16);
    });

    await waitFor(() => {
      expect(applied.whole).toEqual([["chat-fresh"]]);
    });
    expect(selectKinds()).toEqual(["whole", "unarchived", "whole"]);
    expect(calls()[2].knownRevision).toBeNull();
    // The first host recorded moves nothing, so whole, unarchived, whole is two moves.
    expect(store().getState().chatListCoverageEpoch).toBe(2);

    view.unmount();
  });
});

describe("the session's host changing under a mounted list", () => {
  it("moves the epoch, and applies none of the old host's answer that was out", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    expect(store().getState().chatListCoverageEpoch).toBe(1);
    const gate = holdReadsWhere(
      () => true,
      unarchivedSnapshot([chatRow({ chatId: "chat-from-old-host" })], 2),
    );
    repoll();
    await gate.whenHeld;
    fixture.impl.current = () =>
      unarchivedSnapshot(
        [chatRow({ chatId: "chat-b", originHostId: OTHER_HOST_ID })],
        1,
      );
    const applied = watchAppliedRows();

    fixture.session.client = fixture.clients.other;
    view.rerender();
    gate.release();

    await waitFor(() => {
      expect(store().getState().chats.byId["chat-b"]).toBeDefined();
    });
    await waitFor(() => {
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    await settled();
    expect(store().getState().chatListCoverageEpoch).toBe(2);
    expect(store().getState().chats.byId["chat-from-old-host"]).toBeUndefined();
    expect(applied.scoped).toEqual([["chat-b"]]);

    view.unmount();
  });

  it("refuses the answer the old host's read left when the list returns to it", async () => {
    const view = await mountedWithFirstAnswer([chatRow({ chatId: "chat-a" })]);
    const gate = holdReadsWhere(
      () => true,
      unarchivedSnapshot([chatRow({ chatId: "chat-from-old-host" })], 2),
    );
    repoll();
    await gate.whenHeld;
    fixture.impl.current = () =>
      unarchivedSnapshot(
        [chatRow({ chatId: "chat-b", originHostId: OTHER_HOST_ID })],
        1,
      );
    fixture.session.client = fixture.clients.other;
    view.rerender();
    await waitFor(() => {
      expect(store().getState().chats.byId["chat-b"]).toBeDefined();
    });
    gate.release();
    await waitFor(() => {
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    await settled();
    fixture.impl.current = () =>
      unarchivedSnapshot([chatRow({ chatId: "chat-a-again" })], 9);
    const applied = watchAppliedRows();

    fixture.session.client = fixture.clients.local;
    view.rerender();

    await waitFor(() => {
      expect(store().getState().chats.byId["chat-a-again"]).toBeDefined();
    });
    expect(applied.scoped).toEqual([["chat-a-again"]]);
    expect(store().getState().chatListCoverageEpoch).toBe(3);

    view.unmount();
  });
  it("on a 1.12 host asked for the whole list, refuses the answer cached for the old host when the list returns to it, and asks again with no stamp", async () => {
    negotiate(HOST_ID, 1, 16);
    negotiate(OTHER_HOST_ID, 1, 16);
    fixture.impl.current = () =>
      wholeSnapshot([chatRow({ chatId: "chat-a" })], 7);
    const view = mount();
    await waitFor(() => {
      expect(store().getState().chats.byId["chat-a"]).toBeDefined();
    });
    await settled();
    fixture.impl.current = () =>
      wholeSnapshot(
        [chatRow({ chatId: "chat-b", originHostId: OTHER_HOST_ID })],
        1,
      );
    fixture.session.client = fixture.clients.other;
    view.rerender();
    await waitFor(() => {
      expect(store().getState().chats.byId["chat-b"]).toBeDefined();
    });
    await settled();
    // Back to the first host: its cached answer is the one the list no longer asks for.
    const gate = holdReadsWhere(
      () => true,
      wholeSnapshot([chatRow({ chatId: "chat-a-fresh" })], 8),
    );
    const applied = watchAppliedRows();

    fixture.session.client = fixture.clients.local;
    view.rerender();
    await gate.whenHeld;
    await settled();

    expect(applied.whole).toEqual([]);
    expect(store().getState().chats.byId["chat-a"]).toBeUndefined();
    expect(calls().at(-1)?.knownRevision).toBeNull();
    gate.release();
    await waitFor(() => {
      expect(store().getState().chats.byId["chat-a-fresh"]).toBeDefined();
    });
    expect(applied.whole).toEqual([["chat-a-fresh"]]);
    expect(store().getState().chatListCoverageEpoch).toBe(2);

    view.unmount();
  });
});

describe("an answer a read of this coverage cannot receive", () => {
  async function expectReadFailed(): Promise<void> {
    const view = mount();
    await waitFor(() => {
      expect(store().getState().chatRecordListFailed).toBe(true);
    });
    expect(store().getState().chats.allIds).toEqual([]);
    expect(store().getState().chatRecordListAuthoritative).toBe(false);
    view.unmount();
  }

  it("fails an unarchived read answered `unarchivedUnchanged` when it sent no stamp", async () => {
    fixture.impl.current = () => unarchivedUnchanged(2, []);

    await expectReadFailed();
  });

  it("fails an unarchived read answered with a whole snapshot", async () => {
    fixture.impl.current = () =>
      wholeSnapshot([chatRow({ chatId: "chat-a" })], 1);

    await expectReadFailed();
  });

  it("fails a whole read answered with an unarchived snapshot", async () => {
    negotiate(HOST_ID, 1, 16);
    fixture.impl.current = () =>
      unarchivedSnapshot([chatRow({ chatId: "chat-a" })], 1);

    await expectReadFailed();
  });
});

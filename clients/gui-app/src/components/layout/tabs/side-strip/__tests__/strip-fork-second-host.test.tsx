import { useEffect, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import type { ChatForkEvent } from "@traycer/protocol/host/chat-fork/schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type { HostNotificationsIndicatorState } from "@traycer/protocol/host/notifications/contracts";
import { TabStripIndicatorScope } from "@/components/layout/tabs/tab-strip-indicator-scope";
import { useHeaderTabIndicators } from "@/components/layout/tabs/header-tab-presentation";
import { MobileStripFormContext } from "@/components/layout/tabs/mobile-strip-form-context";
import { TaskListChatIndicatorScope } from "@/components/layout/tabs/side-strip/task-summary-bots";
import {
  HOST_A,
  HOST_B,
  entryForHostId,
  feedMode,
  type TaskIndicatorChatsReply,
  resetTaskIndicatorChatsHosts,
  taskIndicatorChatsHosts,
} from "@/components/notifications/__tests__/chat-indicator-host-scopes-state";
import {
  fetchesSettled,
  lit,
} from "@/components/notifications/__tests__/chat-indicator-host-scopes-fixture";
import { useChatForkEventQuery } from "@/hooks/chats/use-chat-fork-queries";
import { ensureChatsHeld } from "@/lib/chats/ensure-chats-held";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import { useTaskLookups } from "@/hooks/chats/use-task-chat-lookups";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  clearNotificationIndicatorCaches,
  invalidateCompleteNotificationIndicators,
  invalidateNotificationIndicators,
} from "@/lib/notifications/notification-indicator-cache";
import {
  applyScoped,
  listUnarchived,
} from "@/lib/chats/__tests__/scoped-snapshot-fixture";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import { EMPTY_CHAT_RECORD_REFS } from "@/stores/epics/open-epic/chat-record-refs";
import {
  useLayoutStore,
  DEFAULT_LAYOUT_SNAPSHOT,
} from "@/stores/layout/layout-store";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  __getOpenEpicRegistryForTests,
  useLiveChatHostIdsForEpics,
} from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { HeaderTab } from "@/stores/tabs/types";
import {
  arrangeDiscovery,
  holdChats,
  ownedChat,
  DISCOVERY_EPIC,
  DISCOVERY_TAB_ID,
  resetDiscoveryState,
  type Arranged,
  type Coverage,
} from "@/hooks/chats/__tests__/task-indicator-discovery-fixture";
import { useStripTaskAgents, type StripTaskAgents } from "../strip-task-agents";
import { epicTab } from "./strip-sections-fixture";

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { ...actual, useHostBinding: state.fixtureHostBinding };
});
vi.mock("@/hooks/host/use-host-directory-reading", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-directory-reading")
    >();
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { ...actual, useHostDirectoryReading: state.fixtureDirectoryReading };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { useHostClientForHostId: state.fixtureClientForHostId };
});
vi.mock("@/hooks/host/use-notifications-serving-host-entry", async () => {
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return { useNotificationsServingHostId: () => state.servingHost.value };
});
vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/lib/notifications/notification-feed-mode")
    >();
  const state =
    await import("@/components/notifications/__tests__/chat-indicator-host-scopes-state");
  return {
    ...actual,
    useNotificationFeedMode: () => state.feedMode.value,
    useNotificationFeedModeSettling: () => false,
  };
});

const forkClients = vi.hoisted(() => ({
  byHostId: new Map<string, unknown>(),
}));

// The fork poll asks the selected computer, as the app does: the client it
// asks through is that computer's.
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  const effective = await import("@/hooks/host/use-effective-host-id");
  const useSelectedForkClient = () => {
    const hostId = effective.useEffectiveHostId();
    return hostId === null ? null : (forkClients.byHostId.get(hostId) ?? null);
  };
  return {
    ...actual,
    useHostClient: useSelectedForkClient,
    useHostRuntimeClient: useSelectedForkClient,
  };
});

const OTHER_EPIC = "epic-other";
const BOT_B = "bot-on-b";
const BOT_A = "bot-on-a";
const VISIBLE_A = "worker-visible-on-a";
const DEFAULT_X = "worker-fork";
let X = DEFAULT_X;
const Y = "worker-y";
const W = "worker-w";

const TAB: HeaderTab = {
  ...epicTab(DISCOVERY_EPIC),
  id: DISCOVERY_TAB_ID,
  hostId: HOST_A,
};
const OTHER_TAB: HeaderTab = {
  ...epicTab(OTHER_EPIC),
  id: "tab-other",
  hostId: HOST_A,
};
const TABS: ReadonlyArray<HeaderTab> = [TAB];

const seen: { current: StripTaskAgents | null } = { current: null };
const held: { current: Readonly<Record<string, string>> } = { current: {} };
const selected: { current: string | null | undefined } = { current: undefined };
let arranged: Arranged | null = null;
let epicIdsOfStrip: ReadonlyArray<string> = [DISCOVERY_EPIC];
let otherSession: OpenedStoreForTest | null = null;
let tabsInStrip: ReadonlyArray<HeaderTab> = TABS;
let otherLookups = false;
let forkPoll = false;
/** Run just before the strip renders, once the arrangement exists. */
let beforeRender: ((ready: Arranged) => void) | null = null;
/** A second mounted lookup of the same task, as a duplicate tab would add. */
let duplicateLookups = false;
/** The fork episode each host reports open, or null. */
const forkEvents = new Map<string, ChatForkEvent | null>();
/** The host of each `host.chatFork.get` the poll sent, in order. */
const forkGets: string[] = [];
/** What B's discovery answers, when a case replaces the answer the rig sets. */
let bDiscovery:
  | (() => TaskIndicatorChatsReply | Promise<TaskIndicatorChatsReply>)
  | null = null;

function Reads(): ReactNode {
  const agents = useStripTaskAgents(DISCOVERY_EPIC);
  const hostOfChat = useLiveChatHostIdsForEpics(epicIdsOfStrip);
  const selectedHost = useAddressableHostId();
  useEffect(() => {
    seen.current = agents;
    held.current = hostOfChat;
    selected.current = selectedHost;
  });
  if (arranged === null) throw new Error("No arrangement is mounted");
  useTaskLookups(arranged.session.store);
  return null;
}

function OtherReads(props: {
  readonly session: OpenedStoreForTest;
}): ReactNode {
  useTaskLookups(props.session.store);
  return null;
}

function ForkPoll(): ReactNode {
  useChatForkEventQuery();
  return null;
}

function Strip(): ReactNode {
  const indicators = useHeaderTabIndicators(tabsInStrip);
  return (
    <TabStripIndicatorScope indicators={indicators}>
      <TaskListChatIndicatorScope epicIds={epicIdsOfStrip} tabs={tabsInStrip}>
        <Reads />
        {forkPoll ? <ForkPoll /> : null}
        {duplicateLookups && arranged !== null ? (
          <OtherReads session={arranged.session} />
        ) : null}
        {otherLookups && otherSession !== null ? (
          <EpicSessionContext.Provider value={otherSession}>
            <OtherReads session={otherSession} />
          </EpicSessionContext.Provider>
        ) : null}
      </TaskListChatIndicatorScope>
    </TabStripIndicatorScope>
  );
}

interface Fork {
  readonly ready: Arranged;
  /** B's rows for the indicator read; the harness reads this object per request. */
  readonly rowsB: Record<string, HostNotificationsIndicatorState>;
  /** What B's discovery answers. */
  readonly discoveryB: { ids: string[] };
}

interface ForkInput {
  readonly coverage: Coverage;
  /** The chats of the task on B besides the fork's, unarchived. */
  readonly onB: ReadonlyArray<ChatProjection>;
  /** The chats of the task on A. */
  readonly onA: ReadonlyArray<ChatProjection>;
  /** X's parent. */
  readonly parent: string;
  readonly namesBAsTaskHost: boolean;
  readonly feed: "local" | "cloud";
  /** Hosts besides A and B that the task's hosts name, each an origin. */
  readonly extraHosts: ReadonlyArray<string>;
  /** The host a read by id answers X as served from. */
  readonly xOrigin: string;
}

function worker(
  id: string,
  hostId: string,
  parent: string,
  updatedAt: number,
): ChatProjection {
  return ownedChat(id, hostId, {
    chatKind: "agent",
    parentId: parent,
    updatedAt,
  });
}

function bot(id: string, hostId: string): ChatProjection {
  return ownedChat(id, hostId, { chatKind: "bot" });
}

function forkedX(parent: string): ChatProjection {
  return ownedChat(X, HOST_B, {
    chatKind: "agent",
    parentId: parent,
    archivedAt: 5,
    updatedAt: 5,
  });
}

/** The list snapshot's refs for `chats`, as the task's list leaves them. */
function seedListedRefs(
  session: Pick<OpenedStoreForTest, "store">,
  chats: ReadonlyArray<ChatProjection>,
): void {
  const state = session.store.getState();
  state.applyChatRecordRefs(
    chats.map((chat) => ({
      chatId: chat.id,
      ownerUserId: LOOKUP_VIEWER,
      originHostId: chat.hostId ?? "",
      title: chat.title,
      publicId: null,
      pendingMove: false,
    })),
    state.peekChatIngestSeq(),
    true,
    LOOKUP_VIEWER,
  );
}

function mountFork(input: ForkInput): Fork {
  const rowsB: Record<string, HostNotificationsIndicatorState> = {};
  const discoveryB: { ids: string[] } = { ids: [] };
  const ready = arrangeDiscovery({
    coverage: input.coverage,
    chats: [
      ...input.onA,
      ...input.onB,
      ...(input.coverage === "whole" ? [forkedX(input.parent)] : []),
    ],
    hostIds: [HOST_A, HOST_B, ...input.extraHosts],
    rows: [[HOST_B, rowsB]],
  });
  arranged = ready;
  seedListedRefs(ready.session, [
    ...input.onA,
    ...input.onB,
    ...(input.coverage === "whole" ? [forkedX(input.parent)] : []),
  ]);
  feedMode.value = input.feed;
  if (forkPoll) buildForkClients(ready);
  taskIndicatorChatsHosts.answers.set(
    HOST_B,
    bDiscovery ??
      (() => ({
        kind: "chats",
        chatIds: [...discoveryB.ids],
      })),
  );
  ready.lookup.answer = (ids) => ({
    kind: "rows",
    chats: ids.map((id) =>
      lookupRow(id, {
        originHostId: id === X ? input.xOrigin : HOST_B,
        parentChatId: input.parent,
        chatKind: "agent",
        archived: id === X,
        archivedAt: id === X ? 5 : null,
        updatedAt: id === X ? 5 : 2,
      }),
    ),
    absent: [],
    notChat: [],
  });
  const named = [
    ...(input.namesBAsTaskHost ? [HOST_B] : []),
    ...input.extraHosts,
  ];
  if (named.length > 0) {
    ready.lookup.taskHostsAnswer = () => ({
      hosts: named.map((hostId) => ({
        hostId,
        label: null,
        principal: { kind: "user" as const, id: LOOKUP_VIEWER },
        reach: "same_principal" as const,
        sandboxEnd: null,
      })),
    });
  }
  beforeRender?.(ready);
  render(
    <QueryClientProvider client={ready.harness.queryClient}>
      <EpicSessionHostClientContext.Provider
        value={ready.lookup.transport.client}
      >
        <EpicSessionContext.Provider value={ready.session}>
          <MobileStripFormContext.Provider value={null}>
            <Strip />
          </MobileStripFormContext.Provider>
        </EpicSessionContext.Provider>
      </EpicSessionHostClientContext.Provider>
    </QueryClientProvider>,
  );
  return { ready, rowsB, discoveryB };
}

function agentsOf(): Array<readonly [string, string]> {
  if (seen.current === null) throw new Error("the strip has not rendered");
  return seen.current.agents.map((agent) => [agent.id, agent.status]);
}

function xShown(): boolean {
  return agentsOf().some(([id, status]) => id === X && status === "waiting");
}

/** The fork opens on B: its rows light X, and its discovery names X. Nothing is invalidated. */
function openFork(fork: Fork): void {
  fork.rowsB[X] = lit({ pendingFork: true });
  fork.discoveryB.ids = [X];
}

interface Increment {
  readonly indicatorState: Record<string, string[][]>;
  readonly taskIndicatorChats: string[];
  /** The task each discovery read of `taskIndicatorChats` asked about. */
  readonly discoveryEpics: string[];
  readonly readById: string[][];
  readonly listTaskHosts: string[];
  /** The hosts the fork poll asked. */
  readonly forkPoll: string[];
}

interface Mark {
  readonly asked: Record<string, number>;
  readonly discovery: number;
  readonly lookup: number;
  readonly hosts: number;
  readonly fork: number;
}

function markOf(ready: Arranged): Mark {
  const asked: Record<string, number> = {};
  for (const [hostId, stub] of ready.harness.hosts) {
    asked[hostId] = stub.asked.length;
  }
  return {
    asked,
    discovery: taskIndicatorChatsHosts.requests.length,
    lookup: ready.lookup.requests.length,
    hosts: ready.lookup.taskHostsRequests.length,
    fork: forkGets.length,
  };
}

function since(ready: Arranged, mark: Mark): Increment {
  const indicatorState: Record<string, string[][]> = {};
  for (const [hostId, stub] of ready.harness.hosts) {
    const fresh = stub.asked.slice(mark.asked[hostId] ?? 0);
    if (fresh.length > 0) indicatorState[hostId] = fresh;
  }
  return {
    indicatorState,
    taskIndicatorChats: taskIndicatorChatsHosts.requests
      .slice(mark.discovery)
      .map((request) => request.hostId),
    discoveryEpics: taskIndicatorChatsHosts.requests
      .slice(mark.discovery)
      .map((request) => request.epicId),
    readById: ready.lookup.requests.slice(mark.lookup),
    listTaskHosts: ready.lookup.taskHostsRequests.slice(mark.hosts),
    forkPoll: forkGets.slice(mark.fork),
  };
}

interface Step extends Increment {
  readonly step: string;
  readonly xShown: boolean;
}

interface Observed {
  readonly steps: Step[];
}

/** Waits until nothing is fetching and the strip has rendered what it was given. */
async function settled(ready: Arranged): Promise<void> {
  await act(async () => {});
  await fetchesSettled(ready.harness.queryClient);
  await act(async () => {});
}

async function holding(chatId: string, now: boolean): Promise<void> {
  await waitFor(() => {
    expect(Object.hasOwn(held.current, chatId)).toBe(now);
  });
}

function recorder(ready: Arranged) {
  const steps: Step[] = [];
  let mark: Mark = { asked: {}, discovery: 0, lookup: 0, hosts: 0, fork: 0 };
  return {
    steps,
    async after(step: string, shows: boolean): Promise<Step> {
      await settled(ready);
      // The strip draws the answer after the fetch settles: a step that
      // shows X waits for the row, and one that does not is read as it is.
      if (shows) {
        await waitFor(() => {
          expect(xShown()).toBe(true);
        });
      }
      // A read that began while the strip drew the answer has settled too.
      await settled(ready);
      const taken: Step = { step, ...since(ready, mark), xShown: xShown() };
      steps.push(taken);
      mark = markOf(ready);
      return taken;
    },
  };
}

/** One stream frame, as `chat-records-stream-mount` applies it: the record table, then the refs. */
function applyFrame(
  session: Pick<OpenedStoreForTest, "store">,
  delta: ChatRecordDelta,
): void {
  act(() => {
    session.store.getState().applyChatRecordDelta(delta);
    session.store.getState().applyChatRecordRefDelta(delta, LOOKUP_VIEWER);
  });
}

function recordOf(
  chat: ChatProjection,
  overrides: { title?: string; updatedAt?: number },
) {
  return lookupRow(chat.id, {
    title: overrides.title ?? chat.title,
    originHostId: chat.hostId ?? "",
    parentChatId: chat.parentId,
    chatKind: chat.chatKind,
    createdAt: chat.createdAt,
    updatedAt: overrides.updatedAt ?? chat.updatedAt,
  });
}

function upsert(
  session: Pick<OpenedStoreForTest, "store">,
  epicId: string,
  chat: ChatProjection,
): void {
  applyFrame(session, { kind: "upsert", epicId, record: recordOf(chat, {}) });
}

function removeChat(
  session: Pick<OpenedStoreForTest, "store">,
  epicId: string,
  chatId: string,
): void {
  applyFrame(session, { kind: "remove", epicId, chatId, reason: "deleted" });
}

/** A chunk of more than a few ids, by its size and ends. */
function shaped(ids: ReadonlyArray<string>) {
  return ids.length <= 6
    ? ids
    : {
        count: ids.length,
        first: ids[0],
        last: ids[ids.length - 1],
        hasX: ids.includes(X),
      };
}

function shapeOf(step: Step) {
  return {
    ...step,
    indicatorState: Object.fromEntries(
      Object.entries(step.indicatorState).map(([hostId, chunks]) => [
        hostId,
        chunks.map(shaped),
      ]),
    ),
    readById: step.readById.map(shaped),
  };
}

/** The steps a case took, against the behaviour it pins. */
function expectSteps(label: string, observed: Observed): void {
  expect(observed.steps.map(shapeOf)).toEqual(PINS[label]);
}

afterEach(() => {
  cleanup();
  seen.current = null;
  held.current = {};
  vi.useRealTimers();
  otherSession?.dispose();
  otherSession = null;
  tabsInStrip = TABS;
  otherLookups = false;
  forkPoll = false;
  beforeRender = null;
  duplicateLookups = false;
  forkEvents.clear();
  forkGets.length = 0;
  forkClients.byHostId.clear();
  bDiscovery = null;
  epicIdsOfStrip = [DISCOVERY_EPIC];
  X = DEFAULT_X;
  resetDiscoveryState(arranged);
  arranged = null;
  resetTaskIndicatorChatsHosts();
});

const MODES: ReadonlyArray<Coverage> = ["whole", "unarchived"];
const FILLERS = Array.from(
  { length: 560 },
  (_v, i) => `w-${String(i).padStart(3, "0")}`,
);

const B1 = worker("worker-b1", HOST_B, BOT_B, 2);
const ON_B = [bot(BOT_B, HOST_B), B1, worker("worker-b2", HOST_B, BOT_B, 3)];

function oneChunk(coverage: Coverage): Fork {
  return mountFork({
    coverage,
    onA: [],
    onB: ON_B,
    parent: BOT_B,
    namesBAsTaskHost: false,
    feed: "local",
    extraHosts: [],
    xOrigin: HOST_B,
  });
}

describe("a fork opening on an unselected host B", () => {
  it.each(MODES)("R0 %s: nothing else changes", async (coverage) => {
    const fork = oneChunk(coverage);
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    await rec.after("fork opens", false);
    expectSteps(`R0 ${coverage}`, { steps: rec.steps });
  });

  it.each(MODES)(
    "R1 %s: a new worker of the task on B, one chunk",
    async (coverage) => {
      const fork = oneChunk(coverage);
      const rec = recorder(fork.ready);
      await rec.after("mount", false);
      openFork(fork);
      await rec.after("fork opens", false);
      upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
      await holding(Y, true);
      await rec.after("Y arrives on B", true);
      expectSteps(`R1 ${coverage}`, { steps: rec.steps });
    },
  );
});

describe("a fork opening on B among more than one chunk of the task's chats", () => {
  const manyOnB = (): ChatProjection[] => [
    bot(BOT_B, HOST_B),
    ...FILLERS.map((id) => worker(id, HOST_B, BOT_B, 2)),
  ];

  it.each(
    MODES.flatMap((coverage) => [
      { coverage, y: "w-600", name: "R2a" },
      { coverage, y: "w-0285", name: "R2b" },
    ]),
  )("$name $coverage: Y $y", async ({ coverage, y, name }) => {
    X = "w-0295";
    const fork = mountFork({
      coverage,
      onA: [],
      onB: manyOnB(),
      parent: BOT_B,
      namesBAsTaskHost: false,
      feed: "local",
      extraHosts: [],
      xOrigin: HOST_B,
    });
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    await rec.after("fork opens", false);
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(y, HOST_B, BOT_B, 4));
    await holding(y, true);
    await rec.after(
      `${y} arrives on B`,
      coverage === "unarchived" || name === "R2b",
    );
    expectSteps(`${name} ${coverage}`, { steps: rec.steps });
  });
});

describe("a fork opening on B, then a cached key", () => {
  it.each(
    MODES.flatMap((coverage) => [
      { coverage, advanceMs: 0, name: "R3a" },
      { coverage, advanceMs: 61_000, name: "R3b" },
    ]),
  )(
    "$name $coverage: back to the key read before the fork after $advanceMs ms",
    async ({ coverage, advanceMs, name }) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const fork = oneChunk(coverage);
      const rec = recorder(fork.ready);
      await rec.after("mount (key K0)", false);
      upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
      await holding(Y, true);
      await rec.after("Y held (key K1)", false);
      openFork(fork);
      await rec.after("fork opens", false);
      vi.setSystemTime(Date.now() + advanceMs);
      removeChat(fork.ready.session, DISCOVERY_EPIC, Y);
      await holding(Y, false);
      await rec.after(
        "Y dropped (back to K0)",
        coverage === "unarchived" || advanceMs > 0,
      );
      expectSteps(`${name} ${coverage}`, { steps: rec.steps });
    },
  );
});

describe("a fork opening on B, a host the task's chats were not on", () => {
  it.each(MODES)(
    "R4 %s: the first unarchived chat of the task arrives on B",
    async (coverage) => {
      const fork = mountFork({
        coverage,
        onA: [bot(BOT_A, HOST_A), worker(VISIBLE_A, HOST_A, BOT_A, 6)],
        onB: [],
        parent: BOT_A,
        namesBAsTaskHost: true,
        feed: "local",
        extraHosts: [],
        xOrigin: HOST_B,
      });
      const rec = recorder(fork.ready);
      await rec.after("mount", false);
      openFork(fork);
      await rec.after("fork opens", false);
      upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_A, 4));
      await holding(Y, true);
      await rec.after("Y arrives on B", true);
      expectSteps(`R4 ${coverage}`, { steps: rec.steps });
    },
  );
});

/** A second open task whose one chat is on B, listed and held, with its tab beside the first's. */
function openOtherTask(): OpenedStoreForTest {
  const session = openStoreForTest({
    epicId: OTHER_EPIC,
    userId: LOOKUP_VIEWER,
    factories: {
      streamClientFactory: () => ({
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      }),
      laneSelection: null,
    },
    writeCommand: null,
  });
  otherSession = session;
  session.store.setState({
    chatListCoverage: "unarchived",
    chatRecordListAuthoritative: true,
    snapshotLoaded: true,
  });
  holdChats(session, [bot("bot-u", HOST_B)]);
  seedListedRefs(session, [bot("bot-u", HOST_B)]);
  act(() => {
    __getOpenEpicRegistryForTests().acquire(OTHER_EPIC, () => session);
  });
  return session;
}

describe("characterizations", () => {
  it.each(MODES)(
    "(a) %s: a new chat on B in another task",
    async (coverage) => {
      epicIdsOfStrip = [DISCOVERY_EPIC, OTHER_EPIC];
      const other = openOtherTask();
      const fork = oneChunk(coverage);
      const rec = recorder(fork.ready);
      await rec.after("mount", false);
      openFork(fork);
      await rec.after("fork opens", false);
      upsert(other, OTHER_EPIC, worker("worker-u", HOST_B, "bot-u", 4));
      await holding("worker-u", true);
      await rec.after(
        "a chat of the other task arrives on B",
        coverage === "whole",
      );
      expectSteps(`a ${coverage}`, { steps: rec.steps });
    },
  );

  it.each(MODES)(
    "(b) %s: the cloud feed's snapshot burst re-asks the complete answers",
    async (coverage) => {
      const fork = mountFork({
        coverage,
        onA: [],
        onB: ON_B,
        parent: BOT_B,
        namesBAsTaskHost: false,
        feed: "cloud",
        extraHosts: [],
        xOrigin: HOST_B,
      });
      const rec = recorder(fork.ready);
      await rec.after("mount", false);
      openFork(fork);
      await rec.after("fork opens", false);
      act(() => {
        invalidateCompleteNotificationIndicators(
          fork.ready.harness.queryClient,
        );
      });
      await rec.after("snapshot burst", coverage === "whole");
      expectSteps(`b ${coverage}`, { steps: rec.steps });
    },
  );
});

interface Deferred {
  readonly promise: Promise<void>;
  readonly release: () => void;
}

function deferred(): Deferred {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function readsOf(step: Step, hostId: string): number {
  return step.taskIndicatorChats.filter((id) => id === hostId).length;
}

/** B's discovery query: its key names the host and the method. */
function isDiscoveryOfB(queryKey: unknown): boolean {
  return (
    Array.isArray(queryKey) &&
    queryKey[1] === HOST_B &&
    queryKey[2] === "host.notifications.taskIndicatorChats"
  );
}

function discoveryReadsOfB(): number {
  return taskIndicatorChatsHosts.requests.filter(
    (request) => request.hostId === HOST_B,
  ).length;
}

async function flush(): Promise<void> {
  await act(async () => {});
}

function upsertSync(
  session: Pick<OpenedStoreForTest, "store">,
  epicId: string,
  chat: ChatProjection,
): void {
  const delta: ChatRecordDelta = {
    kind: "upsert",
    epicId,
    record: recordOf(chat, {}),
  };
  session.store.getState().applyChatRecordDelta(delta);
  session.store.getState().applyChatRecordRefDelta(delta, LOOKUP_VIEWER);
}

function upsertMany(
  session: Pick<OpenedStoreForTest, "store">,
  epicId: string,
  chats: ReadonlyArray<ChatProjection>,
): void {
  act(() => {
    for (const chat of chats) {
      const delta: ChatRecordDelta = {
        kind: "upsert",
        epicId,
        record: recordOf(chat, {}),
      };
      session.store.getState().applyChatRecordDelta(delta);
      session.store.getState().applyChatRecordRefDelta(delta, LOOKUP_VIEWER);
    }
  });
}

/** `hostId` becomes the local, serving computer: the authority's projection names it. */
function selectHost(ready: Arranged, hostId: string): void {
  act(() => {
    publishLocalComputer(ready, hostId);
  });
}

/**
 * The fleet with `hostId` as this machine's local computer, which the
 * authority prefers to serve once the candidate has been stable for its
 * hold-down: the fixture's clock is advanced past it.
 */
function publishLocalComputer(ready: Arranged, hostId: string): void {
  ready.leases.publishFleet(
    ready.leases.fleetComputers().map((host) => ({
      ...host,
      kind: host.hostId === hostId ? "local" : "remote",
    })),
    hostId,
  );
  ready.leases.advance(60_000);
}

/** B's discovery, answered by call number: call `n` waits on `gates[n]`, and answers `ids[n]`. */
function gateDiscoveryOfB(
  gates: ReadonlyArray<Deferred>,
  ids: ReadonlyArray<readonly string[]>,
): void {
  let call = 0;
  taskIndicatorChatsHosts.answers.set(HOST_B, async () => {
    const index = call;
    call += 1;
    await gates.at(index)?.promise;
    return { kind: "chats", chatIds: [...(ids.at(index) ?? [])] };
  });
}

const Y_LATER = ["worker-y2", "worker-y3", "worker-y4", "worker-y5"];

describe("the fix: a host's discovery is asked again when its listed chats change", () => {
  it("pins the selected host: A, as the rig stands", async () => {
    const fork = oneChunk("unarchived");
    await settled(fork.ready);
    expect(selected.current).toBe(HOST_A);
  });

  it("F3: asks nothing more once the answer names X, X is read and held, and its chunk re-keys", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await holding(Y, true);
    const first = await rec.after("Y arrives on B", true);
    expect(readsOf(first, HOST_B)).toBe(1);
    expect(readsOf(first, HOST_A)).toBe(0);
    expect(first.readById).toEqual([[X]]);
    const again = await rec.after("settled again", true);
    expect(again.taskIndicatorChats).toEqual([]);
    expect(again.readById).toEqual([]);
    expect(again.indicatorState).toEqual({});
  });

  it("F3b: a row the read of X wrote is not one of the task's listed chats, so a later membership change on B costs exactly one more discovery read", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await holding(Y, true);
    const first = await rec.after("Y arrives on B", true);
    expect(readsOf(first, HOST_B)).toBe(1);
    expect(first.readById).toEqual([[X]]);
    const readRows = Object.values(
      fork.ready.session.store.getState().chatRecordRefs.byKey,
    ).filter((ref) => ref.chatId === X && ref.readById !== null);
    expect(readRows).toHaveLength(1);
    const again = await rec.after("settled again", true);
    expect(again.taskIndicatorChats).toEqual([]);
    expect(again.readById).toEqual([]);

    upsert(fork.ready.session, DISCOVERY_EPIC, worker(W, HOST_B, BOT_B, 5));
    await holding(W, true);
    const changed = await rec.after("W arrives on B", true);
    expect(readsOf(changed, HOST_B)).toBe(1);
    expect(readsOf(changed, HOST_A)).toBe(0);
    const last = await rec.after("settled once more", true);
    expect(last.taskIndicatorChats).toEqual([]);
  });

  it("F3c: a scoped list that omits a held row on B costs no discovery read while its read is out or after it settles", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await holding(Y, true);
    await rec.after("Y arrives on B", true);
    const answerRows = fork.ready.lookup.answer;
    const release = deferred();
    fork.ready.lookup.answer = async (ids) => {
      await release.promise;
      return answerRows(ids);
    };
    const mark = markOf(fork.ready);
    const omitted = "worker-b2";
    const listed = [...ON_B, worker(Y, HOST_B, BOT_B, 4)].filter(
      (chat) => chat.id !== omitted,
    );

    await act(async () => {
      expect(
        await applyScoped(
          fork.ready.session.store,
          listUnarchived(
            fork.ready.session.store,
            listed.map((chat) => recordOf(chat, {})),
            null,
          ),
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(since(fork.ready, mark).readById).toEqual([[omitted]]);
    });
    expect(Object.hasOwn(held.current, omitted)).toBe(true);
    expect(since(fork.ready, mark).taskIndicatorChats).toEqual([]);

    release.release();
    await settled(fork.ready);
    const after = since(fork.ready, mark);
    expect(after.readById).toEqual([[omitted]]);
    expect(after.taskIndicatorChats).toEqual([]);
    expect(Object.hasOwn(held.current, omitted)).toBe(true);
  });

  it("F3d: a listed A chat confirmed deleted, whose same owner and id then arrives only by an ordinary read on B, costs no second-host discovery read", async () => {
    const gone = "worker-a1";
    const fork = mountFork({
      coverage: "unarchived",
      onA: [bot(BOT_A, HOST_A), worker(gone, HOST_A, BOT_A, 6)],
      onB: ON_B,
      parent: BOT_A,
      namesBAsTaskHost: true,
      feed: "local",
      extraHosts: [],
      xOrigin: HOST_B,
    });
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    fork.ready.lookup.answer = (ids) => ({
      kind: "rows",
      chats: ids.map((id) =>
        lookupRow(id, {
          originHostId: HOST_B,
          parentChatId: BOT_A,
          chatKind: "agent",
        }),
      ),
      absent: [],
      notChat: [],
    });
    const mark = markOf(fork.ready);

    act(() => {
      fork.ready.session.store.getState().applyConfirmedChatMutation({
        kind: "remove",
        ownerUserId: LOOKUP_VIEWER,
        originHostId: HOST_A,
        chatId: gone,
      });
    });
    await holding(gone, false);
    act(() => {
      ensureChatsHeld(fork.ready.session.store, [gone]);
    });
    await holding(gone, true);
    await settled(fork.ready);

    const after = since(fork.ready, mark);
    expect(after.readById).toEqual([[gone]]);
    expect(after.taskIndicatorChats.filter((host) => host === HOST_B)).toEqual(
      [],
    );
    const refs = Object.values(
      fork.ready.session.store.getState().chatRecordRefs.byKey,
    ).filter((ref) => ref.chatId === gone);
    expect(refs.map((ref) => [ref.hostId, ref.readById])).toEqual([
      [HOST_B, "projected"],
    ]);
  });

  it("F4: a change of content only costs no discovery read", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    applyFrame(fork.ready.session, {
      kind: "upsert",
      epicId: DISCOVERY_EPIC,
      record: recordOf(B1, { title: "renamed", updatedAt: 9 }),
    });
    const edited = await rec.after("an already-listed chat is renamed", false);
    expect(edited.taskIndicatorChats).toEqual([]);
    seedListedRefs(fork.ready.session, ON_B);
    const restated = await rec.after("the list restates the same rows", false);
    expect(restated.taskIndicatorChats).toEqual([]);
  });

  it("F5: an answer change alone causes only that invalidation's read", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    act(() => {
      invalidateNotificationIndicators(
        fork.ready.harness.queryClient,
        HOST_B,
        null,
      );
    });
    const step = await rec.after("B's indicators invalidated", true);
    expect(readsOf(step, HOST_B)).toBe(1);
    expect(readsOf(step, HOST_A)).toBe(0);
    expectSteps("F5 unarchived", { steps: rec.steps });
  });

  it.each([{ dropsHint: true }, { dropsHint: false }])(
    "F6 (the hint is dropped: $dropsHint): X joins the list itself, no discovery read (it was held all along)",
    async ({ dropsHint }) => {
      const fork = oneChunk("unarchived");
      const rec = recorder(fork.ready);
      await rec.after("mount", false);
      openFork(fork);
      upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
      await holding(Y, true);
      await rec.after("X is named and held by id", true);
      if (dropsHint) {
        fork.discoveryB.ids = [];
        act(() => {
          invalidateNotificationIndicators(
            fork.ready.harness.queryClient,
            HOST_B,
            null,
          );
        });
        const dropped = await rec.after("B stops naming X", false);
        expect(readsOf(dropped, HOST_B)).toBe(1);
      }
      upsert(fork.ready.session, DISCOVERY_EPIC, worker(X, HOST_B, BOT_B, 5));
      const joined = await rec.after("X joins the list, unarchived", false);
      expect(readsOf(joined, HOST_B)).toBe(0);
      expect(readsOf(joined, HOST_A)).toBe(0);
    },
  );

  it("F7: a read by id that answers X from another origin asks nothing more, of B or of C", async () => {
    const hostC = "host-c";
    const fork = mountFork({
      coverage: "unarchived",
      onA: [],
      onB: ON_B,
      parent: BOT_B,
      namesBAsTaskHost: false,
      feed: "local",
      extraHosts: [hostC],
      xOrigin: hostC,
    });
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await holding(Y, true);
    // X is served from C, so the strip never shows it: the read by id is
    // the signal that the answer was taken in.
    await waitFor(() => {
      expect(fork.ready.lookup.requests).toEqual([[X]]);
    });
    const step = await rec.after("Y arrives on B", false);
    expect(readsOf(step, HOST_B)).toBe(1);
    expect(readsOf(step, hostC)).toBe(0);
    expect(step.readById).toEqual([[X]]);
    const again = await rec.after("settled again", false);
    expect(again.taskIndicatorChats).toEqual([]);
  });

  it("F8: a chat another lookup holds on B costs no discovery read", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      holdChats(fork.ready.session, [worker("worker-z", HOST_B, BOT_B, 3)]);
    });
    await holding("worker-z", true);
    const step = await rec.after("a chat is held by id", false);
    expect(step.taskIndicatorChats).toEqual([]);
  });

  it("F9: a change while the read is out waits for it, then asks once more", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    const gates = [deferred(), deferred()];
    gateDiscoveryOfB(gates, [[], [X]]);
    const before = discoveryReadsOfB();

    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await waitFor(() => {
      expect(discoveryReadsOfB() - before).toBe(1);
    });
    upsert(
      fork.ready.session,
      DISCOVERY_EPIC,
      worker("worker-y2", HOST_B, BOT_B, 5),
    );
    await holding("worker-y2", true);
    await flush();
    expect(discoveryReadsOfB() - before).toBe(1);
    expect(fork.ready.harness.hosts.get(HOST_B)?.abortedRequestIds).toEqual([]);

    gates.at(0)?.release();
    await waitFor(() => {
      expect(discoveryReadsOfB() - before).toBe(2);
    });
    await flush();
    expect(xShown()).toBe(false);
    expect(fork.ready.lookup.requests).toEqual([]);
    expect(fork.ready.harness.hosts.get(HOST_B)?.abortedRequestIds).toEqual([]);

    gates.at(1)?.release();
    await waitFor(() => {
      expect(xShown()).toBe(true);
    });
    await settled(fork.ready);
    expect(discoveryReadsOfB() - before).toBe(2);
    expect(fork.ready.lookup.requests).toEqual([[X]]);
  });

  it("F10: five changes in one tick cost one discovery read", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    upsertMany(
      fork.ready.session,
      DISCOVERY_EPIC,
      [Y, ...Y_LATER].map((id) => worker(id, HOST_B, BOT_B, 4)),
    );
    await holding(Y_LATER[3] ?? Y, true);
    const step = await rec.after("five upserts in one act", true);
    expect(readsOf(step, HOST_B)).toBe(1);
    expect(readsOf(step, HOST_A)).toBe(0);
  });

  it("F10: five changes in separate ticks while the read is out cost two in all", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    const gates = [deferred(), deferred()];
    gateDiscoveryOfB(gates, [[], [X]]);
    const before = discoveryReadsOfB();

    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await waitFor(() => {
      expect(discoveryReadsOfB() - before).toBe(1);
    });
    for (const id of Y_LATER) {
      upsert(fork.ready.session, DISCOVERY_EPIC, worker(id, HOST_B, BOT_B, 4));
      await holding(id, true);
    }
    await flush();
    expect(discoveryReadsOfB() - before).toBe(1);

    gates.at(0)?.release();
    await waitFor(() => {
      expect(discoveryReadsOfB() - before).toBe(2);
    });
    gates.at(1)?.release();
    await waitFor(() => {
      expect(xShown()).toBe(true);
    });
    await settled(fork.ready);
    expect(discoveryReadsOfB() - before).toBe(2);
  });

  it("F11: the selected host is never asked again by the trigger, whichever host it is", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    selectHost(fork.ready, HOST_B);
    await waitFor(() => {
      expect(selected.current).toBe(HOST_B);
    });
    await rec.after("B is selected", false);
    openFork(fork);
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await holding(Y, true);
    const step = await rec.after("Y arrives on B", false);
    expect(step.taskIndicatorChats).toEqual([]);
    expect(step.readById).toEqual([]);
  });

  it("F11: a change on A while A is selected costs nothing", async () => {
    const fork = mountFork({
      coverage: "unarchived",
      onA: [bot(BOT_A, HOST_A)],
      onB: ON_B,
      parent: BOT_B,
      namesBAsTaskHost: false,
      feed: "local",
      extraHosts: [],
      xOrigin: HOST_B,
    });
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    upsert(
      fork.ready.session,
      DISCOVERY_EPIC,
      worker(VISIBLE_A, HOST_A, BOT_A, 4),
    );
    await holding(VISIBLE_A, true);
    const step = await rec.after("a worker arrives on A", false);
    expect(step.taskIndicatorChats).toEqual([]);
  });

  it("F12: a change in one task asks its own discovery of B, and the other's not", async () => {
    epicIdsOfStrip = [DISCOVERY_EPIC, OTHER_EPIC];
    tabsInStrip = [TAB, OTHER_TAB];
    otherLookups = true;
    const other = openOtherTask();
    upsertSync(other, OTHER_EPIC, bot("bot-u", HOST_B));
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    expect(
      taskIndicatorChatsHosts.requests
        .map((request) => `${request.epicId}@${request.hostId}`)
        .sort(),
    ).toEqual([
      `${DISCOVERY_EPIC}@${HOST_A}`,
      `${DISCOVERY_EPIC}@${HOST_B}`,
      `${OTHER_EPIC}@${HOST_A}`,
      `${OTHER_EPIC}@${HOST_B}`,
    ]);
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await holding(Y, true);
    const inT = await rec.after("a change in T on B", false);
    expect(inT.taskIndicatorChats).toEqual([HOST_B]);
    expect(inT.discoveryEpics).toEqual([DISCOVERY_EPIC]);
    upsert(other, OTHER_EPIC, worker("worker-u", HOST_B, "bot-u", 4));
    await holding("worker-u", true);
    const inU = await rec.after("a change in U on B", false);
    expect(inU.taskIndicatorChats).toEqual([HOST_B]);
    expect(inU.discoveryEpics).toEqual([OTHER_EPIC]);
  });

  it("F13: no discovery is asked with no demand, under whole coverage, or after the session ended", async () => {
    const noDemand = oneChunk("unarchived");
    const rec = recorder(noDemand.ready);
    await rec.after("mount", false);
    act(() => {
      useLayoutStore.setState({
        ...DEFAULT_LAYOUT_SNAPSHOT,
        arrangement: { ...DEFAULT_ARRANGEMENT, tabStripPlacement: "top" },
      });
    });
    await flush();
    upsert(noDemand.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await holding(Y, true);
    const off = await rec.after(
      "a change with no strip listing the agents",
      false,
    );
    expect(off.taskIndicatorChats).toEqual([]);
  });

  it("F13: no discovery is asked under whole coverage", async () => {
    const fork = oneChunk("whole");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await holding(Y, true);
    const step = await rec.after("a change under whole coverage", false);
    expect(step.taskIndicatorChats).toEqual([]);
  });

  it("F13: no discovery is asked after the session ended", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      fork.ready.session.store.setState({ writeSessionEnded: true });
    });
    await flush();
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await holding(Y, true);
    const step = await rec.after("a change after the session ended", false);
    expect(step.taskIndicatorChats).toEqual([]);
  });

  it("F14: a viewer change that empties the refs asks nothing", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    const refs = fork.ready.session.store.getState().chatRecordRefs;
    act(() => {
      fork.ready.session.store.setState({
        chatRecordRefs: {
          ...EMPTY_CHAT_RECORD_REFS,
          viewerGeneration: refs.viewerGeneration + 1,
        },
      });
    });
    const step = await rec.after(
      "the refs are emptied for a new viewer",
      false,
    );
    expect(step.taskIndicatorChats).toEqual([]);
  });

  it("F17 (this rig): two mounted lookups of one task give one discovery read of B", async () => {
    duplicateLookups = true;
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await holding(Y, true);
    const step = await rec.after("Y arrives on B", true);
    expect(readsOf(step, HOST_B)).toBe(1);
    expect(readsOf(step, HOST_A)).toBe(0);
    expect(step.readById).toEqual([[X]]);
  });

  it("F16: a host whose last read failed and that has recovered is asked again by a change", async () => {
    bDiscovery = () => {
      throw lookupFailure("FORBIDDEN");
    };
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount (B's read fails)", false);
    openFork(fork);
    taskIndicatorChatsHosts.answers.set(HOST_B, () => ({
      kind: "chats",
      chatIds: [X],
    }));
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await holding(Y, true);
    const step = await rec.after("Y arrives on B", true);
    expect(readsOf(step, HOST_B)).toBe(1);
    expect(readsOf(step, HOST_A)).toBe(0);
    expect(step.readById).toEqual([[X]]);
  });

  it("F16: a host that refuses the method for good is not asked again by a change", async () => {
    bDiscovery = () => {
      throw new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "This host does not support the method.",
        requestId: "request-1",
        method: "host.notifications.taskIndicatorChats",
        fatalDetails: {
          code: "E_HOST_UNSUPPORTED",
          reason: "This host does not support the method.",
          incompatibleMethods: null,
          upgradeGuidance: {
            clientShouldUpgrade: false,
            hostShouldUpgrade: true,
          },
        },
      });
    };
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount (B refuses the method)", false);
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await holding(Y, true);
    const step = await rec.after("Y arrives on B", false);
    expect(readsOf(step, HOST_B)).toBe(0);
  });

  it("F16: a host that has not answered is not asked again by a change", async () => {
    bDiscovery = () => new Promise<never>(() => undefined);
    const fork = oneChunk("unarchived");
    await act(async () => {});
    const before = discoveryReadsOfB();
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await holding(Y, true);
    await flush();
    expect(discoveryReadsOfB() - before).toBe(0);
  });
});

function sampleForkEvent(chatId: string): ChatForkEvent {
  return {
    kind: "chat-publication-fork",
    episodeId: "episode-1",
    detectedAt: 1_000,
    cause: "sibling-of-receipt",
    diagnostic: "a copied or restored host directory is the usual cause",
    chats: [
      {
        taskId: DISCOVERY_EPIC,
        chatId,
        publicationChatId: chatId,
        chatTitle: "A forked chat",
        incumbent: {
          headSha256: "a".repeat(64),
          parentHeadSha256: null,
          throughRecordSeq: 10,
          capturedAt: 1_000,
          partCount: 3,
        },
        candidate: {
          headSha256: "b".repeat(64),
          parentHeadSha256: null,
          throughRecordSeq: 12,
          capturedAt: 2_000,
          partCount: 4,
        },
        repairEpoch: 1,
        forkOccurrenceId: "occ-1",
      },
    ],
  };
}

/** The fork poll's requester for each host, answering the episode `forkEvents` holds for it. */
function buildForkClients(ready: Arranged): void {
  let requestId = 0;
  for (const hostId of [HOST_A, HOST_B]) {
    const entry = entryForHostId(hostId);
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(ready.harness.queryClient),
      findHostById: (id) => (id === hostId ? entry : null),
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => {
          requestId += 1;
          return `fork-request-${String(requestId)}`;
        },
        handlers: {
          "host.chatFork.get": () => {
            forkGets.push(hostId);
            return { event: forkEvents.get(hostId) ?? null };
          },
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
    );
    forkClients.byHostId.set(hostId, spine.createRequester(entry));
    recordNegotiatedHostManifest(hostId, {
      "host.chatFork.get": { major: 1, minor: 0 },
      ...(hostId === HOST_A
        ? { "epic.listChatRecords": { major: 1, minor: 13 } }
        : {}),
    });
  }
}

function closeFork(fork: Fork, hostId: string): void {
  forkEvents.set(hostId, null);
  fork.rowsB[X] = lit({ pendingFork: false });
  fork.discoveryB.ids = [];
}

function pollAgain(fork: Fork): void {
  act(() => {
    void fork.ready.harness.queryClient.invalidateQueries({
      predicate: (query) => query.queryKey[2] === "host.chatFork.get",
    });
  });
}

/** A list snapshot, as the poll leaves it: the table's rows and the refs, both without what it omits. */
function snapshot(
  session: Pick<OpenedStoreForTest, "store">,
  chats: ReadonlyArray<ChatProjection>,
): void {
  act(() => {
    const state = session.store.getState();
    const seq = state.peekChatIngestSeq();
    state.applyChatRecords(
      chats.map((chat) => recordOf(chat, {})),
      seq,
    );
  });
  seedListedRefs(session, chats);
}

/** The same selection, without act, so it can share a synchronous block with another change. */
function selectHostNow(ready: Arranged, hostId: string): void {
  publishLocalComputer(ready, hostId);
}

const ARCHIVED_Y = ownedChat(Y, HOST_B, {
  chatKind: "agent",
  parentId: BOT_B,
  archivedAt: 5,
  updatedAt: 5,
});

describe("draft 2: what a host's held chats count as a change", () => {
  it("F6: a chat dropped by a snapshot and listed again later is one read", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      holdChats(fork.ready.session, [ARCHIVED_Y]);
    });
    await holding(Y, true);
    const held = await rec.after("Y is held by id", false);
    expect(held.taskIndicatorChats).toEqual([]);
    snapshot(fork.ready.session, ON_B);
    await rec.after("a snapshot omits Y", false);
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 6));
    const listed = await rec.after("Y is listed again", false);
    expect(readsOf(listed, HOST_B)).toBe(1);
  });

  it("D1 (i): deleting a chat held by id, through a confirmed mutation, is one read", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      holdChats(fork.ready.session, [ARCHIVED_Y]);
    });
    await holding(Y, true);
    await rec.after("Y is held by id", false);
    act(() => {
      fork.ready.session.store.getState().applyConfirmedChatMutation({
        kind: "remove",
        ownerUserId: LOOKUP_VIEWER,
        originHostId: HOST_B,
        chatId: Y,
      });
    });
    await holding(Y, false);
    const step = await rec.after("Y is deleted", false);
    expect(readsOf(step, HOST_B)).toBe(1);
    expect(readsOf(step, HOST_A)).toBe(0);
  });

  it("D1 (ii): deleting a chat held by id, through a stream remove, is one read", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      holdChats(fork.ready.session, [ARCHIVED_Y]);
    });
    await holding(Y, true);
    await rec.after("Y is held by id", false);
    removeChat(fork.ready.session, DISCOVERY_EPIC, Y);
    await holding(Y, false);
    const step = await rec.after("Y is removed by the stream", false);
    expect(readsOf(step, HOST_B)).toBe(1);
    expect(readsOf(step, HOST_A)).toBe(0);
  });

  it("D2: a snapshot that drops a chat held by id, and the read that brings it back, cost no read", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      holdChats(fork.ready.session, [ARCHIVED_Y]);
    });
    await holding(Y, true);
    await rec.after("Y is held by id", false);
    snapshot(fork.ready.session, ON_B);
    await holding(Y, false);
    const dropped = await rec.after("a snapshot drops Y", false);
    expect(dropped.taskIndicatorChats).toEqual([]);
    act(() => {
      holdChats(fork.ready.session, [ARCHIVED_Y]);
    });
    await holding(Y, true);
    const back = await rec.after("the read brings Y back", false);
    expect(back.taskIndicatorChats).toEqual([]);
  });

  it("D3: a collaborator's row the projection does not hold costs no read", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      fork.ready.session.store.getState().applyChatRecordRefDelta(
        {
          kind: "upsert",
          epicId: DISCOVERY_EPIC,
          record: lookupRow("worker-collab", {
            ownerUserId: "user-b",
            originHostId: HOST_B,
            parentChatId: BOT_B,
            chatKind: "agent",
          }),
        },
        LOOKUP_VIEWER,
      );
    });
    const step = await rec.after("another owner's row arrives on B", false);
    expect(step.taskIndicatorChats).toEqual([]);
  });

  it("D4: a change that lands as the read settles joins one follow-up, two reads in all", async () => {
    // This listener is added before the strip renders, so on each cache event
    // it runs before the hook's own: Z lands in the store, and the hook's
    // listener then observes it synchronously and asks once, with Z in it.
    const landing = { armed: false };
    beforeRender = (ready) => {
      ready.harness.queryClient.getQueryCache().subscribe((event) => {
        if (
          landing.armed &&
          event.type === "updated" &&
          event.action.type === "success" &&
          isDiscoveryOfB(event.query.queryKey)
        ) {
          landing.armed = false;
          if (arranged === null) throw new Error("No arrangement is mounted");
          upsertSync(
            arranged.session,
            DISCOVERY_EPIC,
            worker("worker-z", HOST_B, BOT_B, 5),
          );
        }
      });
    };
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    const gates = [deferred(), deferred(), deferred()];
    gateDiscoveryOfB(gates, [[], [X], [X]]);
    const before = discoveryReadsOfB();
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await waitFor(() => {
      expect(discoveryReadsOfB() - before).toBe(1);
    });
    landing.armed = true;
    gates.at(0)?.release();
    await waitFor(() => {
      expect(discoveryReadsOfB() - before).toBe(2);
    });
    gates.at(1)?.release();
    gates.at(2)?.release();
    await settled(fork.ready);
    expect(landing.armed).toBe(false);
    await holding("worker-z", true);
    expect(discoveryReadsOfB() - before).toBe(2);
  });

  it("D5: an owed re-ask of a host that became the selected one as the read settled is not sent", async () => {
    // The early listener selects B inside the cache event, before React
    // re-renders: only the live selection check can skip B.
    const landing = { armed: false };
    beforeRender = (ready) => {
      ready.harness.queryClient.getQueryCache().subscribe((event) => {
        if (
          landing.armed &&
          event.type === "updated" &&
          event.action.type === "success" &&
          isDiscoveryOfB(event.query.queryKey)
        ) {
          landing.armed = false;
          selectHostNow(ready, HOST_B);
        }
      });
    };
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    const gates = [deferred(), deferred()];
    gateDiscoveryOfB(gates, [[], [X]]);
    const before = discoveryReadsOfB();
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await waitFor(() => {
      expect(discoveryReadsOfB() - before).toBe(1);
    });
    upsert(
      fork.ready.session,
      DISCOVERY_EPIC,
      worker("worker-z", HOST_B, BOT_B, 5),
    );
    await holding("worker-z", true);
    await flush();
    landing.armed = true;
    gates.at(0)?.release();
    await settled(fork.ready);
    expect(landing.armed).toBe(false);
    expect(selected.current).toBe(HOST_B);
    expect(discoveryReadsOfB() - before).toBe(1);
  });

  it("F16: a change that lands during the failing read is asked once after it settles", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    openFork(fork);
    const gate = deferred();
    let call = 0;
    taskIndicatorChatsHosts.answers.set(HOST_B, async () => {
      call += 1;
      if (call === 1) {
        await gate.promise;
        throw lookupFailure("FORBIDDEN");
      }
      return { kind: "chats", chatIds: [X] };
    });
    const before = discoveryReadsOfB();
    upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
    await waitFor(() => {
      expect(discoveryReadsOfB() - before).toBe(1);
    });
    upsert(
      fork.ready.session,
      DISCOVERY_EPIC,
      worker("worker-z", HOST_B, BOT_B, 5),
    );
    await holding("worker-z", true);
    await flush();
    expect(discoveryReadsOfB() - before).toBe(1);
    gate.release();
    await waitFor(() => {
      expect(xShown()).toBe(true);
    });
    await settled(fork.ready);
    expect(discoveryReadsOfB() - before).toBe(2);
  });
});

const LISTED_Y = worker(Y, HOST_B, BOT_B, 4);

/** `Y`'s stream record, archived at a revision the table accepts over its listed row. */
function archivedRecordOfY() {
  return lookupRow(Y, {
    title: Y,
    originHostId: HOST_B,
    parentChatId: BOT_B,
    chatKind: "agent",
    archived: true,
    archivedAt: 5,
    updatedAt: 9,
    revision: 2,
  });
}

describe("draft 3: a chat the task owns coming and going", () => {
  it("C1: a creation held open is one read, and its record listing it adds none", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      fork.ready.session.store.getState().beginPendingChatCreation({
        chatId: Y,
        hostId: HOST_B,
        parentChatId: BOT_B,
        title: "",
        ownerUserId: LOOKUP_VIEWER,
      });
    });
    await holding(Y, true);
    const created = await rec.after("a creation on B is held open", false);
    expect(readsOf(created, HOST_B)).toBe(1);
    expect(readsOf(created, HOST_A)).toBe(0);
    upsert(fork.ready.session, DISCOVERY_EPIC, LISTED_Y);
    const listed = await rec.after("the stream lists it", false);
    expect(listed.taskIndicatorChats).toEqual([]);
  });

  it("C2: a snapshot that omits a listed chat before its remove frame is one read, and the frame adds none", async () => {
    const fork = mountFork({
      coverage: "unarchived",
      onA: [],
      onB: [...ON_B, LISTED_Y],
      parent: BOT_B,
      namesBAsTaskHost: false,
      feed: "local",
      extraHosts: [],
      xOrigin: HOST_B,
    });
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    snapshot(fork.ready.session, ON_B);
    await holding(Y, false);
    const omitted = await rec.after("a snapshot omits Y", false);
    expect(readsOf(omitted, HOST_B)).toBe(1);
    removeChat(fork.ready.session, DISCOVERY_EPIC, Y);
    const removed = await rec.after("Y's remove frame", false);
    expect(removed.taskIndicatorChats).toEqual([]);
  });

  it("C3: archiving a listed chat that stays held is no read, and a snapshot then omitting it is one", async () => {
    const fork = mountFork({
      coverage: "unarchived",
      onA: [],
      onB: [...ON_B, LISTED_Y],
      parent: BOT_B,
      namesBAsTaskHost: false,
      feed: "local",
      extraHosts: [],
      xOrigin: HOST_B,
    });
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    applyFrame(fork.ready.session, {
      kind: "upsert",
      epicId: DISCOVERY_EPIC,
      record: archivedRecordOfY(),
    });
    const archived = await rec.after("the stream archives Y", false);
    expect(archived.taskIndicatorChats).toEqual([]);
    snapshot(fork.ready.session, ON_B);
    await holding(Y, false);
    const omitted = await rec.after("a snapshot omits Y", false);
    expect(readsOf(omitted, HOST_B)).toBe(1);
  });

  it("C4: a metadata-only frame for a chat held by id, and a snapshot that drops it while its ref stays, are no read", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      holdChats(fork.ready.session, [ARCHIVED_Y]);
    });
    await holding(Y, true);
    await rec.after("Y is held by id", false);
    applyFrame(fork.ready.session, {
      kind: "upsert",
      epicId: DISCOVERY_EPIC,
      record: archivedRecordOfY(),
    });
    const framed = await rec.after("an archived frame for Y lists it", false);
    expect(framed.taskIndicatorChats).toEqual([]);
    act(() => {
      const state = fork.ready.session.store.getState();
      state.applyChatRecords(
        ON_B.map((chat) => recordOf(chat, {})),
        state.peekChatIngestSeq(),
      );
    });
    await holding(Y, false);
    const dropped = await rec.after("a snapshot drops Y, its ref stays", false);
    expect(dropped.taskIndicatorChats).toEqual([]);
    act(() => {
      holdChats(fork.ready.session, [ARCHIVED_Y]);
    });
    await holding(Y, true);
    const back = await rec.after("the read brings Y back", false);
    // A known extra read: Y's ref survived the snapshot, so its return by id
    // counts as the task's own chat arriving.
    expect(readsOf(back, HOST_B)).toBe(1);
  });

  it.each(MODES)(
    "C5 %s: a listed change and an ordinary invalidation in one block",
    async (coverage) => {
      const fork = oneChunk(coverage);
      const rec = recorder(fork.ready);
      await rec.after("mount", false);
      act(() => {
        upsertSync(
          fork.ready.session,
          DISCOVERY_EPIC,
          worker("worker-z", HOST_B, BOT_B, 5),
        );
        invalidateNotificationIndicators(
          fork.ready.harness.queryClient,
          HOST_B,
          null,
        );
      });
      await holding("worker-z", true);
      const step = await rec.after("a change and an invalidation", false);
      expect(readsOf(step, HOST_B)).toBe(coverage === "whole" ? 0 : 1);
      // The one aborted request is B's indicator chunk, which the change
      // re-keys while the invalidation refetches it: whole coverage, which asks
      // no discovery, aborts the same one. The discovery read is never aborted.
      expect(
        fork.ready.harness.hosts.get(HOST_B)?.abortedRequestIds,
      ).toHaveLength(1);
    },
  );

  it("C6: a read that starts for another reason covers a change queued before it", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    const query = fork.ready.harness.queryClient
      .getQueryCache()
      .findAll()
      .find((candidate) => isDiscoveryOfB(candidate.queryKey));
    if (query === undefined) throw new Error("B's discovery has no query");
    act(() => {
      upsertSync(
        fork.ready.session,
        DISCOVERY_EPIC,
        worker("worker-z", HOST_B, BOT_B, 5),
      );
      void fork.ready.harness.queryClient.refetchQueries({
        queryKey: query.queryKey,
        exact: true,
      });
    });
    await holding("worker-z", true);
    const step = await rec.after(
      "a change, then a read of another cause",
      false,
    );
    expect(readsOf(step, HOST_B)).toBe(1);
    expect(fork.ready.harness.hosts.get(HOST_B)?.abortedRequestIds).toEqual([]);
  });
});

const HOST_C = "zhost-c";

describe("draft 4: arrival fixes what counts as the task's own", () => {
  it("E1: an archived chat the stream newly delivers is one read", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    applyFrame(fork.ready.session, {
      kind: "upsert",
      epicId: DISCOVERY_EPIC,
      record: archivedRecordOfY(),
    });
    await holding(Y, true);
    const step = await rec.after("the stream delivers an archived Y", false);
    expect(readsOf(step, HOST_B)).toBe(1);
    expect(readsOf(step, HOST_A)).toBe(0);
  });

  it("E2: a batch over two hosts asks each once and aborts neither's read", async () => {
    const fork = mountFork({
      coverage: "unarchived",
      onA: [],
      onB: ON_B,
      parent: BOT_B,
      namesBAsTaskHost: true,
      feed: "local",
      extraHosts: [HOST_C],
      xOrigin: HOST_B,
    });
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      upsertSync(
        fork.ready.session,
        DISCOVERY_EPIC,
        worker("worker-c", HOST_C, BOT_B, 5),
      );
      clearNotificationIndicatorCaches(fork.ready.harness.queryClient);
    });
    await holding("worker-c", true);
    const step = await rec.after("a change on C and a cache clear", false);
    expect(readsOf(step, HOST_B)).toBe(1);
    expect(readsOf(step, HOST_C)).toBe(1);
    expect(step.taskIndicatorChats.indexOf(HOST_B)).toBeLessThan(
      step.taskIndicatorChats.indexOf(HOST_C),
    );
    expect(fork.ready.harness.hosts.get(HOST_C)?.abortedRequestIds).toEqual([]);
  });

  it("R-res (a known gap): a chat held by id that a snapshot dropped, and then its remove frame, are no read", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      holdChats(fork.ready.session, [ARCHIVED_Y]);
    });
    await holding(Y, true);
    await rec.after("Y is held by id", false);
    snapshot(fork.ready.session, ON_B);
    await holding(Y, false);
    const dropped = await rec.after("a snapshot drops Y", false);
    expect(dropped.taskIndicatorChats).toEqual([]);
    removeChat(fork.ready.session, DISCOVERY_EPIC, Y);
    const removed = await rec.after(
      "Y's remove frame, after the row is gone",
      false,
    );
    expect(removed.taskIndicatorChats).toEqual([]);
  });
});

describe("draft 5: a snapshot that names a held chat makes it the task's own", () => {
  it("N1: a chat read by id, named by the list, then deleted with the snapshot first", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      holdChats(fork.ready.session, [ARCHIVED_Y]);
    });
    await holding(Y, true);
    const byId = await rec.after("Y arrives by id, archived", false);
    expect(readsOf(byId, HOST_B)).toBe(0);
    applyFrame(fork.ready.session, {
      kind: "upsert",
      epicId: DISCOVERY_EPIC,
      record: lookupRow(Y, {
        title: Y,
        originHostId: HOST_B,
        parentChatId: BOT_B,
        chatKind: "agent",
        archived: false,
        archivedAt: null,
        updatedAt: 9,
        revision: 2,
      }),
    });
    const framed = await rec.after("a stream frame unarchives Y", false);
    expect(readsOf(framed, HOST_B)).toBe(0);
    snapshot(fork.ready.session, [...ON_B, LISTED_Y]);
    const named = await rec.after("a snapshot names Y", false);
    expect(readsOf(named, HOST_B)).toBe(0);
    snapshot(fork.ready.session, ON_B);
    await holding(Y, false);
    const omitted = await rec.after(
      "a snapshot omits Y, deleted on the host",
      false,
    );
    expect(readsOf(omitted, HOST_B)).toBe(1);
    removeChat(fork.ready.session, DISCOVERY_EPIC, Y);
    const removed = await rec.after("Y's remove frame", false);
    expect(removed.taskIndicatorChats).toEqual([]);
  });

  it("N2: the surviving-ref race costs at most two reads in all", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      holdChats(fork.ready.session, [ARCHIVED_Y]);
    });
    await holding(Y, true);
    await rec.after("Y is held by id", false);
    applyFrame(fork.ready.session, {
      kind: "upsert",
      epicId: DISCOVERY_EPIC,
      record: archivedRecordOfY(),
    });
    await rec.after("an archived frame for Y lists it", false);
    act(() => {
      const state = fork.ready.session.store.getState();
      state.applyChatRecords(
        ON_B.map((chat) => recordOf(chat, {})),
        state.peekChatIngestSeq(),
      );
    });
    await holding(Y, false);
    await rec.after("a snapshot drops Y, its ref stays", false);
    act(() => {
      holdChats(fork.ready.session, [ARCHIVED_Y]);
    });
    await holding(Y, true);
    const back = await rec.after("the read brings Y back", false);
    snapshot(fork.ready.session, ON_B);
    await holding(Y, false);
    const retired = await rec.after(
      "the next snapshot omits Y and retires its ref",
      false,
    );
    // The documented bound of the race: one read for the return, one for the retiring snapshot.
    expect(readsOf(back, HOST_B)).toBe(1);
    expect(readsOf(retired, HOST_B)).toBe(1);
  });
});

describe("draft 6: a held chat with an unarchived row and a ref on the host is the task's own", () => {
  it("N3: a stream ref newer than the snapshot that names Y still makes Y the task's own", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      holdChats(fork.ready.session, [ARCHIVED_Y]);
    });
    await holding(Y, true);
    const byId = await rec.after("Y is held by id, archived", false);
    expect(readsOf(byId, HOST_B)).toBe(0);

    // The snapshot is dispatched first; a stream upsert of Y lands after that
    // dispatch; the snapshot is applied last and keeps the newer ref.
    const store = fork.ready.session.store;
    const rowsSeq = store.getState().peekChatIngestSeq();
    const refsSeq = store.getState().chatRecordRefs.seq;
    applyFrame(fork.ready.session, {
      kind: "upsert",
      epicId: DISCOVERY_EPIC,
      record: lookupRow(Y, {
        title: Y,
        originHostId: HOST_B,
        parentChatId: BOT_B,
        chatKind: "agent",
        archived: false,
        archivedAt: null,
        updatedAt: 9,
        revision: 2,
      }),
    });
    const framed = await rec.after(
      "a stream frame unarchives Y after the snapshot left",
      false,
    );
    expect(readsOf(framed, HOST_B)).toBe(0);
    const snapshotChats = [...ON_B, LISTED_Y];
    act(() => {
      store.getState().applyChatRecords(
        snapshotChats.map((chat) => recordOf(chat, {})),
        rowsSeq,
      );
      store.getState().applyChatRecordRefs(
        snapshotChats.map((chat) => ({
          chatId: chat.id,
          ownerUserId: LOOKUP_VIEWER,
          originHostId: chat.hostId ?? "",
          title: chat.title,
          publicId: null,
          pendingMove: false,
        })),
        refsSeq,
        true,
        LOOKUP_VIEWER,
      );
    });
    const named = await rec.after(
      "the snapshot is applied, the newer ref kept",
      false,
    );
    expect(readsOf(named, HOST_B)).toBe(0);

    snapshot(fork.ready.session, ON_B);
    await holding(Y, false);
    const omitted = await rec.after(
      "a snapshot omits Y, deleted on the host",
      false,
    );
    expect(readsOf(omitted, HOST_B)).toBe(1);
    removeChat(fork.ready.session, DISCOVERY_EPIC, Y);
    const removed = await rec.after("Y's remove frame", false);
    expect(removed.taskIndicatorChats).toEqual([]);
  });

  it("N4 (a residual): a chat held by id with a ref, after the watch is taken afresh, costs one extra read when the snapshot retires it", async () => {
    const fork = oneChunk("unarchived");
    const rec = recorder(fork.ready);
    await rec.after("mount", false);
    act(() => {
      holdChats(fork.ready.session, [ARCHIVED_Y]);
    });
    await holding(Y, true);
    applyFrame(fork.ready.session, {
      kind: "upsert",
      epicId: DISCOVERY_EPIC,
      record: archivedRecordOfY(),
    });
    const framed = await rec.after(
      "Y is held by id and an archived frame adds its ref",
      false,
    );
    expect(readsOf(framed, HOST_B)).toBe(0);
    selectHost(fork.ready, HOST_B);
    await waitFor(() => {
      expect(selected.current).toBe(HOST_B);
    });
    selectHost(fork.ready, HOST_A);
    await waitFor(() => {
      expect(selected.current).toBe(HOST_A);
    });
    const reselected = await rec.after("B is selected, then A again", false);
    expect(readsOf(reselected, HOST_B)).toBe(0);
    snapshot(fork.ready.session, ON_B);
    await holding(Y, false);
    const retired = await rec.after(
      "a snapshot drops Y and retires its ref",
      false,
    );
    // The documented extra read: the fresh baseline takes the held Y as the task's own.
    expect(readsOf(retired, HOST_B)).toBe(1);
  });
});

describe("F15: the fork poll with the strip", () => {
  it.each(MODES)(
    "(i) %s: a fork open on B shows once B is selected, as the poll's first open read invalidates it",
    async (coverage) => {
      forkPoll = true;
      forkEvents.set(HOST_B, sampleForkEvent(X));
      const fork = oneChunk(coverage);
      const rec = recorder(fork.ready);
      await rec.after("mount", false);
      openFork(fork);
      const idle = await rec.after("the fork opens on B, A selected", false);
      expect(idle.taskIndicatorChats).toEqual([]);
      selectHost(fork.ready, HOST_B);
      await waitFor(() => {
        expect(selected.current).toBe(HOST_B);
      });
      await rec.after("B is selected", true);
      expectSteps(`F15i ${coverage}`, { steps: rec.steps });
    },
  );

  it.each(MODES)(
    "(ii) %s: with A selected, a fork that closes on B stays shown until a membership change on B",
    async (coverage) => {
      forkPoll = true;
      forkEvents.set(HOST_B, sampleForkEvent(X));
      const fork = oneChunk(coverage);
      const rec = recorder(fork.ready);
      await rec.after("mount", false);
      openFork(fork);
      upsert(fork.ready.session, DISCOVERY_EPIC, worker(Y, HOST_B, BOT_B, 4));
      await holding(Y, true);
      await rec.after("a worker arrives, X shows", true);
      closeFork(fork, HOST_B);
      pollAgain(fork);
      await rec.after("the fork closes on B, A selected", true);
      upsert(
        fork.ready.session,
        DISCOVERY_EPIC,
        worker("worker-y2", HOST_B, BOT_B, 5),
      );
      await holding("worker-y2", true);
      await rec.after("a membership change on B", false);
      expectSteps(`F15ii-A ${coverage}`, { steps: rec.steps });
    },
  );

  it.each(MODES)(
    "(ii) %s: with B selected, the close edge clears it",
    async (coverage) => {
      forkPoll = true;
      forkEvents.set(HOST_B, sampleForkEvent(X));
      const fork = oneChunk(coverage);
      const rec = recorder(fork.ready);
      await rec.after("mount", false);
      openFork(fork);
      selectHost(fork.ready, HOST_B);
      await waitFor(() => {
        expect(selected.current).toBe(HOST_B);
      });
      await rec.after("B is selected, the fork is open", true);
      closeFork(fork, HOST_B);
      pollAgain(fork);
      await waitFor(() => {
        expect(xShown()).toBe(false);
      });
      await rec.after("the fork closes on B", false);
      expectSteps(`F15ii-B ${coverage}`, { steps: rec.steps });
    },
  );
});

/**
 * What each case observed, by case and coverage: every step with whether X shows after it, and the
 * increments since the step before, by host and method. A chunk of more than six ids is its size and ends.
 */
const PINS: Record<string, ReadonlyArray<unknown>> = {
  "R0 whole": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
  ],
  "R0 unarchived": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2"]],
      },
      taskIndicatorChats: [HOST_A, HOST_B],
      discoveryEpics: [DISCOVERY_EPIC, DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [DISCOVERY_EPIC],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
  ],
  "R1 whole": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "Y arrives on B",
      indicatorState: {
        [HOST_A]: [
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork", "worker-y"],
        ],
        [HOST_B]: [
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork", "worker-y"],
        ],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
  ],
  "R1 unarchived": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2"]],
      },
      taskIndicatorChats: [HOST_A, HOST_B],
      discoveryEpics: [DISCOVERY_EPIC, DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [DISCOVERY_EPIC],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "Y arrives on B",
      indicatorState: {
        [HOST_A]: [
          ["bot-on-b", "worker-b1", "worker-b2", "worker-y"],
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork", "worker-y"],
        ],
        [HOST_B]: [
          ["bot-on-b", "worker-b1", "worker-b2", "worker-y"],
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork", "worker-y"],
        ],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [["worker-fork"]],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
  ],
  "R2a whole": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [
          {
            count: 500,
            first: "bot-on-b",
            last: "w-497",
            hasX: true,
          },
          {
            count: 62,
            first: "w-498",
            last: "w-559",
            hasX: false,
          },
        ],
        [HOST_B]: [
          {
            count: 500,
            first: "bot-on-b",
            last: "w-497",
            hasX: true,
          },
          {
            count: 62,
            first: "w-498",
            last: "w-559",
            hasX: false,
          },
        ],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "w-600 arrives on B",
      indicatorState: {
        [HOST_A]: [
          {
            count: 63,
            first: "w-498",
            last: "w-600",
            hasX: false,
          },
        ],
        [HOST_B]: [
          {
            count: 63,
            first: "w-498",
            last: "w-600",
            hasX: false,
          },
        ],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
  ],
  "R2b whole": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [
          {
            count: 500,
            first: "bot-on-b",
            last: "w-497",
            hasX: true,
          },
          {
            count: 62,
            first: "w-498",
            last: "w-559",
            hasX: false,
          },
        ],
        [HOST_B]: [
          {
            count: 500,
            first: "bot-on-b",
            last: "w-497",
            hasX: true,
          },
          {
            count: 62,
            first: "w-498",
            last: "w-559",
            hasX: false,
          },
        ],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "w-0285 arrives on B",
      indicatorState: {
        [HOST_A]: [
          {
            count: 500,
            first: "bot-on-b",
            last: "w-496",
            hasX: true,
          },
          {
            count: 63,
            first: "w-497",
            last: "w-559",
            hasX: false,
          },
        ],
        [HOST_B]: [
          {
            count: 500,
            first: "bot-on-b",
            last: "w-496",
            hasX: true,
          },
          {
            count: 63,
            first: "w-497",
            last: "w-559",
            hasX: false,
          },
        ],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
  ],
  "R2a unarchived": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [
          {
            count: 500,
            first: "bot-on-b",
            last: "w-498",
            hasX: false,
          },
          {
            count: 61,
            first: "w-499",
            last: "w-559",
            hasX: false,
          },
        ],
        [HOST_B]: [
          {
            count: 500,
            first: "bot-on-b",
            last: "w-498",
            hasX: false,
          },
          {
            count: 61,
            first: "w-499",
            last: "w-559",
            hasX: false,
          },
        ],
      },
      taskIndicatorChats: [HOST_A, HOST_B],
      discoveryEpics: [DISCOVERY_EPIC, DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [DISCOVERY_EPIC],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "w-600 arrives on B",
      indicatorState: {
        [HOST_A]: [
          {
            count: 62,
            first: "w-499",
            last: "w-600",
            hasX: false,
          },
          {
            count: 500,
            first: "bot-on-b",
            last: "w-497",
            hasX: true,
          },
          {
            count: 63,
            first: "w-498",
            last: "w-600",
            hasX: false,
          },
        ],
        [HOST_B]: [
          {
            count: 62,
            first: "w-499",
            last: "w-600",
            hasX: false,
          },
          {
            count: 500,
            first: "bot-on-b",
            last: "w-497",
            hasX: true,
          },
          {
            count: 63,
            first: "w-498",
            last: "w-600",
            hasX: false,
          },
        ],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [["w-0295"]],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
  ],
  "R2b unarchived": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [
          {
            count: 500,
            first: "bot-on-b",
            last: "w-498",
            hasX: false,
          },
          {
            count: 61,
            first: "w-499",
            last: "w-559",
            hasX: false,
          },
        ],
        [HOST_B]: [
          {
            count: 500,
            first: "bot-on-b",
            last: "w-498",
            hasX: false,
          },
          {
            count: 61,
            first: "w-499",
            last: "w-559",
            hasX: false,
          },
        ],
      },
      taskIndicatorChats: [HOST_A, HOST_B],
      discoveryEpics: [DISCOVERY_EPIC, DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [DISCOVERY_EPIC],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "w-0285 arrives on B",
      indicatorState: {
        [HOST_A]: [
          {
            count: 500,
            first: "bot-on-b",
            last: "w-497",
            hasX: false,
          },
          {
            count: 62,
            first: "w-498",
            last: "w-559",
            hasX: false,
          },
          {
            count: 500,
            first: "bot-on-b",
            last: "w-496",
            hasX: true,
          },
          {
            count: 63,
            first: "w-497",
            last: "w-559",
            hasX: false,
          },
        ],
        [HOST_B]: [
          {
            count: 500,
            first: "bot-on-b",
            last: "w-497",
            hasX: false,
          },
          {
            count: 62,
            first: "w-498",
            last: "w-559",
            hasX: false,
          },
          {
            count: 500,
            first: "bot-on-b",
            last: "w-496",
            hasX: true,
          },
          {
            count: 63,
            first: "w-497",
            last: "w-559",
            hasX: false,
          },
        ],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [["w-0295"]],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
  ],
  "R3a whole": [
    {
      step: "mount (key K0)",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "Y held (key K1)",
      indicatorState: {
        [HOST_A]: [
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork", "worker-y"],
        ],
        [HOST_B]: [
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork", "worker-y"],
        ],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "Y dropped (back to K0)",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
  ],
  "R3b whole": [
    {
      step: "mount (key K0)",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "Y held (key K1)",
      indicatorState: {
        [HOST_A]: [
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork", "worker-y"],
        ],
        [HOST_B]: [
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork", "worker-y"],
        ],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "Y dropped (back to K0)",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
  ],
  "R3a unarchived": [
    {
      step: "mount (key K0)",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2"]],
      },
      taskIndicatorChats: [HOST_A, HOST_B],
      discoveryEpics: [DISCOVERY_EPIC, DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [DISCOVERY_EPIC],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "Y held (key K1)",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-y"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-y"]],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "Y dropped (back to K0)",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [["worker-fork"]],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
  ],
  "R3b unarchived": [
    {
      step: "mount (key K0)",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2"]],
      },
      taskIndicatorChats: [HOST_A, HOST_B],
      discoveryEpics: [DISCOVERY_EPIC, DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [DISCOVERY_EPIC],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "Y held (key K1)",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-y"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-y"]],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "Y dropped (back to K0)",
      indicatorState: {
        [HOST_A]: [
          ["bot-on-b", "worker-b1", "worker-b2"],
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork"],
        ],
        [HOST_B]: [
          ["bot-on-b", "worker-b1", "worker-b2"],
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork"],
        ],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [["worker-fork"]],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
  ],
  "R4 whole": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [
          ["bot-on-a", "worker-visible-on-a"],
          ["bot-on-a", "worker-fork", "worker-visible-on-a"],
        ],
        [HOST_B]: [["worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "Y arrives on B",
      indicatorState: {
        [HOST_A]: [
          ["bot-on-a", "worker-fork", "worker-visible-on-a", "worker-y"],
        ],
        [HOST_B]: [["worker-fork", "worker-y"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
  ],
  "R4 unarchived": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-a", "worker-visible-on-a"]],
      },
      taskIndicatorChats: [HOST_A, HOST_B],
      discoveryEpics: [DISCOVERY_EPIC, DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [DISCOVERY_EPIC],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "Y arrives on B",
      indicatorState: {
        [HOST_A]: [
          ["bot-on-a", "worker-visible-on-a", "worker-y"],
          ["bot-on-a", "worker-fork", "worker-visible-on-a", "worker-y"],
        ],
        [HOST_B]: [["worker-y"], ["worker-fork", "worker-y"]],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [["worker-fork"]],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
  ],
  "a whole": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "a chat of the other task arrives on B",
      indicatorState: {
        [HOST_B]: [
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork", "worker-u"],
        ],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
  ],
  "a unarchived": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2"]],
      },
      taskIndicatorChats: [HOST_A, HOST_B],
      discoveryEpics: [DISCOVERY_EPIC, DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [DISCOVERY_EPIC],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "a chat of the other task arrives on B",
      indicatorState: {
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-u"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
  ],
  "b whole": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "snapshot burst",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
  ],
  "b unarchived": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2"]],
      },
      taskIndicatorChats: [HOST_A, HOST_B],
      discoveryEpics: [DISCOVERY_EPIC, DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [DISCOVERY_EPIC],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "fork opens",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "snapshot burst",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
  ],
  "F5 unarchived": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2"]],
      },
      taskIndicatorChats: [HOST_A, HOST_B],
      discoveryEpics: [DISCOVERY_EPIC, DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [DISCOVERY_EPIC],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "B's indicators invalidated",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [
          ["bot-on-b", "worker-b1", "worker-b2"],
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork"],
        ],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [["worker-fork"]],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
  ],
  "F15i whole": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [HOST_A],
      xShown: false,
    },
    {
      step: "the fork opens on B, A selected",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "B is selected",
      indicatorState: {
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [HOST_B],
      xShown: true,
    },
  ],
  "F15i unarchived": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2"]],
      },
      taskIndicatorChats: [HOST_A, HOST_B],
      discoveryEpics: [DISCOVERY_EPIC, DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [DISCOVERY_EPIC],
      forkPoll: [HOST_A],
      xShown: false,
    },
    {
      step: "the fork opens on B, A selected",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
    {
      step: "B is selected",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [
          ["bot-on-b", "worker-b1", "worker-b2"],
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork"],
        ],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [["worker-fork"]],
      listTaskHosts: [],
      forkPoll: [HOST_B],
      xShown: true,
    },
  ],
  "F15ii-A whole": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [HOST_A],
      xShown: false,
    },
    {
      step: "a worker arrives, X shows",
      indicatorState: {
        [HOST_A]: [
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork", "worker-y"],
        ],
        [HOST_B]: [
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork", "worker-y"],
        ],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
    {
      step: "the fork closes on B, A selected",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [HOST_A],
      xShown: true,
    },
    {
      step: "a membership change on B",
      indicatorState: {
        [HOST_A]: [
          [
            "bot-on-b",
            "worker-b1",
            "worker-b2",
            "worker-fork",
            "worker-y",
            "worker-y2",
          ],
        ],
        [HOST_B]: [
          [
            "bot-on-b",
            "worker-b1",
            "worker-b2",
            "worker-fork",
            "worker-y",
            "worker-y2",
          ],
        ],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
  ],
  "F15ii-A unarchived": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2"]],
      },
      taskIndicatorChats: [HOST_A, HOST_B],
      discoveryEpics: [DISCOVERY_EPIC, DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [DISCOVERY_EPIC],
      forkPoll: [HOST_A],
      xShown: false,
    },
    {
      step: "a worker arrives, X shows",
      indicatorState: {
        [HOST_A]: [
          ["bot-on-b", "worker-b1", "worker-b2", "worker-y"],
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork", "worker-y"],
        ],
        [HOST_B]: [
          ["bot-on-b", "worker-b1", "worker-b2", "worker-y"],
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork", "worker-y"],
        ],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [["worker-fork"]],
      listTaskHosts: [],
      forkPoll: [],
      xShown: true,
    },
    {
      step: "the fork closes on B, A selected",
      indicatorState: {},
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [HOST_A],
      xShown: true,
    },
    {
      step: "a membership change on B",
      indicatorState: {
        [HOST_A]: [
          [
            "bot-on-b",
            "worker-b1",
            "worker-b2",
            "worker-fork",
            "worker-y",
            "worker-y2",
          ],
        ],
        [HOST_B]: [
          [
            "bot-on-b",
            "worker-b1",
            "worker-b2",
            "worker-fork",
            "worker-y",
            "worker-y2",
          ],
        ],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [],
      forkPoll: [],
      xShown: false,
    },
  ],
  "F15ii-B whole": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [HOST_A],
      xShown: false,
    },
    {
      step: "B is selected, the fork is open",
      indicatorState: {
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [HOST_B],
      xShown: true,
    },
    {
      step: "the fork closes on B",
      indicatorState: {
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [],
      discoveryEpics: [],
      readById: [],
      listTaskHosts: [],
      forkPoll: [HOST_B],
      xShown: false,
    },
  ],
  "F15ii-B unarchived": [
    {
      step: "mount",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2"]],
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2"]],
      },
      taskIndicatorChats: [HOST_A, HOST_B],
      discoveryEpics: [DISCOVERY_EPIC, DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [DISCOVERY_EPIC],
      forkPoll: [HOST_A],
      xShown: false,
    },
    {
      step: "B is selected, the fork is open",
      indicatorState: {
        [HOST_A]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
        [HOST_B]: [
          ["bot-on-b", "worker-b1", "worker-b2"],
          ["bot-on-b", "worker-b1", "worker-b2", "worker-fork"],
        ],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [["worker-fork"]],
      listTaskHosts: [],
      forkPoll: [HOST_B],
      xShown: true,
    },
    {
      step: "the fork closes on B",
      indicatorState: {
        [HOST_B]: [["bot-on-b", "worker-b1", "worker-b2", "worker-fork"]],
      },
      taskIndicatorChats: [HOST_B],
      discoveryEpics: [DISCOVERY_EPIC],
      readById: [],
      listTaskHosts: [],
      forkPoll: [HOST_B],
      xShown: false,
    },
  ],
};

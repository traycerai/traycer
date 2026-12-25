import { type ReactNode, useEffect } from "react";
import { create } from "zustand";
import type { LaneSessionDriver } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HOST_A,
  HOST_B,
  taskIndicatorChatsHosts,
  type TaskIndicatorChatsReply,
} from "@/components/notifications/__tests__/chat-indicator-host-scopes-state";
import { TopLevelTabHost } from "@/components/layout/top-level-tab-host";
import { TabStripIndicatorScope } from "@/components/layout/tabs/tab-strip-indicator-scope";
import { useHeaderTabIndicators } from "@/components/layout/tabs/header-tab-presentation";
import { TaskListChatIndicatorScope } from "@/components/layout/tabs/side-strip/task-summary-bots";
import {
  lit,
  type OwnedIndicatorRows,
} from "@/components/notifications/__tests__/chat-indicator-host-scopes-fixture";
import { epicTab } from "@/components/layout/tabs/side-strip/__tests__/strip-sections-fixture";
import {
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
} from "@/stores/notifications/host-notifications-store";
import { fetchesSettled } from "@/components/notifications/__tests__/chat-indicator-host-scopes-fixture";
import {
  createLookupHost,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  signInLookupViewer,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { invalidateNotificationIndicators } from "@/lib/notifications/notification-indicator-cache";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { notificationsQueryKeys } from "@/lib/query-keys";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  useStripTaskAgents,
  type StripTaskAgents,
} from "@/components/layout/tabs/side-strip/strip-task-agents";
import {
  useStripTaskGroup,
  type StripTaskGroup,
} from "@/components/layout/tabs/side-strip/strip-task-group";
import {
  __resetEpicParkingForTests,
  isEpicParked,
} from "@/lib/epics/epic-parking";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  installTestLaneEpicSessions,
  TEST_EPIC_TAB_NAME,
  serveTestLaneEpicTask,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import { createDesktopWindowsBridgeForTests } from "@/lib/windows/test-support/desktop-windows-bridge";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useTabsStore } from "@/stores/tabs/store";
import type { HeaderTab, TabRef } from "@/stores/tabs/types";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { MAX_RETAINED_TOP_LEVEL_SURFACES } from "@/stores/tabs/top-level-surface-retention";
import {
  ARCHIVED,
  BOT,
  VISIBLE,
  ownedChat,
  arrangeDiscovery,
  DISCOVERY_EPIC,
  DISCOVERY_TAB_ID,
  holdChats,
  listedChats,
  resetDiscoveryState,
  type Arranged,
} from "@/hooks/chats/__tests__/task-indicator-discovery-fixture";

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
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useRouterState: (options: {
      readonly select?: (state: {
        readonly location: {
          readonly pathname: string;
          readonly search: Record<string, unknown>;
        };
      }) => unknown;
    }) => options.select?.({ location: { pathname: "/", search: {} } }) ?? "/",
  };
});

// The surface of a task opens the task's session as the real one does, by
// attaching to the controller, and provides the session and its client to
// the tile reads it runs. Its body is not under test.
vi.mock("@/components/epic-tabs/epic-surface", async () => {
  const { getEpicSessionController: controllerOf } =
    await import("@/lib/registries/epic-session-controller");
  const { EpicSessionContext, EpicSessionHostClientContext } =
    await import("@/lib/registries/epic-session-registry");
  const { useTaskSurfaceLookups } =
    await import("@/hooks/chats/use-task-chat-lookups");
  const { useSyncExternalStore } = await import("react");
  const { useTabSurfaceActivity } =
    await import("@/components/layout/tab-surface-activity-hooks");
  const { setEpicSurfaceVisibility } =
    await import("@/lib/browser-view/tiles/surface-host-opened-tab");

  function TileReads(props: { readonly tabId: string }) {
    useTaskSurfaceLookups(props.tabId);
    return null;
  }

  function AttachingSurface(props: {
    readonly epicId: string;
    readonly tabId: string;
  }) {
    const { epicId, tabId } = props;
    const controller = controllerOf();
    const activity = useTabSurfaceActivity();
    useEffect(() => {
      setEpicSurfaceVisibility(epicId, tabId, activity.visible);
      return () => {
        setEpicSurfaceVisibility(epicId, tabId, false);
      };
    }, [activity.visible, epicId, tabId]);
    useEffect(
      () => controller.attachSurface(epicId, tabId),
      [controller, epicId, tabId],
    );
    const handle = useSyncExternalStore(
      (listener) => controller.subscribe(listener),
      () => controller.readTabSnapshot(epicId, tabId).handle,
    );
    const client = useSyncExternalStore(
      (listener) => controller.subscribe(listener),
      () => controller.readTabSnapshot(epicId, tabId).sessionHostClient,
    );
    if (handle === null) return null;
    return (
      <EpicSessionContext.Provider value={handle}>
        <EpicSessionHostClientContext.Provider value={client}>
          <TileReads tabId={tabId} />
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    );
  }
  return { EpicSurface: AttachingSurface };
});

const TAB_T = "tab-t";
const TAB_T2 = "tab-t2";
const OTHERS: ReadonlyArray<TabRef> = Array.from(
  { length: MAX_RETAINED_TOP_LEVEL_SURFACES },
  (_value, index) => ({ kind: "epic" as const, id: `other-${String(index)}` }),
);
const T_REF: TabRef = { kind: "epic", id: TAB_T };
const T2_REF: TabRef = { kind: "epic", id: TAB_T2 };
let taskTabs: ReadonlyArray<TabRef> = [T_REF];
let shownTabs: ReadonlyArray<TabRef> = [T_REF];

let stripOrderOverride: ReadonlyArray<TabRef> | null = null;

function allRefs(): ReadonlyArray<TabRef> {
  if (stripOrderOverride !== null) return stripOrderOverride;
  return [
    ...shownTabs,
    ...OTHERS,
    ...taskTabs.filter((ref) => !shownTabs.includes(ref)),
  ];
}
function tabOn(hostId: string): HeaderTab {
  return { ...epicTab(DISCOVERY_EPIC), id: TAB_T, hostId };
}

/** The task's tab as the strip lists it: on the host it was opened on. */
let tTab: HeaderTab = tabOn(HOST_A);

let arranged: Arranged;
const laneSessions: LaneSessionDriver[] = [];
let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

function reply(chatIds: string[]): TaskIndicatorChatsReply {
  return { kind: "chats", chatIds };
}

function focus(ref: TabRef): void {
  useTabsStore.setState((state) => ({
    ...state,
    items: allRefs().map((candidate) => ({
      kind: "tab" as const,
      id: `tab:${candidate.kind}:${candidate.id}`,
      ref: candidate,
    })),
    activeItemId: `tab:${ref.kind}:${ref.id}`,
    stripOrder: allRefs(),
  }));
}

function openTabs(): void {
  for (const ref of allRefs()) {
    const epicId = taskTabs.includes(ref) ? DISCOVERY_EPIC : ref.id;
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(ref.id, epicId, TEST_EPIC_TAB_NAME);
  }
  useTabsStore.setState((state) => ({
    ...state,
    systemTabs: { history: null, settings: null },
  }));
}

interface StripSeen {
  readonly agents: StripTaskAgents;
  readonly group: StripTaskGroup | null;
}

const strip: { current: StripSeen | null } = { current: null };

function StripReads(): ReactNode {
  const agents = useStripTaskAgents(DISCOVERY_EPIC);
  const group = useStripTaskGroup(tTab, true, null);
  useEffect(() => {
    strip.current = { agents, group };
  });
  return null;
}

function stripNow(): StripSeen {
  if (strip.current === null) throw new Error("the strip has not rendered");
  return strip.current;
}

/** The agents the strip lists for the task, each with the status it draws. */
function stripAgents(): Array<readonly [string, string]> {
  return stripNow().agents.agents.map((agent) => [agent.id, agent.status]);
}

/** Whether the task's strip row can expand to show agents. */
function stripExpandable(): boolean {
  const { group } = stripNow();
  return group !== null && group.disclosure !== null;
}

/** The desktop strip's task row: it registers the demand and lists the agents. */
function Strip(): ReactNode {
  const indicators = useHeaderTabIndicators([tTab]);
  return (
    <TabStripIndicatorScope indicators={indicators}>
      <TaskListChatIndicatorScope epicIds={[DISCOVERY_EPIC]} tabs={[tTab]}>
        <StripReads />
      </TaskListChatIndicatorScope>
    </TabStripIndicatorScope>
  );
}

const useStripShown = create<{ readonly shown: boolean }>(() => ({
  shown: true,
}));

function StripSlot(): ReactNode {
  const shown = useStripShown((state) => state.shown);
  return shown ? <Strip /> : null;
}

function mountApp(): void {
  render(
    <QueryClientProvider client={arranged.harness.queryClient}>
      <StripSlot />
      <TopLevelTabHost />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useStripShown.setState({ shown: true });
  stripOrderOverride = null;
  tTab = tabOn(HOST_A);
  window.localStorage.clear();
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  resetFakeDurableStreamTransports();
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  laneSessions.length = 0;
  installTestLaneEpicSessions(laneSessions);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setDesktopEpicOwnershipBridge(null);
  resetDiscoveryState(arranged);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSelectionAuthorityStore.getState().reset();
  __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
});

function arrange(rows: OwnedIndicatorRows): void {
  arrangeOn([HOST_A], rows);
}

function arrangeOn(
  hostIds: ReadonlyArray<string>,
  rows: OwnedIndicatorRows,
): void {
  arranged = arrangeDiscovery({
    coverage: "unarchived",
    chats: [],
    hostIds,
    rows,
  });
  // The controller builds the task's session; the arrangement's own is not it,
  // and neither is the tab the arrangement opened.
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.getState().closeTab(DISCOVERY_TAB_ID);
  installTestEpicSessionEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    resolveHostClient: () => arranged.lookup.transport.client,
    queryClient: arranged.harness.queryClient,
  });
}

function asks(): number {
  return taskIndicatorChatsHosts.requests.filter(
    (request) => request.hostId === HOST_A,
  ).length;
}

function surfaceOf(ref: TabRef): HTMLElement | null {
  return screen.queryByTestId(`top-level-surface-${ref.kind}-${ref.id}`);
}

/** The task's session, built by the controller for a surface of `tabs`; its list has not answered. */
async function openSession(
  tabs: ReadonlyArray<TabRef>,
  shown: ReadonlyArray<TabRef>,
): Promise<OpenEpicStoreHandle> {
  taskTabs = tabs;
  shownTabs = shown;
  openTabs();
  for (const ref of shown) {
    act(() => {
      focus(ref);
    });
  }
  mountApp();
  await waitFor(() => {
    expect(laneSessions).toHaveLength(1);
  });
  act(() => {
    serveTestLaneEpicTask(laneSessions[0]);
  });
  const controller = getEpicSessionController();
  const shownId = shown[0].id;
  await waitFor(() => {
    expect(controller.readTabSnapshot(DISCOVERY_EPIC, shownId).handle).not.toBe(
      null,
    );
  });
  const handle = controller.readTabSnapshot(DISCOVERY_EPIC, shownId).handle;
  if (handle === null) throw new Error("the task has no session");
  act(() => {
    handle.store.setState({
      chatListCoverage: "unarchived",
      snapshotLoaded: true,
    });
  });
  return handle;
}

/** The task's list answers holding `chats`; it may now be read by id. */
async function answerListWith(
  handle: OpenEpicStoreHandle,
  chats: ReadonlyArray<ChatProjection>,
): Promise<void> {
  act(() => {
    handle.store.getState().markChatRecordListAuthoritative();
    holdChats({ store: handle.store }, chats);
  });
  await waitFor(() => {
    expect(handle.store.getState().chatRecordListAuthoritative).toBe(true);
  });
}

/** The task's list answers: it holds the bot and one agent. */
function answerList(handle: OpenEpicStoreHandle): Promise<void> {
  return answerListWith(handle, listedChats("unarchived", HOST_A));
}

/** The task's list answers holding only its bot: no agent for the strip to list. */
function answerBotOnly(handle: OpenEpicStoreHandle): Promise<void> {
  return answerListWith(handle, [ownedChat(BOT, HOST_A, { chatKind: "bot" })]);
}

async function openTask(
  tabs: ReadonlyArray<TabRef>,
): Promise<OpenEpicStoreHandle> {
  const handle = await openSession(tabs, tabs);
  await answerList(handle);
  return handle;
}

/** Brings other tabs to the front until the retention pool unmounts the task's surfaces. */
async function evictSurfaces(handle: OpenEpicStoreHandle): Promise<void> {
  for (const ref of OTHERS) {
    act(() => {
      focus(ref);
    });
  }
  await vi.waitFor(() => {
    for (const ref of shownTabs) expect(surfaceOf(ref)).toBeNull();
  });
  const snapshot = getEpicSessionController().readTabSnapshot(
    DISCOVERY_EPIC,
    shownTabs[0].id,
  );
  expect(snapshot.handle).toBe(handle);
}

/** Shows the task's surfaces again. */
function showSurfaces(): void {
  for (const ref of shownTabs) {
    act(() => {
      focus(ref);
    });
  }
}

function invalidateDiscovery(): void {
  void arranged.harness.queryClient.invalidateQueries({
    queryKey: notificationsQueryKeys.taskIndicatorChatsScope(HOST_A),
  });
}

describe("the task's list reads while its surface is evicted", () => {
  it("reads an archived agent its host names as failed, and lists it as the task's only agent", async () => {
    arrange([[HOST_A, { [ARCHIVED]: lit({ unreadFailure: true }) }]]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    const handle = await openSession([T_REF], [T_REF]);
    await answerBotOnly(handle);
    await waitFor(() => {
      expect(asks()).toBe(1);
    });
    await evictSurfaces(handle);
    expect(stripAgents()).toEqual([]);
    expect(stripExpandable()).toBe(false);

    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([ARCHIVED]));
    invalidateNotificationIndicators(
      arranged.harness.queryClient,
      HOST_A,
      null,
    );

    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
    });
    await waitFor(() => {
      expect(stripAgents()).toEqual([[ARCHIVED, "failed"]]);
    });
    expect(stripExpandable()).toBe(true);
  });

  it("reads an archived agent the activity feed calls working, and lists it as the task's only agent", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    const handle = await openSession([T_REF], [T_REF]);
    await answerBotOnly(handle);
    await waitFor(() => {
      expect(asks()).toBe(1);
    });
    await evictSurfaces(handle);
    expect(stripAgents()).toEqual([]);
    expect(stripExpandable()).toBe(false);

    setWorking([ARCHIVED]);

    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
    });
    await waitFor(() => {
      expect(stripAgents()).toEqual([[ARCHIVED, "background"]]);
    });
    expect(stripExpandable()).toBe(true);
  });
});

type Known = Readonly<Record<string, Parameters<typeof lookupRow>[1]>>;

/** The chats the host answers a read by id with; any other id is answered absent. */
function serveChats(known: Known): void {
  arranged.lookup.answer = (ids) => ({
    kind: "rows",
    chats: ids.flatMap((id) =>
      Object.hasOwn(known, id) ? [lookupRow(id, known[id])] : [],
    ),
    absent: ids.filter((id) => !Object.hasOwn(known, id)),
    notChat: [],
  });
}

function promptFrom(chatId: string): void {
  const id = `approval-${chatId}`;
  const entry: HostNotificationFeedEntry = {
    id,
    updatedAt: 10,
    readAt: null,
    kind: "approval.requested",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: DISCOVERY_EPIC,
    chatId,
    payload: {
      kind: "approval",
      epicId: DISCOVERY_EPIC,
      chatId,
      chatTitle: chatId,
      taskTitle: "A task",
      approvalId: id,
    },
  };
  act(() => {
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [entry], nextCursor: null },
      recent: { entries: [entry], nextCursor: null },
      summary: { unreadCount: 1, attentionCount: 1 },
    });
  });
}

describe("the task's prompt and parent reads while its surface is evicted", () => {
  it("reads the archived agent between a held prompting chat and its bot", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    serveChats({
      middle: {
        chatKind: "agent",
        parentChatId: BOT,
        archived: true,
        archivedAt: 5,
      },
    });
    const handle = await openTask([T_REF]);
    // Held and explicitly an agent, so only the prompt's walk wants its parent.
    act(() => {
      handle.store.getState().applyChatRecords(
        [
          lookupRow("prompting", {
            chatKind: "agent",
            parentChatId: "middle",
          }),
        ],
        null,
      );
    });
    await evictSurfaces(handle);
    await fetchesSettled(arranged.harness.queryClient);
    expect(arranged.lookup.requests).toEqual([]);

    promptFrom("prompting");

    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([["middle"]]);
    });
  });

  it("reads the parent a held chat's role waits on", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    serveChats({
      "unheld-parent": {
        chatKind: "agent",
        parentChatId: BOT,
        archived: true,
        archivedAt: 5,
      },
    });
    const handle = await openTask([T_REF]);
    await evictSurfaces(handle);

    act(() => {
      handle.store
        .getState()
        .applyChatRecords(
          [lookupRow("child", { parentChatId: "unheld-parent" })],
          null,
        );
    });

    await waitFor(() => {
      expect(arranged.lookup.requests.flat()).toContain("unheld-parent");
    });
  });
});

describe("the task's coverage and session while its surface is evicted", () => {
  it("reads nothing while the task lists every chat, and starts once only unarchived chats are listed", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([ARCHIVED]));
    const handle = await openTask([T_REF]);
    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
    });
    await evictSurfaces(handle);
    arranged.lookup.requests.length = 0;
    const before = asks();
    act(() => {
      handle.store.setState({ chatListCoverage: "whole" });
    });
    act(() => {
      __setAgentActivityStateForTests(
        { [DISCOVERY_EPIC]: { working: ["fresh"], turn: [] } },
        "local",
        null,
      );
    });
    invalidateDiscovery();
    await fetchesSettled(arranged.harness.queryClient);

    expect(asks()).toBe(before);
    expect(arranged.lookup.requests).toEqual([]);

    act(() => {
      handle.store.setState({ chatListCoverage: "unarchived" });
    });

    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([["fresh"]]);
    });
  });

  it("reads nothing once the task's session has ended", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    const handle = await openTask([T_REF]);
    await waitFor(() => {
      expect(asks()).toBe(1);
    });
    await evictSurfaces(handle);

    act(() => {
      handle.store.setState({ writeSessionEnded: true });
    });
    act(() => {
      __setAgentActivityStateForTests(
        { [DISCOVERY_EPIC]: { working: ["fresh"], turn: [] } },
        "local",
        null,
      );
    });
    invalidateDiscovery();
    await fetchesSettled(arranged.harness.queryClient);

    expect(arranged.lookup.requests).toEqual([]);
    expect(asks()).toBe(1);
  });
});

function deferredAnswer() {
  let resolve: (rows: ReadonlyArray<string>) => void = () => undefined;
  const promise = new Promise<ReadonlyArray<string>>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Holds each by-id read until `release`, then answers each id with an archived chat. */
function holdReads() {
  const held = deferredAnswer();
  arranged.lookup.answer = async (ids) => {
    await held.promise;
    return {
      kind: "rows",
      chats: ids.map((id) => lookupRow(id, { archived: true, archivedAt: 5 })),
      absent: [],
      notChat: [],
    };
  };
  return { release: () => held.resolve([]) };
}

describe("the task's reads across the tabs that hold its session", () => {
  it("keeps a read out and the discovery watching when the chosen tab closes while another provides the same session, both surfaces evicted", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    const reads = holdReads();
    const handle = await openTask([T_REF, T2_REF]);
    await waitFor(() => {
      expect(asks()).toBe(1);
    });
    await evictSurfaces(handle);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([ARCHIVED]));
    invalidateDiscovery();
    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
    });
    const asked = asks();

    act(() => {
      useEpicCanvasStore.getState().closeTab(TAB_T);
    });
    expect(
      getEpicSessionController().readTabSnapshot(DISCOVERY_EPIC, TAB_T2).handle,
    ).toBe(handle);
    reads.release();

    await waitFor(() => {
      expect(handle.store.getState().chats.byId[ARCHIVED]).toBeDefined();
    });
    expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () =>
      reply([ARCHIVED, "second"]),
    );
    invalidateDiscovery();

    await waitFor(() => {
      expect(asks()).toBe(asked + 1);
    });
    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([[ARCHIVED], ["second"]]);
    });
  });
});

describe("the reads a task sends when its surface comes and goes", () => {
  it("sends a tile's read in flight once when its surface unmounts and mounts again", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    const reads = holdReads();
    const handle = await openTask([T_REF]);
    act(() => {
      useEpicCanvasStore.getState().openTileInTab(
        TAB_T,
        makeOpenableNodeRef({
          id: "tile-chat",
          instanceId: "inst-tile-chat",
          type: "chat",
          name: "A tile",
          hostId: HOST_A,
        }),
      );
    });
    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([["tile-chat"]]);
    });

    await evictSurfaces(handle);
    showSurfaces();
    await waitFor(() => {
      expect(surfaceOf(T_REF)).not.toBeNull();
    });
    reads.release();

    await waitFor(() => {
      expect(handle.store.getState().chats.byId["tile-chat"]).toBeDefined();
    });
    expect(arranged.lookup.requests).toEqual([["tile-chat"]]);
  });

  it("sends one discovery request and one read for two tabs of the task, and none more when its surfaces return", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([ARCHIVED]));
    const handle = await openTask([T_REF, T2_REF]);
    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
    });
    await fetchesSettled(arranged.harness.queryClient);
    expect(asks()).toBe(1);

    await evictSurfaces(handle);
    showSurfaces();
    await waitFor(() => {
      expect(surfaceOf(T_REF)).not.toBeNull();
    });
    await fetchesSettled(arranged.harness.queryClient);

    expect(asks()).toBe(1);
    expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
  });

  it("asks nothing for a new fact once no strip lists the task's live agents and no surface is mounted", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    const handle = await openTask([T_REF]);
    await waitFor(() => {
      expect(asks()).toBe(1);
    });
    await evictSurfaces(handle);

    act(() => {
      useStripShown.setState({ shown: false });
    });
    act(() => {
      __setAgentActivityStateForTests(
        { [DISCOVERY_EPIC]: { working: ["fresh"], turn: [] } },
        "local",
        null,
      );
    });
    invalidateDiscovery();
    await fetchesSettled(arranged.harness.queryClient);

    expect(arranged.lookup.requests).toEqual([]);
    expect(asks()).toBe(1);
  });

  it("drops a read in flight when the task's last tab closes, and asks nothing more", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([ARCHIVED]));
    const reads = holdReads();
    const handle = await openTask([T_REF]);
    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
    });
    await evictSurfaces(handle);
    const read = heldLookupRead();

    act(() => {
      useEpicCanvasStore.getState().closeTab(TAB_T);
    });
    await waitFor(() => {
      expect(
        getEpicSessionController().readEntryStatusForTests(DISCOVERY_EPIC),
      ).toBeNull();
    });
    // The read is cancelled while the host's reply is still held.
    await waitFor(() => {
      expect(read.state.fetchStatus).toBe("idle");
    });
    reads.release();
    await fetchesSettled(arranged.harness.queryClient);

    expect(handle.store.getState().chats.byId[ARCHIVED]).toBeUndefined();
    setWorking(["fresh"]);
    invalidateDiscovery();
    await fetchesSettled(arranged.harness.queryClient);
    expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
    expect(asks()).toBe(1);
  });
});

describe("the parent reads before the task's list has answered", () => {
  it("reads no parent a delta brought in until the list has answered", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    serveChats({
      "unheld-parent": {
        chatKind: "agent",
        parentChatId: BOT,
        archived: true,
        archivedAt: 5,
      },
    });
    const handle = await openSession([T_REF], [T_REF]);
    await evictSurfaces(handle);

    act(() => {
      handle.store
        .getState()
        .applyChatRecords(
          [lookupRow("child", { parentChatId: "unheld-parent" })],
          null,
        );
    });
    await fetchesSettled(arranged.harness.queryClient);

    expect(arranged.lookup.requests).toEqual([]);

    showSurfaces();
    await answerList(handle);

    await waitFor(() => {
      expect(arranged.lookup.requests.flat()).toContain("unheld-parent");
    });
  });
});

/** An agent turn runs in the task, which keeps the registry from evicting its session. */
function setBusyWith(chatIds: readonly string[]): void {
  act(() => {
    __setAgentActivityStateForTests(
      { [DISCOVERY_EPIC]: { working: [...chatIds], turn: [VISIBLE] } },
      "local",
      null,
    );
  });
}

function setWorking(chatIds: readonly string[]): void {
  act(() => {
    __setAgentActivityStateForTests(
      { [DISCOVERY_EPIC]: { working: [...chatIds], turn: [] } },
      "local",
      null,
    );
  });
}

describe("the task's reads while the task is parked", () => {
  it("reads nothing for a parked task, and reads again once it is unparked", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    const handle = await openTask([T_REF]);
    await waitFor(() => {
      expect(asks()).toBe(1);
    });
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
    });
    await evictSurfaces(handle);
    await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS + 1);
    expect(isEpicParked(DISCOVERY_EPIC)).toBe(true);
    vi.useRealTimers();

    setWorking(["fresh"]);
    invalidateDiscovery();
    await fetchesSettled(arranged.harness.queryClient);

    expect(arranged.lookup.requests).toEqual([]);
    expect(asks()).toBe(1);

    const built = laneSessions.length;
    showSurfaces();
    await waitFor(() => {
      expect(laneSessions).toHaveLength(built + 1);
    });
    act(() => {
      serveTestLaneEpicTask(laneSessions[built]);
    });
    const resumed = await resumedHandle();
    await answerList(resumed);

    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([["fresh"]]);
    });
  });
});

/** The session the controller builds once a parked task is shown again. */
async function resumedHandle(): Promise<OpenEpicStoreHandle> {
  const controller = getEpicSessionController();
  await waitFor(() => {
    expect(
      controller.readTabSnapshot(DISCOVERY_EPIC, shownTabs[0].id).handle,
    ).not.toBeNull();
  });
  const handle = controller.readTabSnapshot(
    DISCOVERY_EPIC,
    shownTabs[0].id,
  ).handle;
  if (handle === null) throw new Error("the task has no session");
  act(() => {
    handle.store.setState({
      chatListCoverage: "unarchived",
      snapshotLoaded: true,
    });
  });
  return handle;
}

function rowsTitled(title: string, ids: readonly string[], owner: string) {
  return {
    kind: "rows" as const,
    chats: ids.map((id) =>
      lookupRow(id, {
        title,
        ownerUserId: owner,
        archived: true,
        archivedAt: 5,
      }),
    ),
    absent: [],
    notChat: [],
  };
}

/** The by-id read the reader has out: the one lookup query on its way. */
function heldLookupRead() {
  const reads = arranged.harness.queryClient
    .getQueryCache()
    .findAll({ fetchStatus: "fetching" })
    .filter((query) => query.queryKey[2] === "epic.listChatRecords");
  const read = reads.at(0);
  if (reads.length !== 1 || read === undefined) {
    throw new Error(
      `expected one by-id read on its way, found ${reads.length}`,
    );
  }
  return read;
}

/** The titles the store's row of `chatId` takes from now on. */
function watchTitles(
  handle: OpenEpicStoreHandle,
  chatId: string,
): { readonly titles: Array<string | undefined>; readonly stop: () => void } {
  const titles: Array<string | undefined> = [];
  const stop = handle.store.subscribe((state) => {
    titles.push(state.chats.byId[chatId]?.title);
  });
  return { titles, stop };
}

describe("a replaced session while a read of it is on its way", () => {
  it("sends the successor's read through the successor's host, and the replaced session's late reply reaches neither", async () => {
    arrangeOn([HOST_A, HOST_B], []);
    // The task is served by one computer; its tab, and so the strip's ask, is on the other.
    const serving = arranged.leases.snapshot().servingPeer;
    if (serving?.kind !== "computer") throw new Error("no computer serves");
    const askedHost = serving.hostId === HOST_A ? HOST_B : HOST_A;
    tTab = tabOn(askedHost);
    taskIndicatorChatsHosts.answers.set(askedHost, () => reply([ARCHIVED]));
    // The successor's computer has a requester of its own.
    const successorHost = createLookupHost(17, LOOKUP_VIEWER);
    successorHost.answer = (ids) => rowsTitled("fresh-new", ids, LOOKUP_VIEWER);
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      resolveHostClient: (hostId) =>
        hostId === serving.hostId
          ? arranged.lookup.transport.client
          : successorHost.transport.client,
      queryClient: arranged.harness.queryClient,
    });
    const late = deferredAnswer();
    arranged.lookup.answer = async (ids) => {
      await late.promise;
      return rowsTitled("late-old", ids, LOOKUP_VIEWER);
    };
    const outgoing = await openTask([T_REF]);
    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
    });
    const watchedOutgoing = watchTitles(outgoing, ARCHIVED);
    const outgoingRead = heldLookupRead();
    const built = laneSessions.length;

    act(() => {
      arranged.leases.goCold(serving.hostId);
    });
    await waitFor(() => {
      expect(laneSessions).toHaveLength(built + 1);
    });
    act(() => {
      serveTestLaneEpicTask(laneSessions[built]);
    });
    const successor = await resumedHandle();
    expect(successor).not.toBe(outgoing);
    // The replaced session's read is cancelled while its reply is still held.
    await waitFor(() => {
      expect(outgoingRead.state.fetchStatus).toBe("idle");
    });
    const watched = watchTitles(successor, ARCHIVED);
    await answerList(successor);
    late.resolve([]);
    await waitFor(() => {
      expect(successor.store.getState().chats.byId[ARCHIVED]?.title).toBe(
        "fresh-new",
      );
    });
    await fetchesSettled(arranged.harness.queryClient);
    watched.stop();
    watchedOutgoing.stop();

    expect(watched.titles).not.toContain("late-old");
    expect(watchedOutgoing.titles).not.toContain("late-old");
    expect(outgoing.store.getState().chats.byId[ARCHIVED]?.title).not.toBe(
      "late-old",
    );
    expect(successorHost.requests).toEqual([[ARCHIVED]]);
    expect(arranged.lookup.requests).toEqual([[ARCHIVED]]);
  });

  it("discards the late reply of a read sent before the absent ids were forgotten, and asks again", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    const late = deferredAnswer();
    let calls = 0;
    arranged.lookup.answer = async (ids) => {
      calls += 1;
      if (calls === 1) {
        await late.promise;
        return rowsTitled("late-old", ids, LOOKUP_VIEWER);
      }
      return rowsTitled("fresh-new", ids, LOOKUP_VIEWER);
    };
    const handle = await openTask([T_REF]);
    await evictSurfaces(handle);
    setWorking(["ghost"]);
    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([["ghost"]]);
    });

    act(() => {
      handle.store.getState().forgetAbsentChatIds();
    });
    const watched = watchTitles(handle, "ghost");
    late.resolve([]);

    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([["ghost"], ["ghost"]]);
    });
    await waitFor(() => {
      const { byId } = handle.store.getState().chats;
      expect(Object.hasOwn(byId, "ghost") ? byId.ghost.title : null).toBe(
        "fresh-new",
      );
    });
    watched.stop();
    expect(watched.titles).not.toContain("late-old");
  });
});

describe("the task's list authority while its surface is evicted", () => {
  it("reads nothing for a fact when the surface is evicted before the list has first answered", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([ARCHIVED]));
    const handle = await openSession([T_REF], [T_REF]);
    await evictSurfaces(handle);

    setWorking(["fresh"]);
    invalidateDiscovery();
    await fetchesSettled(arranged.harness.queryClient);

    expect(arranged.lookup.requests).toEqual([]);
    expect(asks()).toBe(0);
  });

  it("writes an old viewer's late reply nowhere, and reads nothing until the list answers for the new viewer", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    const late = deferredAnswer();
    arranged.lookup.answer = async (ids) => {
      await late.promise;
      return rowsTitled("late-old", ids, LOOKUP_VIEWER);
    };
    const handle = await openTask([T_REF]);
    await evictSurfaces(handle);
    setWorking(["fresh"]);
    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([["fresh"]]);
    });

    act(() => {
      signInLookupViewer("user-b");
    });
    await waitFor(() => {
      expect(handle.store.getState().chatRecordListAuthoritative).toBe(false);
    });
    // The requester is the new viewer's from here on.
    const viewerB = createLookupHost(17, "user-b");
    viewerB.answer = (ids) => rowsTitled("viewer-b", ids, "user-b");
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      resolveHostClient: () => viewerB.transport.client,
      queryClient: arranged.harness.queryClient,
    });
    const watched = watchTitles(handle, "fresh");
    late.resolve([]);
    await fetchesSettled(arranged.harness.queryClient);

    expect(handle.store.getState().chats.byId.fresh).toBeUndefined();
    expect(viewerB.requests).toEqual([]);

    await answerList(handle);

    await waitFor(() => {
      expect(viewerB.requests).toEqual([["fresh"]]);
    });
    await waitFor(() => {
      const { byId } = handle.store.getState().chats;
      expect(Object.hasOwn(byId, "fresh") ? byId.fresh.title : null).toBe(
        "viewer-b",
      );
    });
    watched.stop();
    expect(watched.titles).not.toContain("late-old");
  });

  it("does not poll a read that failed while evicted", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    const handle = await openTask([T_REF]);
    await waitFor(() => {
      expect(asks()).toBe(1);
    });
    let attempts = 0;
    arranged.lookup.answer = () => {
      attempts += 1;
      throw lookupFailure("RPC_ERROR");
    };
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
    });
    await evictSurfaces(handle);

    // A running turn keeps the evicted task busy, so the live-epic cap leaves
    // its session while the window runs.
    setBusyWith(["fresh"]);
    await vi.advanceTimersByTimeAsync(31_000);
    const settled = attempts;
    expect(settled).toBe(3);
    // Within the live-epic cap's grace for a task it cannot see idle.
    await vi.advanceTimersByTimeAsync(25_000);

    expect(attempts).toBe(settled);
    expect(
      getEpicSessionController().readTabSnapshot(DISCOVERY_EPIC, TAB_T).handle,
    ).toBe(handle);
  });

  it("asks a read that failed while evicted again once the task's list answers", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    const handle = await openTask([T_REF]);
    await waitFor(() => {
      expect(asks()).toBe(1);
    });
    let attempts = 0;
    arranged.lookup.answer = () => {
      attempts += 1;
      throw lookupFailure("RPC_ERROR");
    };
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
    });
    await evictSurfaces(handle);

    setBusyWith(["fresh"]);
    await vi.advanceTimersByTimeAsync(31_000);
    // The first batch is spent: every attempt made, nothing out.
    expect(attempts).toBe(3);
    expect(arranged.harness.queryClient.isFetching()).toBe(0);
    act(() => {
      handle.store
        .getState()
        .recordChatPublicationRedirectRevision(null, false, 7, null);
    });
    await vi.advanceTimersByTimeAsync(31_000);

    expect(attempts).toBe(6);
    expect(
      getEpicSessionController().readTabSnapshot(DISCOVERY_EPIC, TAB_T).handle,
    ).toBe(handle);
  });
});

describe("the parent reads of a mounted surface before its list has answered", () => {
  it("reads the parent of a held chat whose role waits on it while the list is pending", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    serveChats({
      "unheld-parent": {
        chatKind: "agent",
        parentChatId: BOT,
        archived: true,
        archivedAt: 5,
      },
    });
    const handle = await openSession([T_REF], [T_REF]);

    act(() => {
      handle.store
        .getState()
        .applyChatRecords(
          [lookupRow("child", { parentChatId: "unheld-parent" })],
          null,
        );
    });

    await waitFor(() => {
      expect(arranged.lookup.requests.flat()).toContain("unheld-parent");
    });
  });
});

describe("a read the surface left on its way when it was evicted before the list answered", () => {
  it("sends no read for the ancestor a late reply names while evicted and unanswered, and sends it once the surface returns", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    const held = deferredAnswer();
    let calls = 0;
    const known: Known = {
      "unheld-parent": {
        chatKind: "agent",
        parentChatId: "grandparent",
        archived: true,
        archivedAt: 5,
      },
      grandparent: {
        chatKind: "agent",
        parentChatId: BOT,
        archived: true,
        archivedAt: 5,
      },
      "queued-parent": {
        chatKind: "agent",
        parentChatId: BOT,
        archived: true,
        archivedAt: 5,
      },
    };
    const firstDone = deferredAnswer();
    arranged.lookup.answer = async (ids) => {
      calls += 1;
      if (calls === 1) {
        await held.promise;
        firstDone.resolve([]);
      }
      return {
        kind: "rows",
        chats: ids.flatMap((id) =>
          Object.hasOwn(known, id) ? [lookupRow(id, known[id])] : [],
        ),
        absent: ids.filter((id) => !Object.hasOwn(known, id)),
        notChat: [],
      };
    };
    const handle = await openSession([T_REF], [T_REF]);
    act(() => {
      handle.store
        .getState()
        .applyChatRecords(
          [lookupRow("child", { parentChatId: "unheld-parent" })],
          null,
        );
    });
    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([["unheld-parent"]]);
    });
    // Asked while the first read is out, so it waits behind it.
    act(() => {
      handle.store
        .getState()
        .applyChatRecords(
          [lookupRow("child-two", { parentChatId: "queued-parent" })],
          null,
        );
    });
    const read = heldLookupRead();
    await evictSurfaces(handle);
    // Evicting the only surface leaves nothing to send through, so the read
    // is cancelled while the host's reply is still held.
    await waitFor(() => {
      expect(read.state.fetchStatus).toBe("idle");
    });

    held.resolve([]);
    await firstDone.promise;
    await fetchesSettled(arranged.harness.queryClient);
    expect(handle.store.getState().chats.byId["unheld-parent"]).toBeUndefined();

    expect(arranged.lookup.requests).toEqual([["unheld-parent"]]);

    showSurfaces();

    // The cancelled read's parent is asked again, and its ancestor after it.
    await waitFor(() => {
      expect(
        arranged.lookup.requests.flat().filter((id) => id === "unheld-parent"),
      ).toHaveLength(2);
    });
    await waitFor(() => {
      expect(arranged.lookup.requests.flat()).toContain("grandparent");
    });
    await waitFor(() => {
      expect(arranged.lookup.requests.flat()).toContain("queued-parent");
    });
  });
});

describe("a restored tab whose id holds a control character", () => {
  it("gives a mounted task its owner when no strip lists its agents", async () => {
    const separated: TabRef = { kind: "epic", id: "tab-a\u001fb" };
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    useStripShown.setState({ shown: false });
    await openTask([separated]);

    setWorking(["fresh"]);

    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([["fresh"]]);
    });
  });
});

describe("the task's reads for a mounted surface when no strip lists its agents", () => {
  it("reads a fact the activity feed names while the task's surface is mounted", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    await openTask([T_REF]);
    act(() => {
      useStripShown.setState({ shown: false });
    });

    setWorking(["fresh"]);

    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([["fresh"]]);
    });
  });
});

describe("the tab an owner reads through", () => {
  it("skips a first tab that publishes no session and reads through the next, evicted", async () => {
    arrange([]);
    taskIndicatorChatsHosts.answers.set(HOST_A, () => reply([]));
    setDesktopEpicOwnershipBridge(
      createDesktopWindowsBridgeForTests(
        { claims: [], releases: [], focusRequests: [], perWindowUpdates: [] },
        { ok: true },
      ),
    );
    const handle = await openSession([T_REF, T2_REF], [T2_REF]);
    await answerList(handle);
    // The unshown tab leads the strip, and the retention pool holds five
    // other surfaces, so it is never shown and never claims.
    for (const ref of OTHERS.slice(0, 4)) {
      act(() => {
        focus(ref);
      });
    }
    stripOrderOverride = [T_REF, T2_REF, ...OTHERS];
    act(() => {
      focus(T2_REF);
    });
    expect(
      getEpicSessionController().readTabSnapshot(DISCOVERY_EPIC, TAB_T).handle,
    ).toBeNull();
    await evictSurfaces(handle);

    setWorking(["fresh"]);

    await waitFor(() => {
      expect(arranged.lookup.requests).toEqual([["fresh"]]);
    });
  });
});

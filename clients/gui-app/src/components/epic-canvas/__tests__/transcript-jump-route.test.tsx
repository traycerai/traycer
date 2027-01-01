import type { SettlingRouter } from "@/lib/router-settled";
import {
  HOST_ID,
  record,
  recordsStore,
  snapshotLoadedState,
} from "./route-focus-record-fixture";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { useEpicRouteSynchronization } from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import { HistoryMessageHits } from "@/components/epics/history-message-hits";
import {
  messageHit,
  messageMatch,
  readyStatus,
} from "@/components/epics/__tests__/history-message-hits-fixture";
import { useCommGraphJump } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";
import { numberedMessage } from "@/lib/comm-graph/__tests__/numbered-message-fixture";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { openChatSearchResult } from "@/lib/chat-search/open-chat-search-result";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { routeNotificationForHost } from "@/lib/notifications/payload";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { createAppQueryClient } from "@/lib/query-client";
import {
  __resetTabNavigationControllerForTesting,
  getTabNavigationDiagnostics,
  reportRecordPlacement,
  activateTabIntent,
  existingEpicTabIntent,
} from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { normalizeEpicFocusSearch } from "@/routes/epic-route-search";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { TILE_NOT_PLACED } from "@/stores/epics/canvas/actions";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { epicPathname } from "@/lib/routes";

const EPIC_ID = "jump-task";
const CHAT_ID = "jump-chat";
const MESSAGE_ID = "jump-message";

const AGENTS: ReadonlyArray<CommGraphAgentNode> = [
  {
    id: CHAT_ID,
    kind: "chat",
    name: "Receiver",
    hostId: HOST_ID,
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 0,
  },
];
const GRAPH_EVENT = {
  ...numberedMessage(1),
  hostId: HOST_ID,
  originKind: "gui_message",
  originChatId: CHAT_ID,
  originRefId: MESSAGE_ID,
} as const;
const HISTORY_HIT = messageHit(MESSAGE_ID);

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useOptionalHostClient: () => ({ getActiveHostId: () => HOST_ID }),
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => HOST_ID,
  useDerivedEffectiveHostId: () => HOST_ID,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => HOST_ID,
}));
vi.mock("@/hooks/chats/use-chat-search-message-hits", () => ({
  useChatSearchMessageHits: () =>
    readyStatus([
      { ...messageMatch(CHAT_ID, 1), epicId: EPIC_ID, best: HISTORY_HIT },
    ]),
}));
vi.mock("@/hooks/chats/use-chat-search-tasks", () => ({
  useChatSearchTasks: () => new Map(),
}));

function HistoryRoute() {
  return (
    <HistoryMessageHits
      query="browser"
      filtersActive={false}
      taskListSettled
      onRowKeyDown={() => {}}
    />
  );
}

function Shell() {
  return (
    <>
      <TabNavigationRouteBridge />
      <Outlet />
    </>
  );
}

function TaskRoute() {
  const params = epicRoute.useParams();
  useEpicRouteSynchronization({
    ...params,
    ...normalizeEpicFocusSearch(epicRoute.useSearch()),
  });
  const graph = useCommGraphJump(params.epicId, AGENTS);
  return (
    <button type="button" onClick={() => graph.jump(GRAPH_EVENT)}>
      Graph message
    </button>
  );
}

const root = createRootRoute({ component: Shell });
const home = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: () => null,
});
const epicRoute = createRoute({
  getParentRoute: () => root,
  path: "/task/$epicId/$tabId",
  component: TaskRoute,
});
const historyRoute = createRoute({
  getParentRoute: () => root,
  path: "/epics",
  component: HistoryRoute,
});
const routeTree = root.addChildren([home, epicRoute, historyRoute]);

async function mountRouter(initialRoute: string) {
  const router = createRouter({
    routeTree,
    history: createPersistentMemoryHistory(
      initialRoute,
      "transcript-jump-route",
    ),
  });
  await router.load();
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const published: string[] = [];
  onTestFinished(
    useChatTranscriptJumpStore.subscribe((state, previous) => {
      if (state.requestsByTileId === previous.requestsByTileId) return;
      for (const [instanceId, request] of Object.entries(
        state.requestsByTileId,
      )) {
        if (request !== previous.requestsByTileId[instanceId])
          published.push(instanceId);
      }
    }),
  );
  return { router, published };
}

async function commitRoute(router: SettlingRouter, send: () => void) {
  const committed = Promise.withResolvers<void>();
  const unsubscribe = router.subscribe("onResolved", committed.resolve);
  try {
    await act(() => {
      send();
      return committed.promise;
    });
  } finally {
    unsubscribe();
  }
}

beforeEach(() => {
  localStorage.clear();
  __resetTabNavigationControllerForTesting();
  __resetTabSyncCoordinatorForTesting();
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  recordsStore.set([]);
  snapshotLoadedState.loaded = false;
});

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
  __resetTabNavigationControllerForTesting();
  __resetTabSyncCoordinatorForTesting();
});

const NOTIFICATION_TARGET = { chatId: CHAT_ID, messageId: MESSAGE_ID };
const NOTIFIED_AT = 1_000;

function notify(
  navigate: Parameters<typeof routeNotificationForHost>[0],
  target: { readonly chatId: string; readonly messageId: string },
) {
  routeNotificationForHost(
    navigate,
    { kind: "chat", epicId: EPIC_ID, ...target, told: {} },
    NOTIFIED_AT,
    { originHostId: HOST_ID, effectiveHostId: HOST_ID },
  );
}

function seedChat(hostId: string, instanceId: string) {
  const canvas = useEpicCanvasStore.getState();
  const tabId =
    canvas.resolveTabIdForEpic(EPIC_ID) ?? canvas.openEpicTab(EPIC_ID, "Task");
  canvas.openTileInTab(tabId, {
    type: "chat",
    id: CHAT_ID,
    instanceId,
    hostId,
    name: "Chat",
  });
  return tabId;
}

function taskTabId() {
  const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(EPIC_ID);
  if (tabId === null) throw new Error("expected a committed task tab");
  return tabId;
}

function chatInstance(tabId: string, chatId: string) {
  const tile = Object.values(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
  ).find((node) => node?.id === chatId && node.hostId === HOST_ID);
  if (tile === undefined)
    throw new Error("expected a chat on the serving computer");
  return tile.instanceId;
}

function expectJump(instanceId: string, published: readonly string[]) {
  expect(published).toEqual([instanceId]);
  const jumps = useChatTranscriptJumpStore.getState().requestsByTileId;
  expect(Object.keys(jumps)).toEqual([instanceId]);
  expect(jumps[instanceId]).toMatchObject({
    chatId: CHAT_ID,
    target: { kind: "message", messageId: MESSAGE_ID },
  });
}

it.each(["plain", "repaired"] as const)(
  "handles a cold notification whose record arrives after the route commits (%s)",
  async (mode) => {
    const { router, published } = await mountRouter("/");
    const late = Promise.withResolvers<boolean>();
    const repairCount = getTabNavigationDiagnostics().repairCount;
    let stopBlocking: (() => void) | undefined;
    if (mode === "repaired") {
      const otherTab = useEpicCanvasStore
        .getState()
        .openEpicTab("other-task", "Other");
      const entered = Promise.withResolvers<void>();
      stopBlocking = router.history.block({
        blockerFn: ({ nextLocation }) => {
          if (
            nextLocation.pathname !==
            epicPathname({ epicId: "other-task", tabId: otherTab })
          )
            return false;
          entered.resolve();
          return late.promise;
        },
      });
      onTestFinished(stopBlocking);
      await act(async () => {
        activateTabIntent(
          router.navigate,
          existingEpicTabIntent({
            epicId: "other-task",
            tabId: otherTab,
            focus: undefined,
          }),
          undefined,
        );
        await entered.promise;
      });
    }

    await commitRoute(router, () =>
      notify(router.navigate, NOTIFICATION_TARGET),
    );
    const tabId = taskTabId();
    const taskPath = epicPathname({ epicId: EPIC_ID, tabId });
    expect(router.history.location.pathname).toBe(taskPath);
    expect(getTabNavigationDiagnostics().pendingTokenCount).toBe(0);
    if (mode === "repaired") {
      await act(async () => {
        late.resolve(false);
        await late.promise;
      });
      expect(router.history.location.pathname).toBe(taskPath);
      expect(getTabNavigationDiagnostics().repairCount).toBe(repairCount + 1);
      stopBlocking?.();
    }

    expect(published).toEqual([]);
    act(() => {
      snapshotLoadedState.loaded = true;
      recordsStore.set([record({ id: CHAT_ID, type: "chat" })]);
    });

    const instanceId = chatInstance(tabId, CHAT_ID);
    expect(router.history.location.search).toContain(
      `focusTileInstanceId=${instanceId}`,
    );
    expectJump(instanceId, published);
  },
);

it("ignores a late refusal from a different notification with the same timestamp", async () => {
  const { router, published } = await mountRouter("/");
  const firstChat = "refused-chat";
  await commitRoute(router, () =>
    notify(router.navigate, {
      chatId: firstChat,
      messageId: "refused-message",
    }),
  );
  const tabId = taskTabId();
  expect(router.state.location.search).toMatchObject({
    focusedAt: NOTIFIED_AT,
    focusArtifactId: firstChat,
  });
  await commitRoute(router, () => notify(router.navigate, NOTIFICATION_TARGET));
  expect(taskTabId()).toBe(tabId);
  expect(router.state.location.search).toMatchObject({
    focusedAt: NOTIFIED_AT,
    focusArtifactId: CHAT_ID,
  });
  expect(published).toEqual([]);

  reportRecordPlacement(tabId, NOTIFIED_AT, firstChat, TILE_NOT_PLACED);
  act(() => {
    snapshotLoadedState.loaded = true;
    recordsStore.set([record({ id: CHAT_ID, type: "chat" })]);
  });

  const instanceId = chatInstance(tabId, CHAT_ID);
  expectJump(instanceId, published);
});

it.each([
  { sender: "notification", existing: true },
  { sender: "search", existing: false },
  { sender: "search", existing: true },
] as const)(
  "files the $sender jump on the selected chat (existing: $existing)",
  async ({ sender, existing }) => {
    seedChat("sibling-computer", "namesake");
    if (existing) seedChat(HOST_ID, "existing-chat");
    const { router, published } = await mountRouter("/");
    await commitRoute(router, () => {
      if (sender === "notification")
        notify(router.navigate, NOTIFICATION_TARGET);
      else
        openChatSearchResult(
          router.navigate,
          {
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            messageId: MESSAGE_ID,
            hostId: HOST_ID,
          },
          { effectiveHostId: HOST_ID, now: 1_000 },
        );
    });
    const tabId = taskTabId();
    expect(router.history.location.pathname).toBe(
      epicPathname({ epicId: EPIC_ID, tabId }),
    );
    expectJump(
      existing ? "existing-chat" : chatInstance(tabId, CHAT_ID),
      published,
    );
  },
);

it("files the jump from a History hit", async () => {
  seedChat("sibling-computer", "namesake");
  const { router, published } = await mountRouter("/epics");
  await commitRoute(router, () => {
    fireEvent.click(screen.getByText(HISTORY_HIT.snippet.text));
  });
  expectJump(chatInstance(taskTabId(), CHAT_ID), published);
});

it("files the jump from a Graph link", async () => {
  const tabId = seedChat("sibling-computer", "namesake");
  const { router, published } = await mountRouter("/");
  await commitRoute(router, () =>
    activateTabIntent(
      router.navigate,
      existingEpicTabIntent({
        epicId: EPIC_ID,
        tabId,
        focus: undefined,
      }),
      undefined,
    ),
  );
  await commitRoute(router, () => {
    fireEvent.click(screen.getByRole("button", { name: "Graph message" }));
  });
  const instanceId = chatInstance(tabId, CHAT_ID);
  expect(router.history.location.search).toContain(
    `focusTileInstanceId=${instanceId}`,
  );
  expectJump(instanceId, published);
});

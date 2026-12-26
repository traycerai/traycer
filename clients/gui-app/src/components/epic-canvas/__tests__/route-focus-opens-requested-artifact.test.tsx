import { useSyncExternalStore, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createAppQueryClient } from "@/lib/query-client";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  createMemoryHistory,
  type RouterHistory,
  type UseNavigateResult,
} from "@tanstack/react-router";
import {
  type EpicRouteFocusIntent,
  useEpicRouteSynchronization,
} from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import {
  makeSelectActiveEpicArtifactId,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { EpicNodeKind } from "@/lib/artifacts/node-display";
import {
  navigateNestedFocus,
  type NestedFocusNavigationRouter,
  type PrepareNestedFocusTarget,
} from "@/lib/epic-nested-focus-navigation";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { observeNestedFocusTraversals } from "@/lib/nested-focus-history-traversal";
import { resetNestedFocusNavigationIntentsForTests } from "@/lib/nested-focus-navigation-intent";
import type { PersistentHistoryController } from "@/lib/persistent-history";
import {
  setEpicSurfaceVisibility,
  surfaceHostOpenedTab,
} from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { TILE_KIND_BROWSER_SESSION } from "@/stores/epics/canvas/tile-kinds";
import { useCloseCanvasTileWithNestedFocus } from "@/components/epic-canvas/renderers/use-close-canvas-tile-with-nested-focus";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileReportingPlacement,
} from "@/lib/canvas/tile-open/open-tile";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import type { ChatPlacementAuthority } from "@/lib/chats/chat-placement-authority";
import {
  type NotificationPayload,
  routeNotificationForHost,
} from "@/lib/notifications/payload";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import {
  markOptionalFocusRequest,
  readOptionalFocusRequest,
} from "@/lib/optional-focus-requests";
import { useTabsStore } from "@/stores/tabs/store";
import {
  emptyTabStripLayout,
  flattenLayoutRefs,
  tabItemId,
} from "@/stores/tabs/layout";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { dismissPip, getPipSnapshot } from "@/lib/browser-view/pip/pip-store";
import { setMobileApp } from "@/lib/mobile-app";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { unsentDraft } from "@/stores/comments/__tests__/anchored-draft-fixtures";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { tileModalView } from "@/stores/epics/canvas/tile-modal";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";

/**
 * The real-store suite for opening a requested artifact from the route.
 * `use-epic-route-synchronization.test.tsx` mocks BOTH
 * `@/lib/epic-auto-open` and `@/lib/canvas/tile-open/open-tile`; those two
 * seams are the mechanism of the open, so this file keeps them REAL and drives the REAL canvas store
 * instead, asserting on the destination tab's actual tile/active-artifact
 * state rather than on a captured navigation intent.
 */

interface TestRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  /** The real record field's type, so an unopenable kind fails to compile. */
  readonly type: EpicNodeKind;
  readonly hostId: string;
}

const HOST_ID = "host-1";
const EPIC_ID = "route-focus-epic";
const TAB_ID = "route-focus-tab";

// `useEpicArtifactRecords` (`@/lib/epic-selectors`) is a controllable
// external store so a case can mount with NO records and push one in later,
// under `act`, and have the hook re-render on it - the same pattern
// `epic-tab-route-recency-wait.test.tsx` uses for its home reading.
const recordsStore = vi.hoisted(() => {
  let records: ReadonlyArray<TestRecord> = [];
  const listeners = new Set<() => void>();
  return {
    get: () => records,
    set(next: ReadonlyArray<TestRecord>): void {
      records = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

const openEpicHandleState = vi.hoisted(() => ({
  setLastFocusedArtifactId: vi.fn(),
  setLastFocusedThreadId: vi.fn(),
  chats: { byId: {}, allIds: [] },
  chatRecordRefs: { byKey: {} },
  chatMigration: {
    generation: null,
    seq: null,
    result: null,
    lastFinished: null,
  },
  artifacts: { byId: {}, allIds: [] },
  deletedArtifacts: { byId: {}, allIds: [] },
}));

// A case that needs the task's real records (who its bot is) hands the hook
// the session registered for it in place of the stand-in above.
const sessionOverride = vi.hoisted(() => ({
  handle: null as OpenEpicStoreHandle | null,
}));

// Controllable so the supersession cases can cover both nested-history
// modes: `null` is OFF (the default), a truthy stand-in is ON. The controller's own shape is never read by this
// mock's callers - only nullness matters to `nestedFocusEnabled`.
const persistentHistoryState = vi.hoisted(() => ({
  controller: null as PersistentHistoryController | null,
}));

// Controllable so a case can start cold (no snapshot yet) and flip loaded
// mid-test, matching `useEpicArtifactRecords`'s own controllable-store
// pattern above.
const snapshotLoadedState = vi.hoisted(() => ({ loaded: true }));

// Whether the epic's chat record list has answered; a case starts it unanswered
// and answers it together with the record it pushes.
const chatListState = vi.hoisted(() => ({ authoritative: true }));

/**
 * The part of a navigate call this suite reads: the search REDUCER the route
 * writes its focus params through. Declared so the mock carries a real call
 * signature - a parameterless `vi.fn` makes `mock.calls[n]` an empty tuple,
 * and indexing it to inspect the emitted search is then a type error rather
 * than an assertion.
 */
interface NavigateCallOptions {
  readonly search?:
    | ((prev: Record<string, unknown>) => Record<string, unknown>)
    | Record<string, unknown>;
}

const navigateMock = vi.hoisted(() =>
  vi.fn(
    (_options: NavigateCallOptions) => Promise.resolve() as Promise<unknown>,
  ),
);

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useNavigate: () => navigateMock,
    useRouter: () => ({
      history: {},
      navigate: navigateMock,
      state: {
        location: { pathname: `/epics/${EPIC_ID}/${TAB_ID}`, search: {} },
      },
    }),
  };
});

// Nested-focus route state is orthogonal to the auto-open effect, and keeping
// it off by default collapses the hook down to that one effect's branch. The
// supersession cases below flip `persistentHistoryState.controller` to cover
// the ON mode too - the route-canonicalization effect only runs under it.
vi.mock("@/lib/persistent-history", () => ({
  getHistoryController: () => persistentHistoryState.controller,
}));

vi.mock("@/providers/use-open-epic-handle", async () => {
  const { createStore } = await import("zustand/vanilla");
  const handle = { store: createStore(() => openEpicHandleState) };
  return { useOpenEpicHandle: () => sessionOverride.handle ?? handle };
});

// No session provider is mounted here, so a registered session's computer is
// named for it; a landing seeds only the chats of the computer it reads.
vi.mock("@/hooks/epic/use-epic-session-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-session-host-id")
    >();
  return {
    ...actual,
    useEpicSessionHostId: () => {
      const hostId = actual.useEpicSessionHostId();
      return sessionOverride.handle === null ? hostId : HOST_ID;
    },
  };
});

vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => HOST_ID,
}));

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostClient: () => null };
});

// A SETTLED, successful, empty cloud chat list - none of these cases open a
// chat tile, so the reap/sweep effect's cloud-known exemption never needs to
// admit anything; it only needs to authorize the sweep (see the longer
// comment in `use-epic-route-synchronization.test.tsx` for why `isSuccess`
// must be explicit rather than left to answer `undefined`).
//
// Only the two HOOKS are stubbed. `cloudChatListAuthorizesRecordSweep` is the
// real pure function, reading the flags below: stubbing it to `true` would
// assert nothing about whether this stub actually authorizes the sweep, and
// would hide the day its required flags change.
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >();
  return {
    ...actual,
    useCloudChatList: () => ({
      data: { chats: [] as ReadonlyArray<CloudChatSummary> },
      isEnabled: true,
      isSuccess: true,
      isError: false,
      isPending: false,
      isFetching: false,
      error: null,
    }),
    useCloudChatHasCloudAuthorization: () => true,
  };
});

// The first id of a route that names a chat's second cloud id, once the host
// has answered; `null` before, and for every other route.
const continuedChat = vi.hoisted(() => {
  let firstId: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => firstId,
    set(next: string | null): void {
      firstId = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock("@/hooks/chats/use-continued-chat", () => ({
  useContinuedChatFirstId: () =>
    useSyncExternalStore(continuedChat.subscribe, continuedChat.get),
}));

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  epicNodeRecency: () => ({}),
  useEpicArtifactRecords: (): ReadonlyArray<TestRecord> =>
    useSyncExternalStore(recordsStore.subscribe, recordsStore.get),
  useEpicChatRecordListAuthoritative: () => chatListState.authoritative,
  useEpicChatRecordListFailed: () => false,
  useEpicLastFocusedArtifactId: () => null,
  useEpicSnapshotLoaded: () => snapshotLoadedState.loaded,
  useEpicShown: () => snapshotLoadedState.loaded,
}));

function record(
  over: Partial<TestRecord> & { readonly id: string },
): TestRecord {
  return {
    parentId: null,
    name: over.id,
    type: "spec",
    hostId: HOST_ID,
    ...over,
  };
}

function activeArtifactId(tabId: string): string | null {
  return makeSelectActiveEpicArtifactId(tabId)(useEpicCanvasStore.getState());
}

function activeHeaderEpicTabId(): string | null {
  const state = useTabsStore.getState();
  const item = state.items.find((entry) => entry.id === state.activeItemId);
  return item?.kind === "tab" && item.ref.kind === "epic" ? item.ref.id : null;
}

function applyNavigateSearch(
  search: NavigateCallOptions["search"],
  previous: Record<string, unknown>,
): Record<string, unknown> | null {
  if (search === undefined) return null;
  if (typeof search === "function") return search(previous);
  return search;
}

function seedActiveHeaderTab(tabId: string): void {
  const ref = { kind: "epic" as const, id: tabId };
  const layout = {
    ...emptyTabStripLayout(),
    items: [{ kind: "tab" as const, id: tabItemId(ref), ref }],
    activeItemId: tabItemId(ref),
    activationHistory: [ref],
  };
  useTabsStore.setState({
    ...layout,
    stripOrder: flattenLayoutRefs(layout),
  });
}

function searchFromLastNavigate(): Record<string, unknown> {
  const options = navigateMock.mock.calls.at(-1)?.[0];
  const search = applyNavigateSearch(options?.search, {});
  if (search === null) {
    throw new Error("expected notification routing to write route search");
  }
  return search;
}

function routeNotification(
  payload: NotificationPayload,
  receivedAt: number,
): Record<string, unknown> {
  routeNotificationForHost(
    navigateMock as UseNavigateResult<string>,
    payload,
    receivedAt,
    { originHostId: HOST_ID, effectiveHostId: HOST_ID },
  );
  return searchFromLastNavigate();
}

function routeFocusIntentFromSearch(
  search: Record<string, unknown>,
): EpicRouteFocusIntent {
  return baseIntent({
    focusedAt:
      typeof search.focusedAt === "number" ? search.focusedAt : undefined,
    focusArtifactId:
      typeof search.focusArtifactId === "string"
        ? search.focusArtifactId
        : undefined,
    focusThreadId:
      typeof search.focusThreadId === "string"
        ? search.focusThreadId
        : undefined,
    focusPaneId:
      typeof search.focusPaneId === "string" ? search.focusPaneId : undefined,
    focusTileInstanceId:
      typeof search.focusTileInstanceId === "string"
        ? search.focusTileInstanceId
        : undefined,
  });
}

/**
 * Every live tile on `tabId`'s canvas, across every pane.
 *
 * Read through the panes' own strips rather than off `tilesByInstanceId`, so
 * "open" means what the canvas shows: an entry still in the instance map but
 * in no pane is a closed tile, and counting it would let a stale instance
 * answer for a tile the person cannot see.
 */
function openTiles(tabId: string): ReadonlyArray<EpicCanvasTileRef> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return [];
  return collectPanes(canvas.root).flatMap((pane) =>
    pane.tabInstanceIds.flatMap((instanceId) => {
      const tile = canvas.tilesByInstanceId[instanceId];
      return tile === undefined ? [] : [tile];
    }),
  );
}

/** The kind the tile for `artifactId` actually opened as. */
function openTileKind(
  tabId: string,
  artifactId: string,
): EpicCanvasTileRef["type"] | null {
  return openTiles(tabId).find((tile) => tile.id === artifactId)?.type ?? null;
}

/** Every artifact id with a live tile on `tabId`'s canvas, across every pane. */
function openArtifactIds(tabId: string): ReadonlyArray<string> {
  return openTiles(tabId).map((tile) => tile.id);
}

/** Closes the tile holding `artifactId`, wherever on the canvas it sits. */
function closeTileFor(tabId: string, artifactId: string): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected a seeded canvas");
  for (const pane of collectPanes(canvas.root)) {
    for (const instanceId of pane.tabInstanceIds) {
      if (canvas.tilesByInstanceId[instanceId]?.id !== artifactId) continue;
      useEpicCanvasStore.getState().closeCanvasTab(tabId, pane.id, instanceId);
      return;
    }
  }
  throw new Error(`expected an open tile for ${artifactId}`);
}

function tileInstanceCount(tabId: string, artifactId: string): number {
  return openTiles(tabId).filter((tile) => tile.id === artifactId).length;
}

function baseIntent(over: Partial<EpicRouteFocusIntent>): EpicRouteFocusIntent {
  return {
    epicId: EPIC_ID,
    tabId: TAB_ID,
    focusedAt: 1,
    focusArtifactId: undefined,
    focusAgentPublicId: undefined,
    focusThreadId: undefined,
    focusPaneId: undefined,
    focusTileInstanceId: undefined,
    ...over,
  };
}

/** The route-sync hook asks through Query, which the app always provides: a client of this mount's own. */
function queryClientWrapper(): (props: {
  readonly children: ReactNode;
}) => ReactNode {
  const queryClient = createAppQueryClient();
  return (props) => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function mountHook(intent: EpicRouteFocusIntent) {
  return renderHook(
    (props: EpicRouteFocusIntent) => useEpicRouteSynchronization(props),
    { initialProps: intent, wrapper: queryClientWrapper() },
  );
}

/**
 * A minimal router for the real `navigateNestedFocus` boundary.
 * `getHistoryController` is mocked independently of `history`'s value, so
 * the field itself is never read for its content.
 *
 * `matchesCurrentRoute` controls whether the boundary sees itself as acting
 * on the tab the route-sync hook is mounted for. True lets an ON-mode call
 * proceed to its own `router.navigate` (the open cases' canvas assertions
 * don't depend on it either way). The canonicalization case passes false: it
 * is testing the route-sync hook's OWN canonicalizing replace, and letting
 * the boundary ALSO commit here would register a two-second optimistic pending target
 * (`beginNestedFocusNavigation`) for this exact tab that the test never
 * drives to completion, which would defer that replace for the duration of
 * the guard - a real round trip clears it once the router's commit lands
 * and the URL reflects the new target, which this lightweight rig does not
 * simulate. `markExplicitNestedFocusIntent` - the one thing every case here
 * is actually about - fires unconditionally before this check either way.
 */
function makeNestedFocusRouter(
  navigate: UseNavigateResult<string>,
  matchesCurrentRoute: boolean,
): NestedFocusNavigationRouter {
  return {
    history: {} as RouterHistory,
    navigate,
    getLocation: () => ({
      pathname: matchesCurrentRoute
        ? `/epics/${EPIC_ID}/${TAB_ID}`
        : "/elsewhere",
      search: {},
    }),
  };
}

/** A `navigate` stand-in for `makeNestedFocusRouter` - never asserted on
 * itself; cases that inspect a navigate call read the hook's own
 * `navigateMock` instead. */
function fakeNavigate(): UseNavigateResult<string> {
  return vi.fn() as UseNavigateResult<string>;
}

/**
 * The `prepare` shape of a genuine tile-open gesture: opens `artifactId`
 * into the tab through the real canvas store (not a direct
 * `markExplicitNestedFocusIntent` call) and returns its resulting focus
 * target, exactly what a real call site hands `navigateNestedFocus`.
 */
function prepareOpenArtifact(
  artifactId: string,
  instanceId: string,
): PrepareNestedFocusTarget {
  return () =>
    useEpicCanvasStore.getState().prepareOpenTileInTabFocusTarget(
      TAB_ID,
      makeOpenableNodeRef({
        id: artifactId,
        instanceId,
        type: "spec",
        name: artifactId,
        hostId: HOST_ID,
      }),
    );
}

/**
 * A `navigate` stand-in that APPLIES the search reducer the boundary emits to
 * `initialSearch`, as the router does, and keeps the result. The other cases
 * hand the boundary a bare mock and never look at what it would commit, which
 * is how a committed target that interacts badly with a waiting request went
 * unseen.
 */
function makeCommittingNavigate(initialSearch: Record<string, unknown>): {
  readonly navigate: UseNavigateResult<string>;
  readonly committed: { search: Record<string, unknown> | null };
} {
  const committed: { search: Record<string, unknown> | null } = {
    search: null,
  };
  const navigate = vi.fn();
  navigate.mockImplementation((options: NavigateCallOptions) => {
    committed.search = applyNavigateSearch(options.search, initialSearch);
    return Promise.resolve();
  });
  return { navigate: navigate as UseNavigateResult<string>, committed };
}

/** The nested target a committed search names, or a failure if it names none. */
function committedNestedFocus(search: Record<string, unknown> | null): {
  readonly focusPaneId: string;
  readonly focusTileInstanceId: string;
} {
  const focusPaneId = search?.focusPaneId;
  const focusTileInstanceId = search?.focusTileInstanceId;
  if (
    typeof focusPaneId !== "string" ||
    typeof focusTileInstanceId !== "string"
  ) {
    throw new Error("expected the committed search to name a nested target");
  }
  return { focusPaneId, focusTileInstanceId };
}

describe("route focus opens the requested artifact", () => {
  beforeEach(async () => {
    __resetTabNavigationControllerForTesting();
    __resetTabSyncCoordinatorForTesting();
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    await Promise.resolve();
    await Promise.resolve();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId(TAB_ID, EPIC_ID, "Route focus");
    seedActiveHeaderTab(TAB_ID);
    recordsStore.set([]);
    continuedChat.set(null);
    navigateMock.mockClear();
    openEpicHandleState.setLastFocusedArtifactId.mockClear();
    openEpicHandleState.setLastFocusedThreadId.mockClear();
    persistentHistoryState.controller = null;
    snapshotLoadedState.loaded = true;
    chatListState.authoritative = true;
    resetNestedFocusNavigationIntentsForTests();
  });

  afterEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState({ ...emptyTabStripLayout(), stripOrder: [] });
    __resetTabNavigationControllerForTesting();
    __resetTabSyncCoordinatorForTesting();
  });

  it.each([
    {
      targetKind: "chat",
      targetId: "notification-chat",
      recordType: "chat",
      payload: {
        kind: "chat",
        epicId: EPIC_ID,
        chatId: "notification-chat",
        hostId: HOST_ID,
      },
      threadId: undefined,
    },
    {
      targetKind: "approval",
      targetId: "notification-approval-chat",
      recordType: "chat",
      payload: {
        kind: "approval",
        epicId: EPIC_ID,
        chatId: "notification-approval-chat",
        approvalId: "approval-1",
        sessionId: undefined,
        artifactId: undefined,
      },
      threadId: undefined,
    },
    {
      targetKind: "artifact comment",
      targetId: "notification-comment",
      recordType: "spec",
      payload: {
        kind: "artifact",
        epicId: EPIC_ID,
        artifactId: "notification-comment",
        threadId: "thread-77",
      },
      threadId: "thread-77",
    },
  ] as const satisfies ReadonlyArray<{
    readonly targetKind: string;
    readonly targetId: string;
    readonly recordType: EpicNodeKind;
    readonly payload: NotificationPayload;
    readonly threadId: string | undefined;
  }>)(
    "opens a missing $targetKind notification target over the current tile",
    async ({ targetKind, targetId, recordType, payload, threadId }) => {
      const bystanderId = `bystander-${targetKind}`;
      recordsStore.set([
        record({
          id: targetId,
          type: recordType,
          name: targetKind,
        }),
        record({
          id: bystanderId,
          type: "spec",
          name: "Bystander",
        }),
      ]);
      useEpicCanvasStore.getState().openTileInTab(
        TAB_ID,
        makeOpenableNodeRef({
          id: bystanderId,
          instanceId: `${bystanderId}-instance`,
          type: "spec",
          name: "Bystander",
          hostId: HOST_ID,
        }),
      );
      expect(activeArtifactId(TAB_ID)).toBe(bystanderId);

      const receivedAt = 8_100;
      const search = routeNotification(payload, receivedAt);
      expect(search.focusArtifactId).toBe(targetId);
      expect(search.focusedAt).toBe(receivedAt);
      expect(search.focusThreadId).toBe(threadId);

      vi.useFakeTimers();
      try {
        mountHook(routeFocusIntentFromSearch(search));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(activeArtifactId(TAB_ID)).toBe(targetId);
        expect(activeHeaderEpicTabId()).toBe(TAB_ID);
        expect(openArtifactIds(TAB_ID)).toContain(bystanderId);
        expect(
          openTiles(TAB_ID).find((tile) => tile.id === targetId),
        ).toMatchObject({
          id: targetId,
          hostId: HOST_ID,
          type: recordType,
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([
    ["html", "artifact-html"],
    ["canvas", "artifact-canvas"],
    ["file", "artifact-file"],
  ] as const)(
    "opens and activates a %s artifact whose record is already present",
    async (type, id) => {
      recordsStore.set([record({ id, type, name: "Target" })]);

      mountHook(baseIntent({ focusArtifactId: id, focusedAt: 100 }));

      await waitFor(() => {
        expect(openArtifactIds(TAB_ID)).toContain(id);
      });
      expect(activeArtifactId(TAB_ID)).toBe(id);
      // The KIND is the subject: the request was dropped because the resolver
      // refused these three, so a tile that opened under some other kind would
      // be a different defect wearing this one's green.
      expect(openTileKind(TAB_ID, id)).toBe(type);
    },
  );

  it("opens a markdown ticket once its record arrives AFTER mount", async () => {
    const TICKET_ID = "ticket-late";
    recordsStore.set([]);

    mountHook(baseIntent({ focusArtifactId: TICKET_ID, focusedAt: 200 }));

    expect(openArtifactIds(TAB_ID)).not.toContain(TICKET_ID);

    act(() => {
      recordsStore.set([
        record({ id: TICKET_ID, type: "ticket", name: "Late ticket" }),
      ]);
    });

    await waitFor(
      () => {
        expect(openArtifactIds(TAB_ID)).toContain(TICKET_ID);
      },
      { timeout: 1000 },
    );
    expect(activeArtifactId(TAB_ID)).toBe(TICKET_ID);
  });

  it("activates the requested artifact over one already focused, without closing it", async () => {
    const OTHER_ID = "artifact-other";
    const REQUESTED_ID = "artifact-requested";
    recordsStore.set([
      record({ id: OTHER_ID, type: "spec", name: "Other" }),
      record({ id: REQUESTED_ID, type: "spec", name: "Requested" }),
    ]);
    useEpicCanvasStore.getState().openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: OTHER_ID,
        instanceId: "inst-other",
        type: "spec",
        name: "Other",
        hostId: HOST_ID,
      }),
    );
    expect(activeArtifactId(TAB_ID)).toBe(OTHER_ID);

    mountHook(baseIntent({ focusArtifactId: REQUESTED_ID, focusedAt: 300 }));

    await waitFor(() => {
      expect(activeArtifactId(TAB_ID)).toBe(REQUESTED_ID);
    });
    expect(openArtifactIds(TAB_ID)).toContain(OTHER_ID);
  });

  it("re-opens a closed artifact on a fresh focusedAt, and focuses rather than duplicates it while still open", async () => {
    const ARTIFACT_ID = "artifact-repeat";
    recordsStore.set([
      record({ id: ARTIFACT_ID, type: "spec", name: "Repeatable" }),
    ]);

    const hook = mountHook(
      baseIntent({ focusArtifactId: ARTIFACT_ID, focusedAt: 400 }),
    );

    await waitFor(() => {
      expect(openArtifactIds(TAB_ID)).toContain(ARTIFACT_ID);
    });
    expect(tileInstanceCount(TAB_ID, ARTIFACT_ID)).toBe(1);

    // Still open but NOT active: the person has moved to another tile since.
    // Activating something else first is what makes the re-request reach
    // dedupe at all - re-requesting the ALREADY-ACTIVE artifact returns on the
    // effect's `activeArtifactId === target.id` guard before any open is
    // resolved, so it would hold this assertion without exercising it.
    useEpicCanvasStore.getState().openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: "artifact-bystander",
        instanceId: "inst-bystander",
        type: "spec",
        name: "Bystander",
        hostId: HOST_ID,
      }),
    );
    expect(activeArtifactId(TAB_ID)).toBe("artifact-bystander");

    hook.rerender(baseIntent({ focusArtifactId: ARTIFACT_ID, focusedAt: 401 }));
    await waitFor(() => {
      expect(activeArtifactId(TAB_ID)).toBe(ARTIFACT_ID);
    });
    expect(tileInstanceCount(TAB_ID, ARTIFACT_ID)).toBe(1);

    // Now close it, then click again with a fresh `focusedAt`. The pane holds
    // the bystander too, so the instance is found by artifact id rather than
    // by strip position.
    closeTileFor(TAB_ID, ARTIFACT_ID);
    expect(openArtifactIds(TAB_ID)).not.toContain(ARTIFACT_ID);

    hook.rerender(baseIntent({ focusArtifactId: ARTIFACT_ID, focusedAt: 402 }));

    await waitFor(() => {
      expect(openArtifactIds(TAB_ID)).toContain(ARTIFACT_ID);
    });
    expect(tileInstanceCount(TAB_ID, ARTIFACT_ID)).toBe(1);
  });

  it("never opens a tile for an id with no record, and never retries unboundedly", async () => {
    vi.useFakeTimers();
    try {
      mountHook(
        baseIntent({ focusArtifactId: "ghost-artifact", focusedAt: 500 }),
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(openArtifactIds(TAB_ID)).toEqual([]);
      expect(activeArtifactId(TAB_ID)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens a markdown ticket whose record is present", async () => {
    const TICKET_ID = "ticket-present";
    recordsStore.set([
      record({ id: TICKET_ID, type: "ticket", name: "Present ticket" }),
    ]);

    mountHook(baseIntent({ focusArtifactId: TICKET_ID, focusedAt: 600 }));

    await waitFor(() => {
      expect(openArtifactIds(TAB_ID)).toContain(TICKET_ID);
    });
    expect(activeArtifactId(TAB_ID)).toBe(TICKET_ID);
  });

  it.each([
    ["nested history OFF", false],
    ["nested history ON", true],
  ] as const)(
    "a pending artifact request is superseded when the person opens something else first (%s)",
    async (_label, nestedHistoryOn) => {
      persistentHistoryState.controller = nestedHistoryOn
        ? ({} as PersistentHistoryController)
        : null;
      const PENDING_ID = "artifact-pending-case1";
      const CHOSEN_ID = "artifact-chosen-case1";
      // CHOSEN has a live record from the start: opening it is a real tile
      // open (its record sweep must not immediately evict it), and only
      // PENDING's record is what "arrives" during the test.
      recordsStore.set([
        record({ id: CHOSEN_ID, type: "spec", name: "Chosen" }),
      ]);

      mountHook(baseIntent({ focusArtifactId: PENDING_ID, focusedAt: 800 }));

      act(() => {
        navigateNestedFocus(
          makeNestedFocusRouter(fakeNavigate(), true),
          { epicId: EPIC_ID, tabId: TAB_ID },
          prepareOpenArtifact(CHOSEN_ID, "inst-chosen-case1"),
          "user",
        );
      });
      expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);

      act(() => {
        recordsStore.set([
          record({ id: CHOSEN_ID, type: "spec", name: "Chosen" }),
          record({ id: PENDING_ID, type: "spec", name: "Pending" }),
        ]);
      });

      await waitFor(() => {
        expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);
      });
      expect(openArtifactIds(TAB_ID)).not.toContain(PENDING_ID);
    },
  );

  it("opens a markdown ticket once its record arrives AFTER mount, with nested history ON", async () => {
    persistentHistoryState.controller = {} as PersistentHistoryController;
    const TICKET_ID = "ticket-late-nested-on";
    recordsStore.set([]);

    mountHook(baseIntent({ focusArtifactId: TICKET_ID, focusedAt: 201 }));

    expect(openArtifactIds(TAB_ID)).not.toContain(TICKET_ID);

    act(() => {
      recordsStore.set([
        record({ id: TICKET_ID, type: "ticket", name: "Late ticket" }),
      ]);
    });

    await waitFor(
      () => {
        expect(openArtifactIds(TAB_ID)).toContain(TICKET_ID);
      },
      { timeout: 1000 },
    );
    expect(activeArtifactId(TAB_ID)).toBe(TICKET_ID);
  });

  it("a pre-existing bystander tile does not retire a pending request whose record has not arrived", async () => {
    const BYSTANDER_ID = "artifact-bystander-case3";
    const PENDING_ID = "artifact-pending-case3";
    useEpicCanvasStore.getState().openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: BYSTANDER_ID,
        instanceId: "inst-bystander-case3",
        type: "spec",
        name: "Bystander",
        hostId: HOST_ID,
      }),
    );
    expect(activeArtifactId(TAB_ID)).toBe(BYSTANDER_ID);
    recordsStore.set([]);

    mountHook(baseIntent({ focusArtifactId: PENDING_ID, focusedAt: 900 }));

    expect(openArtifactIds(TAB_ID)).not.toContain(PENDING_ID);

    act(() => {
      recordsStore.set([
        record({ id: PENDING_ID, type: "spec", name: "Pending" }),
      ]);
    });

    await waitFor(() => {
      expect(openArtifactIds(TAB_ID)).toContain(PENDING_ID);
    });
    expect(activeArtifactId(TAB_ID)).toBe(PENDING_ID);
  });

  describe("a by-address chat open from a middle click while the route waits for an artifact", () => {
    const PENDING_ID = "artifact-pending-by-address";
    const BACKGROUND_CHAT_ID = "chat-opened-in-background";
    const ADDRESS = {
      epicId: EPIC_ID,
      chatId: BACKGROUND_CHAT_ID,
      hostId: HOST_ID,
    } as const;

    /** The user's middle click: a background by-address open of a chat, through the real executor. */
    function middleClickChat(authority: ChatPlacementAuthority) {
      return openTileReportingPlacement(
        {
          ...tileIntent(
            makeOpenableNodeRef({
              id: BACKGROUND_CHAT_ID,
              instanceId: "inst-background-chat",
              type: "chat",
              name: "Background chat",
              hostId: HOST_ID,
            }),
            { tabId: TAB_ID },
            "explicit",
            "direct_ui",
          ),
          modifiers: { shift: false, alt: false, middle: true },
          addressAuthority: authority,
        },
        (epicId, tabId, prepare, provenance) =>
          navigateNestedFocus(
            makeNestedFocusRouter(fakeNavigate(), true),
            { epicId, tabId },
            prepare,
            provenance,
          ),
        { ...MANUAL_TILE_OPEN, provenance: "user" },
      );
    }

    function authorityOver(
      token: string | null,
      isCurrent: () => boolean,
    ): ChatPlacementAuthority {
      return {
        address: ADDRESS,
        token,
        isCurrent,
        allows: () => true,
      };
    }

    it("retires the waiting artifact: the middle click's background create is the person acting, and the artifact never opens when its record arrives", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      useEpicCanvasStore.getState().openTileInTab(
        TAB_ID,
        makeOpenableNodeRef({
          id: "artifact-bystander-by-address",
          instanceId: "inst-bystander-by-address",
          type: "spec",
          name: "Bystander",
          hostId: HOST_ID,
        }),
      );
      recordsStore.set([]);
      mountHook(baseIntent({ focusArtifactId: PENDING_ID, focusedAt: 1700 }));

      const { placement, target } = middleClickChat(
        authorityOver(null, () => true),
      );

      expect(placement.kind).toBe("created");
      expect(target).toBeNull();
      expect(openArtifactIds(TAB_ID)).toContain(BACKGROUND_CHAT_ID);

      act(() => {
        recordsStore.set([
          record({ id: PENDING_ID, type: "spec", name: "Pending" }),
        ]);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });

      expect(openArtifactIds(TAB_ID)).not.toContain(PENDING_ID);
      expect(activeArtifactId(TAB_ID)).not.toBe(PENDING_ID);
    });

    it("leaves the waiting artifact pending when the guarded write refuses a stale authority: no gesture is stamped, and the delayed artifact opens", async () => {
      recordsStore.set([]);
      mountHook(baseIntent({ focusArtifactId: PENDING_ID, focusedAt: 1710 }));

      // Current when the open starts, stale when the guarded reducer runs.
      let reads = 0;
      const { placement } = middleClickChat(
        authorityOver("a-token-that-went", () => {
          reads += 1;
          return reads <= 1;
        }),
      );

      expect(placement.kind).toBe("authority-refused");
      expect(openArtifactIds(TAB_ID)).not.toContain(BACKGROUND_CHAT_ID);

      act(() => {
        recordsStore.set([
          record({ id: PENDING_ID, type: "spec", name: "Pending" }),
        ]);
      });

      await waitFor(() => {
        expect(activeArtifactId(TAB_ID)).toBe(PENDING_ID);
      });
      expect(openArtifactIds(TAB_ID)).toContain(PENDING_ID);
    });
  });

  it("a boundary action during cold load still supersedes a pending request once the snapshot loads", async () => {
    snapshotLoadedState.loaded = false;
    const PENDING_ID = "artifact-pending-case4";
    const CHOSEN_ID = "artifact-chosen-case4";
    recordsStore.set([]);

    mountHook(baseIntent({ focusArtifactId: PENDING_ID, focusedAt: 1000 }));

    act(() => {
      navigateNestedFocus(
        makeNestedFocusRouter(fakeNavigate(), true),
        { epicId: EPIC_ID, tabId: TAB_ID },
        prepareOpenArtifact(CHOSEN_ID, "inst-chosen-case4"),
        "user",
      );
    });

    act(() => {
      snapshotLoadedState.loaded = true;
      recordsStore.set([
        record({ id: CHOSEN_ID, type: "spec", name: "Chosen" }),
        record({ id: PENDING_ID, type: "spec", name: "Pending" }),
      ]);
    });

    await waitFor(() => {
      expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);
    });
    expect(openArtifactIds(TAB_ID)).not.toContain(PENDING_ID);
  });

  it("keeps the tile chosen while a chat's second id was being looked up", async () => {
    const CHOSEN_ID = "artifact-chosen-during-lookup";
    recordsStore.set([
      record({ id: CHOSEN_ID, type: "spec", name: "Chosen" }),
      record({ id: "chat-first-id", type: "chat", name: "Continued" }),
    ]);

    mountHook(
      baseIntent({ focusArtifactId: "chat-second-id", focusedAt: 1000 }),
    );
    act(() => {
      navigateNestedFocus(
        makeNestedFocusRouter(fakeNavigate(), true),
        { epicId: EPIC_ID, tabId: TAB_ID },
        prepareOpenArtifact(CHOSEN_ID, "inst-chosen-during-lookup"),
        "user",
      );
    });
    act(() => {
      continuedChat.set("chat-first-id");
    });

    await waitFor(() => {
      expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);
    });
    expect(openArtifactIds(TAB_ID)).not.toContain("chat-first-id");
  });

  it("canonicalizes the route to where the person actually is once a pending request is retired (nested history ON)", async () => {
    persistentHistoryState.controller = {} as PersistentHistoryController;
    const PENDING_ID = "artifact-pending-case5";
    const CHOSEN_ID = "artifact-chosen-case5";
    recordsStore.set([record({ id: CHOSEN_ID, type: "spec", name: "Chosen" })]);

    mountHook(baseIntent({ focusArtifactId: PENDING_ID, focusedAt: 1100 }));

    // Captured so the final assertion can name the EXACT pane/tile CHOSEN
    // landed on, rather than merely "some search patch arrived" - an auto-open
    // that stole activation back from CHOSEN would also drive a
    // `replaceNestedFocusRoute` call once PENDING's record lands, just naming
    // PENDING's own tile. A `toBeDefined()` check on
    // `focusPaneId` alone would pass on that wrong target too.
    // Held on an object rather than in a `let`, so the type stays what it is
    // declared as: TypeScript narrows a `let` assigned only inside a callback
    // back to `null` afterwards, and the cast that would paper over that is
    // exactly what hides a target the boundary never returned.
    const chosen: { target: NestedFocusTarget | null } = { target: null };
    act(() => {
      chosen.target = navigateNestedFocus(
        makeNestedFocusRouter(fakeNavigate(), false),
        { epicId: EPIC_ID, tabId: TAB_ID },
        prepareOpenArtifact(CHOSEN_ID, "inst-chosen-case5"),
        "user",
      );
    });
    expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);

    act(() => {
      recordsStore.set([
        record({ id: CHOSEN_ID, type: "spec", name: "Chosen" }),
        record({ id: PENDING_ID, type: "spec", name: "Pending" }),
      ]);
    });

    // The retirement must hold, not just the route write: if PENDING had
    // reclaimed activation, a later-arriving navigate call could still name
    // PENDING's own (now-active) tile and slip past the target check below.
    expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalled();
    });
    const search = applyNavigateSearch(
      navigateMock.mock.calls.at(-1)?.[0].search,
      {},
    );
    // Both named before the comparisons, because those read through `?.`: with
    // no target captured and no search emitted they would compare `undefined`
    // to `undefined` and pass on a route that was never canonicalized.
    expect(chosen.target).not.toBeNull();
    expect(search).toBeDefined();
    expect(search?.focusPaneId).toBe(chosen.target?.paneId);
    expect(search?.focusTileInstanceId).toBe(chosen.target?.tileInstanceId);
  });

  it("closing the only open tile through the boundary supersedes a pending request, and a fresh click starts a new one", async () => {
    const ARTIFACT_ID = "artifact-case6-7";
    recordsStore.set([]);

    const hook = mountHook(
      baseIntent({ focusArtifactId: ARTIFACT_ID, focusedAt: 1200 }),
    );

    act(() => {
      navigateNestedFocus(
        makeNestedFocusRouter(fakeNavigate(), true),
        { epicId: EPIC_ID, tabId: TAB_ID },
        () => null,
        "user",
      );
    });

    act(() => {
      recordsStore.set([
        record({ id: ARTIFACT_ID, type: "spec", name: "Case 6/7" }),
      ]);
    });

    expect(openArtifactIds(TAB_ID)).not.toContain(ARTIFACT_ID);

    hook.rerender(
      baseIntent({ focusArtifactId: ARTIFACT_ID, focusedAt: 1201 }),
    );

    await waitFor(() => {
      expect(openArtifactIds(TAB_ID)).toContain(ARTIFACT_ID);
    });
    expect(activeArtifactId(TAB_ID)).toBe(ARTIFACT_ID);
  });

  // Both cases below mount under a ROOT StrictMode (`reactStrictMode` on
  // `renderHook`; a nested <StrictMode> wrapper does not replay). The sequence
  // is made nonzero BEFORE mount by a real boundary call, so the replayed
  // mount's stamp drop has something to reset. Nested history OFF.
  it("a root StrictMode mount replay does not retire a pending request nobody touched", async () => {
    const PENDING_ID = "artifact-strict-replay";
    recordsStore.set([]);
    act(() => {
      navigateNestedFocus(
        makeNestedFocusRouter(fakeNavigate(), true),
        { epicId: EPIC_ID, tabId: TAB_ID },
        () => null,
        "user",
      );
    });

    renderHook(
      (props: EpicRouteFocusIntent) => useEpicRouteSynchronization(props),
      {
        initialProps: baseIntent({
          focusArtifactId: PENDING_ID,
          focusedAt: 1300,
        }),
        reactStrictMode: true,
        wrapper: queryClientWrapper(),
      },
    );

    act(() => {
      recordsStore.set([
        record({ id: PENDING_ID, type: "spec", name: "Pending" }),
      ]);
    });

    await waitFor(() => {
      expect(activeArtifactId(TAB_ID)).toBe(PENDING_ID);
    });
    expect(openArtifactIds(TAB_ID)).toContain(PENDING_ID);
  });

  it("after a StrictMode replay dropped the stamp, a genuine later gesture still retires the request", async () => {
    const PENDING_ID = "artifact-strict-pending";
    const CHOSEN_ID = "artifact-strict-chosen";
    recordsStore.set([record({ id: CHOSEN_ID, type: "spec", name: "Chosen" })]);
    act(() => {
      navigateNestedFocus(
        makeNestedFocusRouter(fakeNavigate(), true),
        { epicId: EPIC_ID, tabId: TAB_ID },
        () => null,
        "user",
      );
    });

    renderHook(
      (props: EpicRouteFocusIntent) => useEpicRouteSynchronization(props),
      {
        initialProps: baseIntent({
          focusArtifactId: PENDING_ID,
          focusedAt: 1400,
        }),
        reactStrictMode: true,
        wrapper: queryClientWrapper(),
      },
    );

    act(() => {
      navigateNestedFocus(
        makeNestedFocusRouter(fakeNavigate(), true),
        { epicId: EPIC_ID, tabId: TAB_ID },
        prepareOpenArtifact(CHOSEN_ID, "inst-strict-chosen"),
        "user",
      );
    });
    expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);

    act(() => {
      recordsStore.set([
        record({ id: CHOSEN_ID, type: "spec", name: "Chosen" }),
        record({ id: PENDING_ID, type: "spec", name: "Pending" }),
      ]);
    });

    await waitFor(() => {
      expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);
    });
    expect(openArtifactIds(TAB_ID)).not.toContain(PENDING_ID);
  });

  // The push cases drive the REAL `surfaceHostOpenedTab` through the REAL
  // boundary. Human-gesture retirement in this same rig, in both modes, is
  // already held by "superseded when the person opens something else first".
  it.each([
    ["agent", "nested history OFF", false],
    ["agent", "nested history ON", true],
    ["page", "nested history OFF", false],
    ["page", "nested history ON", true],
  ] as const)(
    "a host-opened browser tab (source %s, %s) does not retire a pending artifact request",
    async (source, _label, nestedHistoryOn) => {
      persistentHistoryState.controller = nestedHistoryOn
        ? ({} as PersistentHistoryController)
        : null;
      const priorSurfacing = useSettingsStore.getState().agentTabSurfacing;
      useSettingsStore.setState({ agentTabSurfacing: "surface" });
      setEpicSurfaceVisibility(EPIC_ID, TAB_ID, true);
      try {
        const PENDING_ID = "artifact-push-pending";
        recordsStore.set([]);

        mountHook(baseIntent({ focusArtifactId: PENDING_ID, focusedAt: 1500 }));

        act(() => {
          expect(
            surfaceHostOpenedTab({
              epicId: EPIC_ID,
              viewTabId: TAB_ID,
              hostId: HOST_ID,
              sessionId: "session-push",
              tabId: "tab-push",
              source,
              navigateNested: (epicId, tabId, prepare, provenance) =>
                navigateNestedFocus(
                  makeNestedFocusRouter(fakeNavigate(), true),
                  { epicId, tabId },
                  prepare,
                  provenance,
                ),
            }),
          ).toBe(true);
        });
        // The push itself must still work.
        expect(openTiles(TAB_ID).map((tile) => tile.type)).toContain(
          TILE_KIND_BROWSER_SESSION,
        );

        act(() => {
          recordsStore.set([
            record({ id: PENDING_ID, type: "spec", name: "Pending" }),
          ]);
        });

        await waitFor(() => {
          expect(activeArtifactId(TAB_ID)).toBe(PENDING_ID);
        });
        expect(openArtifactIds(TAB_ID)).toContain(PENDING_ID);
      } finally {
        // `beforeEach` resets the canvas store and the history controller but
        // not the settings store, so this override is restored here rather than
        // left for whichever test runs next.
        useSettingsStore.setState({ agentTabSurfacing: priorSurfacing });
        setEpicSurfaceVisibility(EPIC_ID, TAB_ID, false);
      }
    },
  );
  // The push cases above hand the boundary a bare navigate, so they never see
  // the search the push commits. Here the real reducer runs against the URL
  // the click landed on, and its output is fed back to the hook as the route.
  it("a pushed browser tab's committed nested target does not defeat a waiting artifact request (nested history ON)", async () => {
    persistentHistoryState.controller = {} as PersistentHistoryController;
    const priorSurfacing = useSettingsStore.getState().agentTabSurfacing;
    useSettingsStore.setState({ agentTabSurfacing: "surface" });
    setEpicSurfaceVisibility(EPIC_ID, TAB_ID, true);
    try {
      const REQUESTED_ID = "artifact-push-outranked";
      const FOCUSED_AT = 1600;
      recordsStore.set([]);

      const hook = mountHook(
        baseIntent({ focusArtifactId: REQUESTED_ID, focusedAt: FOCUSED_AT }),
      );

      const { navigate, committed } = makeCommittingNavigate({
        focusArtifactId: REQUESTED_ID,
        focusedAt: FOCUSED_AT,
      });
      act(() => {
        expect(
          surfaceHostOpenedTab({
            epicId: EPIC_ID,
            viewTabId: TAB_ID,
            hostId: HOST_ID,
            sessionId: "session-outranked",
            tabId: "tab-outranked",
            source: "agent",
            navigateNested: (epicId, tabId, prepare, provenance) =>
              navigateNestedFocus(
                makeNestedFocusRouter(navigate, true),
                { epicId, tabId },
                prepare,
                provenance,
              ),
          }),
        ).toBe(true);
      });
      expect(openTiles(TAB_ID).map((tile) => tile.type)).toContain(
        TILE_KIND_BROWSER_SESSION,
      );
      // The commit keeps the pending request in the URL; that is the premise.
      expect(committed.search?.focusArtifactId).toBe(REQUESTED_ID);
      expect(committed.search?.focusedAt).toBe(FOCUSED_AT);
      const nested = committedNestedFocus(committed.search);

      // The route now carries the committed browser target AND the request.
      hook.rerender(
        baseIntent({
          focusArtifactId: REQUESTED_ID,
          focusAgentPublicId: undefined,
          focusedAt: FOCUSED_AT,
          focusPaneId: nested.focusPaneId,
          focusTileInstanceId: nested.focusTileInstanceId,
        }),
      );

      act(() => {
        recordsStore.set([
          record({ id: REQUESTED_ID, type: "html", name: "Requested" }),
        ]);
      });

      await waitFor(() => {
        expect(openArtifactIds(TAB_ID)).toContain(REQUESTED_ID);
      });
      await waitFor(() => {
        expect(activeArtifactId(TAB_ID)).toBe(REQUESTED_ID);
      });
    } finally {
      useSettingsStore.setState({ agentTabSurfacing: priorSurfacing });
      setEpicSurfaceVisibility(EPIC_ID, TAB_ID, false);
    }
  });

  it("a nested target the person commits through the boundary still outranks a waiting artifact request (nested history ON)", async () => {
    persistentHistoryState.controller = {} as PersistentHistoryController;
    const REQUESTED_ID = "artifact-human-outranks";
    const CHOSEN_ID = "artifact-human-chosen";
    const FOCUSED_AT = 1700;
    recordsStore.set([record({ id: CHOSEN_ID, type: "spec", name: "Chosen" })]);

    const hook = mountHook(
      baseIntent({ focusArtifactId: REQUESTED_ID, focusedAt: FOCUSED_AT }),
    );

    const { navigate, committed } = makeCommittingNavigate({
      focusArtifactId: REQUESTED_ID,
      focusedAt: FOCUSED_AT,
    });
    act(() => {
      navigateNestedFocus(
        makeNestedFocusRouter(navigate, true),
        { epicId: EPIC_ID, tabId: TAB_ID },
        prepareOpenArtifact(CHOSEN_ID, "inst-human-chosen"),
        "user",
      );
    });
    expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);
    expect(committed.search?.focusArtifactId).toBe(REQUESTED_ID);
    const nested = committedNestedFocus(committed.search);

    hook.rerender(
      baseIntent({
        focusArtifactId: REQUESTED_ID,
        focusAgentPublicId: undefined,
        focusedAt: FOCUSED_AT,
        focusPaneId: nested.focusPaneId,
        focusTileInstanceId: nested.focusTileInstanceId,
      }),
    );

    act(() => {
      recordsStore.set([
        record({ id: CHOSEN_ID, type: "spec", name: "Chosen" }),
        record({ id: REQUESTED_ID, type: "html", name: "Requested" }),
      ]);
    });

    await waitFor(() => {
      expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);
    });
    expect(openArtifactIds(TAB_ID)).not.toContain(REQUESTED_ID);
  });

  it("a request arriving to a route that already names a nested target does not outrank it (Back / cold load, nested history ON)", async () => {
    persistentHistoryState.controller = {} as PersistentHistoryController;
    const REQUESTED_ID = "artifact-stale-request";
    const BYSTANDER_ID = "artifact-route-target";
    recordsStore.set([
      record({ id: BYSTANDER_ID, type: "spec", name: "Route target" }),
    ]);
    // The tile the route's nested target names, already on the canvas.
    const target = useEpicCanvasStore
      .getState()
      .prepareOpenTileInTabFocusTarget(
        TAB_ID,
        makeOpenableNodeRef({
          id: BYSTANDER_ID,
          instanceId: "inst-route-target",
          type: "spec",
          name: "Route target",
          hostId: HOST_ID,
        }),
      );
    if (target === null) throw new Error("expected a focus target");
    expect(activeArtifactId(TAB_ID)).toBe(BYSTANDER_ID);

    mountHook(
      baseIntent({
        focusArtifactId: REQUESTED_ID,
        focusAgentPublicId: undefined,
        focusedAt: 1800,
        focusPaneId: target.paneId,
        focusTileInstanceId: target.tileInstanceId,
      }),
    );

    act(() => {
      recordsStore.set([
        record({ id: BYSTANDER_ID, type: "spec", name: "Route target" }),
        record({ id: REQUESTED_ID, type: "html", name: "Requested" }),
      ]);
    });

    // Negative: the request must stay unopened once the record has projected.
    await act(async () => {
      await Promise.resolve();
    });
    expect(activeArtifactId(TAB_ID)).toBe(BYSTANDER_ID);
    expect(openArtifactIds(TAB_ID)).not.toContain(REQUESTED_ID);
  });

  // A history traversal (Back, the browser's
  // own or this app's) that lands on an entry naming a tile must retire a
  // pending artifact request exactly as an explicit tile click would, even
  // though the mounted intent's OWN `focusPaneId`/`focusTileInstanceId` never
  // changes: a history move keeps the request's key (same `focusArtifactId`,
  // same `focusedAt`), so nothing here re-samples `nestedTargetPresent`. What
  // retires the request is the traversal observer's stamp, read through the
  // same `lastExplicitNestedFocusIntentSeq` baseline every other supersession
  // case in this file relies on. The observer is driven against a REAL,
  // standalone `createMemoryHistory` - independent of this suite's static
  // `useRouter()` mock (`history: {}`), which has no working `subscribe` -
  // because the observer writes into the shared (epicId, tabId) intent
  // registry the mounted hook reads, not into whatever history object
  // produced the call. That is what makes this a genuine destination-level
  // traversal rather than a call into the module's internals.
  it("a history traversal onto an entry naming a tile retires a pending artifact request (nested history ON)", async () => {
    persistentHistoryState.controller = {} as PersistentHistoryController;
    const PENDING_ID = "artifact-pending-traversal";
    const CHOSEN_ID = "artifact-chosen-traversal";
    recordsStore.set([record({ id: CHOSEN_ID, type: "spec", name: "Chosen" })]);

    // The tile already open on the canvas that the traversal's landing entry
    // names - standing in for "the tile the person came back to".
    const target = useEpicCanvasStore
      .getState()
      .prepareOpenTileInTabFocusTarget(
        TAB_ID,
        makeOpenableNodeRef({
          id: CHOSEN_ID,
          instanceId: "inst-chosen-traversal",
          type: "spec",
          name: "Chosen",
          hostId: HOST_ID,
        }),
      );
    if (target === null) throw new Error("expected a focus target");
    expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);

    // Mounts with NO nested target of its own: the defect's exact shape.
    mountHook(baseIntent({ focusArtifactId: PENDING_ID, focusedAt: 2000 }));

    const tileHref = `/epics/${EPIC_ID}/${TAB_ID}?focusPaneId=${target.paneId}&focusTileInstanceId=${target.tileInstanceId}`;
    const history = createMemoryHistory({
      initialEntries: [tileHref, "/elsewhere"],
      initialIndex: 1,
    });
    const unsubscribe = observeNestedFocusTraversals(history);
    act(() => {
      history.back();
    });
    unsubscribe();

    act(() => {
      recordsStore.set([
        record({ id: CHOSEN_ID, type: "spec", name: "Chosen" }),
        record({ id: PENDING_ID, type: "spec", name: "Pending" }),
      ]);
    });

    // Negative: the retired request must never steal focus from the tile the
    // person came back to, nor open at all.
    await act(async () => {
      await Promise.resolve();
    });
    expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);
    expect(openArtifactIds(TAB_ID)).not.toContain(PENDING_ID);
  });

  // A pending request
  // with no tile of its own, superseded by two AUTOMATIC opens (never the
  // person's gesture - `navigateNestedFocus(..., "automatic")`, the same
  // provenance the auto-open effect's own commit uses), then a first Back
  // lands on the nearer automatic tile (retiring the request) and a second
  // Back lands on the request's OWN entry (restoring it). The artifact must
  // open once restored: `lastAutoOpenKey` is the real ref inside the mounted
  // hook, never a stand-in, so this is the one case that can actually tell
  // "restored but the key was already burned on the way to retirement" apart
  // from "restored and genuinely still openable".
  //
  // Each step's route search is applied with `hook.rerender`, mirroring what
  // the router commits in production for that step - a push for each
  // automatic open (captured off a REAL `navigateNestedFocus` call through a
  // committing `navigate` stand-in), and the observer-driven retire/restore
  // bookkeeping comes from a REAL traversal on a separate, real
  // `createMemoryHistory`, exactly as the traversal case above drives it.
  it("restores a pending request on a Back to its own entry, and the artifact opens (nested history ON)", async () => {
    persistentHistoryState.controller = {} as PersistentHistoryController;
    const PENDING_ID = "artifact-pending-two-back";
    const Y_ID = "artifact-two-back-y";
    const Z_ID = "artifact-two-back-z";
    const FOCUSED_AT = 2200;
    // Y and Z need real records from the start: the sweep effect closes any
    // tile whose backing record is absent and not pending-create, which
    // would otherwise reap them the instant the hook re-renders. PENDING's
    // own record stays absent until after both automatic opens.
    recordsStore.set([
      record({ id: Y_ID, type: "spec", name: "Y" }),
      record({ id: Z_ID, type: "spec", name: "Z" }),
    ]);

    const hook = mountHook(
      baseIntent({ focusArtifactId: PENDING_ID, focusedAt: FOCUSED_AT }),
    );

    const { navigate, committed } = makeCommittingNavigate({
      focusArtifactId: PENDING_ID,
      focusedAt: FOCUSED_AT,
    });
    const router = makeNestedFocusRouter(navigate, true);

    // Two automatic opens over the waiting request - nobody's gesture, so
    // neither retires it on its own.
    const yTarget = navigateNestedFocus(
      router,
      { epicId: EPIC_ID, tabId: TAB_ID },
      prepareOpenArtifact(Y_ID, "inst-two-back-y"),
      "automatic",
    );
    const { focusPaneId: yPaneId, focusTileInstanceId: yTileId } =
      committedNestedFocus(committed.search);
    hook.rerender(
      baseIntent({
        focusArtifactId: PENDING_ID,
        focusAgentPublicId: undefined,
        focusedAt: FOCUSED_AT,
        focusPaneId: yPaneId,
        focusTileInstanceId: yTileId,
      }),
    );

    const zTarget = navigateNestedFocus(
      router,
      { epicId: EPIC_ID, tabId: TAB_ID },
      prepareOpenArtifact(Z_ID, "inst-two-back-z"),
      "automatic",
    );
    const { focusPaneId: zPaneId, focusTileInstanceId: zTileId } =
      committedNestedFocus(committed.search);
    hook.rerender(
      baseIntent({
        focusArtifactId: PENDING_ID,
        focusAgentPublicId: undefined,
        focusedAt: FOCUSED_AT,
        focusPaneId: zPaneId,
        focusTileInstanceId: zTileId,
      }),
    );
    expect(activeArtifactId(TAB_ID)).toBe(Z_ID);
    if (yTarget === null || zTarget === null) {
      throw new Error("expected both automatic opens to resolve a target");
    }
    // PENDING has no record yet. Nobody has retired the request, so by design
    // it still OUTRANKS these automatic, nobody-asked-for targets
    // (`focusRequestOutrunsNestedRoute`) - giving it a record now would open
    // it immediately, regardless of Back/Forward. That is exactly why its
    // record is withheld until after the first Back below: this test is about
    // retirement blocking the open, not about the outranking rule (already
    // covered elsewhere in this file).
    expect(openArtifactIds(TAB_ID)).not.toContain(PENDING_ID);

    const requestHref = `/epics/${EPIC_ID}/${TAB_ID}?focusArtifactId=${PENDING_ID}&focusedAt=${FOCUSED_AT}`;
    const yHref = `${requestHref}&focusPaneId=${yTarget.paneId}&focusTileInstanceId=${yTarget.tileInstanceId}`;
    const zHref = `${requestHref}&focusPaneId=${zTarget.paneId}&focusTileInstanceId=${zTarget.tileInstanceId}`;
    const history = createMemoryHistory({
      initialEntries: [requestHref, yHref, zHref],
      initialIndex: 2,
    });
    const unsubscribe = observeNestedFocusTraversals(history);

    // First Back: lands on Y's tile entry - retires the request.
    act(() => {
      history.back();
    });
    hook.rerender(
      baseIntent({
        focusArtifactId: PENDING_ID,
        focusAgentPublicId: undefined,
        focusedAt: FOCUSED_AT,
        focusPaneId: yTarget.paneId,
        focusTileInstanceId: yTarget.tileInstanceId,
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(activeArtifactId(TAB_ID)).toBe(Y_ID);
    expect(openArtifactIds(TAB_ID)).not.toContain(PENDING_ID);

    // PENDING's record arrives NOW - resolvable, but the request is retired
    // and a committed nested target (Y) governs, so it still must not open.
    act(() => {
      recordsStore.set([
        record({ id: Y_ID, type: "spec", name: "Y" }),
        record({ id: Z_ID, type: "spec", name: "Z" }),
        record({ id: PENDING_ID, type: "spec", name: "Pending" }),
      ]);
    });
    expect(activeArtifactId(TAB_ID)).toBe(Y_ID);
    expect(openArtifactIds(TAB_ID)).not.toContain(PENDING_ID);

    // Second Back: lands on the request's OWN entry - restores it.
    act(() => {
      history.back();
    });
    unsubscribe();
    hook.rerender(
      baseIntent({ focusArtifactId: PENDING_ID, focusedAt: FOCUSED_AT }),
    );

    await waitFor(() => {
      expect(activeArtifactId(TAB_ID)).toBe(PENDING_ID);
    });
    expect(openArtifactIds(TAB_ID)).toContain(PENDING_ID);
  });

  // The observer stamps a return before the router commits where it lands, so
  // a route still showing request B reads the stamp for request A. A return to
  // A must not undo B's retirement: B's record is ready and only the nested
  // target the person chose keeps it from placing, so reading A's return as
  // B's would open B over the tile the person chose.
  it("keeps a retired request retired through a Back to another request the route has not rendered yet, and rendering that request then opens nothing over the chosen tile (nested history ON)", async () => {
    persistentHistoryState.controller = {} as PersistentHistoryController;
    const A_ID = "artifact-return-a";
    const B_ID = "artifact-return-b";
    const CHOSEN_ID = "artifact-return-chosen";
    const A_AT = 3100;
    const B_AT = 3200;
    recordsStore.set([
      record({ id: A_ID, type: "spec", name: "A" }),
      record({ id: CHOSEN_ID, type: "spec", name: "Chosen" }),
    ]);
    const hook = mountHook(
      baseIntent({ focusArtifactId: A_ID, focusedAt: A_AT }),
    );
    await waitFor(() => {
      expect(activeArtifactId(TAB_ID)).toBe(A_ID);
    });

    // B arrives without a record, and the person then chooses a tile through
    // the real boundary: B is retired and the route names that tile.
    hook.rerender(baseIntent({ focusArtifactId: B_ID, focusedAt: B_AT }));
    const { navigate, committed } = makeCommittingNavigate({
      focusArtifactId: B_ID,
      focusedAt: B_AT,
    });
    const router = makeNestedFocusRouter(navigate, true);
    navigateNestedFocus(
      router,
      { epicId: EPIC_ID, tabId: TAB_ID },
      prepareOpenArtifact(CHOSEN_ID, "inst-return-chosen"),
      "user",
    );
    const { focusPaneId, focusTileInstanceId } = committedNestedFocus(
      committed.search,
    );
    hook.rerender(
      baseIntent({
        focusArtifactId: B_ID,
        focusedAt: B_AT,
        focusPaneId,
        focusTileInstanceId,
      }),
    );
    expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);

    // B's record is ready, and the nested target keeps it from placing.
    act(() => {
      recordsStore.set([
        record({ id: A_ID, type: "spec", name: "A" }),
        record({ id: CHOSEN_ID, type: "spec", name: "Chosen" }),
        record({ id: B_ID, type: "spec", name: "B" }),
      ]);
    });
    expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);
    expect(openArtifactIds(TAB_ID)).not.toContain(B_ID);

    const entry = (id: string, at: number): string =>
      `/epics/${EPIC_ID}/${TAB_ID}?focusArtifactId=${id}&focusedAt=${at}`;
    const history = createMemoryHistory({
      initialEntries: [
        entry(A_ID, A_AT),
        entry(B_ID, B_AT),
        `${entry(B_ID, B_AT)}&focusPaneId=${focusPaneId}&focusTileInstanceId=${focusTileInstanceId}`,
      ],
      initialIndex: 2,
    });
    const unsubscribe = observeNestedFocusTraversals(history);

    // Back to A's entry, which the route has not rendered yet.
    act(() => {
      history.go(-2);
    });
    unsubscribe();
    await act(async () => {
      await Promise.resolve();
    });

    expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);
    expect(openArtifactIds(TAB_ID)).not.toContain(B_ID);

    // A was answered and its key spent before B arrived, and the route does
    // not honour an answered request's URL again on a Back.
    hook.rerender(baseIntent({ focusArtifactId: A_ID, focusedAt: A_AT }));
    await act(async () => {
      await Promise.resolve();
    });

    expect(activeArtifactId(TAB_ID)).toBe(CHOSEN_ID);
    expect(openArtifactIds(TAB_ID)).not.toContain(B_ID);
  });

  // Drives the REAL close hook, which serves a close button and a lifecycle
  // effect alike. A shell exiting by itself commits a close through the same
  // boundary a person's click does, and must not read as them turning away.
  describe.each([
    ["the last tile on the canvas", false],
    ["a tile with a sibling left behind", true],
  ] as const)(
    "closing %s while an artifact request waits",
    (_shape, sibling) => {
      const REQUESTED_ID = "artifact-close-waiting";
      const CLOSED_ID = "artifact-close-closed";
      const SIBLING_ID = "artifact-close-sibling";

      function setUpWaitingRequest() {
        persistentHistoryState.controller = {} as PersistentHistoryController;
        const present = [
          record({ id: CLOSED_ID, type: "spec", name: "Closed" }),
          ...(sibling
            ? [record({ id: SIBLING_ID, type: "spec", name: "Sibling" })]
            : []),
        ];
        recordsStore.set(present);
        if (sibling) {
          useEpicCanvasStore.getState().openTileInTab(
            TAB_ID,
            makeOpenableNodeRef({
              id: SIBLING_ID,
              instanceId: "inst-close-sibling",
              type: "spec",
              name: "Sibling",
              hostId: HOST_ID,
            }),
          );
        }
        useEpicCanvasStore.getState().openTileInTab(
          TAB_ID,
          makeOpenableNodeRef({
            id: CLOSED_ID,
            instanceId: "inst-close-closed",
            type: "spec",
            name: "Closed",
            hostId: HOST_ID,
          }),
        );
        const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
        if (canvas === undefined) throw new Error("expected the canvas");
        const pane = collectPanes(canvas.root).find((candidate) =>
          candidate.tabInstanceIds.includes("inst-close-closed"),
        );
        if (pane === undefined)
          throw new Error("expected the closed tile's pane");

        mountHook(
          baseIntent({ focusArtifactId: REQUESTED_ID, focusedAt: 1900 }),
        );
        return { present, paneId: pane.id };
      }

      it.each([
        ["automatic", "does not retire", false],
        ["user", "retires", true],
      ] as const)(
        "%s: a close %s a waiting request",
        async (origin, _label, retires) => {
          const { present, paneId } = setUpWaitingRequest();
          const close = renderHook(() =>
            useCloseCanvasTileWithNestedFocus(
              TAB_ID,
              paneId,
              "inst-close-closed",
            ),
          );

          act(() => {
            // Provenance is stated by the INVOCATION now, not baked into the
            // callback - which is the whole point of the contract: one closure
            // serves a Close button and an exit effect alike.
            close.result.current(origin);
          });
          expect(openArtifactIds(TAB_ID)).not.toContain(CLOSED_ID);
          const focusAfterClose = activeArtifactId(TAB_ID);
          expect(focusAfterClose).toBe(sibling ? SIBLING_ID : null);

          act(() => {
            recordsStore.set([
              ...present.filter((r) => r.id !== CLOSED_ID),
              record({ id: REQUESTED_ID, type: "html", name: "Requested" }),
            ]);
          });

          if (retires) {
            // The request is the person's to lose, so what their close left
            // focused stands and the artifact never opens.
            await act(async () => {
              await Promise.resolve();
            });
            expect(openArtifactIds(TAB_ID)).not.toContain(REQUESTED_ID);
            expect(activeArtifactId(TAB_ID)).toBe(focusAfterClose);
          } else {
            await waitFor(() => {
              expect(activeArtifactId(TAB_ID)).toBe(REQUESTED_ID);
            });
            expect(openArtifactIds(TAB_ID)).toContain(REQUESTED_ID);
          }
        },
      );
    },
  );

  describe("an optional focus request for a converted terminal agent", () => {
    const CHAT_ID = "converted-chat";

    /**
     * The request the Task fallback of a terminal row's notice marks: optional,
     * bound to `boundHostId`, and carried on the route by `focusedAt`.
     */
    function markRequest(focusedAt: number, boundHostId: string | null): void {
      const request = {
        epicId: EPIC_ID,
        artifactId: CHAT_ID,
        focusedAt,
      };
      markOptionalFocusRequest(request, boundHostId);
      expect(readOptionalFocusRequest(request)).toEqual({ boundHostId });
    }

    /** Mounts before the chat list has answered, then answers it with `records`. */
    async function answerListWith(
      focusedAt: number,
      records: ReadonlyArray<TestRecord>,
    ): Promise<void> {
      chatListState.authoritative = false;
      mountHook(baseIntent({ focusArtifactId: CHAT_ID, focusedAt }));
      expect(openArtifactIds(TAB_ID)).not.toContain(CHAT_ID);
      await act(async () => {
        chatListState.authoritative = true;
        recordsStore.set(records);
        await Promise.resolve();
      });
    }

    it("opens the chat when its record arrives on the bound host", async () => {
      markRequest(7_000, "host-B");

      await answerListWith(7_000, [
        record({ id: CHAT_ID, type: "chat", hostId: "host-B" }),
      ]);

      await waitFor(() => {
        expect(openArtifactIds(TAB_ID)).toContain(CHAT_ID);
      });
    });

    it("is over when the record arrives only on another host: the Task lands without opening it", async () => {
      vi.useFakeTimers();
      try {
        markRequest(7_100, "host-B");
        // A canvas that already holds a tile spends its landing key and
        // chooses nothing, so only the request could open the chat.
        const seededId = "seeded-spec";
        useEpicCanvasStore.getState().openTileInTab(
          TAB_ID,
          makeOpenableNodeRef({
            id: seededId,
            instanceId: `${seededId}-instance`,
            type: "spec",
            name: "Seeded",
            hostId: HOST_ID,
          }),
        );

        await answerListWith(7_100, [
          record({ id: seededId, type: "spec", name: "Seeded" }),
          record({ id: CHAT_ID, type: "chat", hostId: HOST_ID }),
        ]);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(60_000);
        });

        expect(openArtifactIds(TAB_ID)).not.toContain(CHAT_ID);
        expect(activeArtifactId(TAB_ID)).toBe(seededId);
      } finally {
        vi.useRealTimers();
      }
    });

    describe("while the chat list is still answering, with a record of the id cached on another host", () => {
      const CACHED = () =>
        record({ id: CHAT_ID, type: "chat", hostId: HOST_ID });

      function mountUnanswered(focusedAt: number): void {
        chatListState.authoritative = false;
        recordsStore.set([CACHED()]);
        mountHook(baseIntent({ focusArtifactId: CHAT_ID, focusedAt }));
      }

      it("does not consume the request, and opens the chat once the list answers with it on the bound host", async () => {
        markRequest(7_300, "host-B");
        mountUnanswered(7_300);
        expect(openArtifactIds(TAB_ID)).not.toContain(CHAT_ID);

        await act(async () => {
          chatListState.authoritative = true;
          recordsStore.set([
            CACHED(),
            record({ id: CHAT_ID, type: "chat", hostId: "host-B" }),
          ]);
          await Promise.resolve();
        });

        await waitFor(() => {
          expect(openArtifactIds(TAB_ID)).toContain(CHAT_ID);
        });
      });

      it("is over when the list answers without the id on the bound host: the seeded tile stays active", async () => {
        vi.useFakeTimers();
        try {
          markRequest(7_400, "host-B");
          const seededId = "seeded-spec";
          useEpicCanvasStore.getState().openTileInTab(
            TAB_ID,
            makeOpenableNodeRef({
              id: seededId,
              instanceId: `${seededId}-instance`,
              type: "spec",
              name: "Seeded",
              hostId: HOST_ID,
            }),
          );
          mountUnanswered(7_400);
          expect(openArtifactIds(TAB_ID)).not.toContain(CHAT_ID);

          await act(async () => {
            chatListState.authoritative = true;
            recordsStore.set([
              record({ id: seededId, type: "spec", name: "Seeded" }),
            ]);
            await vi.advanceTimersByTimeAsync(60_000);
          });

          expect(openArtifactIds(TAB_ID)).not.toContain(CHAT_ID);
          expect(activeArtifactId(TAB_ID)).toBe(seededId);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    describe("with a same-id tile already active on another host", () => {
      /** The tab holds, and is showing, a tile of the chat's id. */
      function activate(type: "chat" | "terminal", hostId: string): void {
        const tile = {
          id: CHAT_ID,
          instanceId: `${CHAT_ID}-${type}-${hostId}`,
          name: "Held",
          hostId,
        };
        useEpicCanvasStore
          .getState()
          .openTileInTab(
            TAB_ID,
            type === "terminal"
              ? { ...tile, type, titleSource: "default", cwd: "/repo" }
              : makeOpenableNodeRef({ ...tile, type }),
          );
      }

      /** Mounts with the list unanswered, then answers it with the chat on host-B. */
      async function answerWithBoundChat(focusedAt: number): Promise<void> {
        chatListState.authoritative = false;
        mountHook(baseIntent({ focusArtifactId: CHAT_ID, focusedAt }));
        await act(async () => {
          chatListState.authoritative = true;
          recordsStore.set([
            record({ id: CHAT_ID, type: "chat", hostId: "host-B" }),
          ]);
          await Promise.resolve();
        });
      }

      it("is not answered by a chat of the id on another host: the bound chat opens beside it once its record arrives", async () => {
        markRequest(7_500, "host-B");
        activate("chat", "host-A");

        await answerWithBoundChat(7_500);

        await waitFor(() => {
          expect(
            openTiles(TAB_ID).filter(
              (tile) => tile.type === "chat" && tile.hostId === "host-B",
            ),
          ).toHaveLength(1);
        });
        expect(openTiles(TAB_ID)).toHaveLength(2);
      });

      it("is not answered by a terminal of the id on the bound host: the chat takes its place once its record arrives", async () => {
        markRequest(7_550, "host-B");
        activate("terminal", "host-B");

        await answerWithBoundChat(7_550);

        await waitFor(() => {
          expect(openTiles(TAB_ID)).toEqual([
            expect.objectContaining({
              id: CHAT_ID,
              type: "chat",
              hostId: "host-B",
            }),
          ]);
        });
      });

      it("is answered by the chat already active on the bound host: nothing opens", async () => {
        markRequest(7_600, "host-B");
        activate("chat", "host-B");

        await answerWithBoundChat(7_600);

        expect(openTiles(TAB_ID)).toHaveLength(1);
      });
    });

    it("is answered by a record on any host when the mark names none, as a terminal row's does", async () => {
      markRequest(7_200, null);

      await answerListWith(7_200, [
        record({ id: CHAT_ID, type: "chat", hostId: HOST_ID }),
      ]);

      await waitFor(() => {
        expect(openArtifactIds(TAB_ID)).toContain(CHAT_ID);
      });
    });
  });

  // The assistant's task is one screen: its bot's chat on the canvas, and a
  // modal over it for anything else a followed route names.
  describe("in the assistant's task", () => {
    const USER_ID = "user-1";
    const ASSISTANT_ID = assistantTaskIdFor(USER_ID);
    const BOT_ID = "bot-1";
    const WORKER_ID = "worker-1";
    const SPEC_ID = "assistant-spec";
    const BOT_TILE: EpicCanvasTileRef = {
      type: "chat",
      id: BOT_ID,
      instanceId: "bot-tile",
      name: "Tracy",
      hostId: HOST_ID,
      ownerUserId: USER_ID,
    };
    const SPEC_NODE = makeOpenableNodeRef({
      id: SPEC_ID,
      instanceId: "spec-tile",
      type: "spec",
      name: "Spec",
      hostId: HOST_ID,
    });

    beforeEach(() => {
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId(TAB_ID, ASSISTANT_ID, "Tracy");
      useAuthStore.getState().setSignedIn(
        {
          userId: USER_ID,
          userName: "Person",
          email: "person@example.test",
        },
        { userId: USER_ID, username: "Person" },
        [],
      );
      recordsStore.set([
        record({ id: BOT_ID, type: "chat" }),
        record({ id: WORKER_ID, type: "chat" }),
        record({ id: SPEC_ID, type: "spec" }),
      ]);
    });

    afterEach(() => {
      sessionOverride.handle?.dispose();
      sessionOverride.handle = null;
      __getOpenEpicRegistryForTests().disposeAll();
      useAuthStore.getState().setSignedOut();
    });

    function openSession(): OpenEpicStoreHandle {
      const { handle } = newEmptyEpicSessionForUser(
        ASSISTANT_ID,
        HOST_ID,
        USER_ID,
      );
      sessionOverride.handle = handle;
      return handle;
    }

    /** The task's chats: the bot, and a worker under it on `workerHostId`. */
    function holdChats(
      handle: OpenEpicStoreHandle,
      workerHostId: string,
    ): void {
      handle.store.setState({
        chats: {
          allIds: [BOT_ID, WORKER_ID],
          byId: {
            [BOT_ID]: chatProjection(BOT_ID, {
              title: "Tracy",
              userId: USER_ID,
              hostId: HOST_ID,
            }),
            [WORKER_ID]: chatProjection(WORKER_ID, {
              title: "Worker",
              parentId: BOT_ID,
              userId: USER_ID,
              hostId: workerHostId,
            }),
          },
        },
      });
    }

    function canvas() {
      const held = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
      if (held === undefined) throw new Error("expected a canvas");
      return held;
    }

    function modalTile(): EpicCanvasTileRef | null {
      const view = tileModalView(
        useEpicCanvasStore.getState().modalCanvasByTabId[TAB_ID],
      );
      return view?.tile ?? null;
    }

    /** A canvas of one pane holding `tiles`, the bot's chat in front. */
    function seedScreen(tiles: ReadonlyArray<EpicCanvasTileRef>): void {
      useEpicCanvasStore.setState({
        canvasByTabId: {
          [TAB_ID]: {
            root: {
              kind: "pane",
              id: "p-chat",
              tabInstanceIds: tiles.map((tile) => tile.instanceId),
              activeTabId: BOT_TILE.instanceId,
              previewTabId: null,
              activationHistory: [BOT_TILE.instanceId],
              role: "bots",
            },
            activePaneId: "p-chat",
            tilesByInstanceId: Object.fromEntries(
              tiles.map((tile) => [tile.instanceId, tile]),
            ),
            sizesByGroupId: {},
          },
        },
      });
    }

    function followNotification(
      payload: NotificationPayload,
      receivedAt: number,
    ): EpicRouteFocusIntent {
      let search: Record<string, unknown> = {};
      act(() => {
        search = routeNotification(payload, receivedAt);
      });
      return {
        ...routeFocusIntentFromSearch(search),
        epicId: ASSISTANT_ID,
      };
    }

    function bareIntent(): EpicRouteFocusIntent {
      return baseIntent({ epicId: ASSISTANT_ID, focusedAt: undefined });
    }

    function artifactNotification(
      threadId: string | undefined,
    ): NotificationPayload {
      return {
        kind: "artifact",
        epicId: ASSISTANT_ID,
        artifactId: SPEC_ID,
        threadId,
      };
    }

    function chatNotification(chatId: string): NotificationPayload {
      return { kind: "chat", epicId: ASSISTANT_ID, chatId, hostId: HOST_ID };
    }

    it.each([
      { layout: "has no tab for it", hidden: [] },
      { layout: "holds it as a hidden tab", hidden: [SPEC_NODE] },
    ])(
      "opens a notified artifact in the modal when the chat canvas $layout, and leaves that canvas alone",
      async ({ hidden }) => {
        holdChats(openSession(), HOST_ID);
        seedScreen([BOT_TILE, ...hidden]);
        const before = canvas();

        mountHook(followNotification(artifactNotification(undefined), 5_000));

        await waitFor(() => {
          expect(modalTile()?.id).toBe(SPEC_ID);
        });
        expect(canvas()).toBe(before);
      },
    );

    it("seeds the bot's chat on a bare landing and opens no modal", () => {
      holdChats(openSession(), HOST_ID);

      mountHook(bareIntent());

      expect(openArtifactIds(TAB_ID)).toEqual([BOT_ID]);
      expect(modalTile()).toBeNull();
    });

    it("opens no modal for the artifact a bare landing chooses by itself", () => {
      openSession();
      recordsStore.set([record({ id: SPEC_ID, type: "spec" })]);

      mountHook(bareIntent());

      expect(modalTile()).toBeNull();
      expect(openTiles(TAB_ID)).toEqual([]);
    });

    it("closes the modal for a notification about the bot's own chat, which stays", () => {
      holdChats(openSession(), HOST_ID);
      seedScreen([BOT_TILE]);
      act(() => {
        openTileReportingPlacement(
          tileIntent(SPEC_NODE, { tabId: TAB_ID }, "explicit", "direct_ui"),
          commitWithoutNavigation,
          { ...MANUAL_TILE_OPEN, provenance: "user" },
        );
      });
      expect(modalTile()?.id).toBe(SPEC_ID);

      mountHook(followNotification(chatNotification(BOT_ID), 5_100));

      expect(modalTile()).toBeNull();
      expect(openArtifactIds(TAB_ID)).toEqual([BOT_ID]);
      expect(activeArtifactId(TAB_ID)).toBe(BOT_ID);
    });

    it("keeps the modal, its unsent comment and the address when the person will not drop it for the bot's chat", () => {
      holdChats(openSession(), HOST_ID);
      seedScreen([BOT_TILE]);
      act(() => {
        openTileReportingPlacement(
          tileIntent(SPEC_NODE, { tabId: TAB_ID }, "explicit", "direct_ui"),
          commitWithoutNavigation,
          { ...MANUAL_TILE_OPEN, provenance: "user" },
        );
      });
      const shown = modalTile();
      if (shown === null) throw new Error("expected an open modal");
      useAnchoredDraftStore
        .getState()
        .setDraft(ASSISTANT_ID, unsentDraft(shown.instanceId));
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      const jumps = useChatTranscriptJumpStore.getState().requestsByChatId;
      onTestFinished(() => {
        confirm.mockRestore();
        useAnchoredDraftStore.getState().clearDrafts();
        useChatTranscriptJumpStore.setState({ requestsByChatId: jumps });
      });

      // A notification naming a message parks a jump to it once the chat shows.
      act(() => {
        routeNotificationForHost(
          navigateMock as UseNavigateResult<string>,
          {
            kind: "chat",
            epicId: ASSISTANT_ID,
            chatId: BOT_ID,
            hostId: HOST_ID,
            messageId: "message-1",
          },
          5_150,
          { originHostId: HOST_ID, effectiveHostId: HOST_ID },
        );
      });

      expect(confirm).toHaveBeenCalledOnce();
      expect(modalTile()).toBe(shown);
      expect(navigateMock).not.toHaveBeenCalled();
      expect(useChatTranscriptJumpStore.getState().requestsByChatId).toBe(
        jumps,
      );
    });

    it("opens no modal for a followed route to the chat still opening on the screen", () => {
      openSession();
      recordsStore.set([record({ id: BOT_ID, type: "chat" })]);
      seedScreen([
        {
          type: "chat-opening",
          id: BOT_ID,
          instanceId: BOT_TILE.instanceId,
          name: "New chat",
          hostId: HOST_ID,
        },
      ]);

      const followed = followNotification(chatNotification(BOT_ID), 5_160);
      mountHook(followed);

      expect(modalTile()).toBeNull();
      // The route was served, onto the tile already on the screen.
      expect(followed.focusTileInstanceId).toBe(BOT_TILE.instanceId);
      expect(openTiles(TAB_ID).map((tile) => tile.type)).toEqual([
        "chat-opening",
      ]);
    });

    it("opens a notified worker's chat in the modal", async () => {
      holdChats(openSession(), HOST_ID);
      seedScreen([BOT_TILE]);
      const before = canvas();

      mountHook(followNotification(chatNotification(WORKER_ID), 5_200));

      await waitFor(() => {
        expect(modalTile()?.id).toBe(WORKER_ID);
      });
      expect(canvas()).toEqual(before);
    });

    it("holds a route naming a chat until the bot is known, then opens it in the modal", async () => {
      const handle = openSession();
      recordsStore.set([record({ id: WORKER_ID, type: "chat" })]);

      mountHook(followNotification(chatNotification(WORKER_ID), 5_300));

      expect(modalTile()).toBeNull();
      expect(openTiles(TAB_ID)).toEqual([]);

      act(() => {
        holdChats(handle, HOST_ID);
      });

      await waitFor(() => {
        expect(modalTile()?.id).toBe(WORKER_ID);
      });
      expect(openTiles(TAB_ID)).toEqual([]);
    });

    it("keeps an approval to its own computer while the bot is not known, then opens it in the modal", async () => {
      const originHostId = "host-2";
      const handle = openSession();
      const cached = record({ id: WORKER_ID, type: "chat" });
      chatListState.authoritative = false;
      recordsStore.set([cached]);
      const jumps = useChatTranscriptJumpStore.getState().requestsByChatId;
      onTestFinished(() => {
        useChatTranscriptJumpStore.setState({ requestsByChatId: jumps });
      });

      act(() => {
        routeNotificationForHost(
          navigateMock as UseNavigateResult<string>,
          {
            kind: "approval",
            epicId: ASSISTANT_ID,
            chatId: WORKER_ID,
            approvalId: "approval-1",
            sessionId: undefined,
            artifactId: undefined,
          },
          5_350,
          { originHostId, effectiveHostId: HOST_ID },
        );
      });
      mountHook({
        ...routeFocusIntentFromSearch(searchFromLastNavigate()),
        epicId: ASSISTANT_ID,
      });
      act(() => {
        holdChats(handle, originHostId);
      });

      expect(modalTile()).toBeNull();

      act(() => {
        chatListState.authoritative = true;
        recordsStore.set([
          cached,
          record({ id: WORKER_ID, type: "chat", hostId: originHostId }),
        ]);
      });

      await waitFor(() => {
        expect(modalTile()).toMatchObject({
          id: WORKER_ID,
          hostId: originHostId,
        });
      });
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[
          chatTranscriptJumpKey(originHostId, WORKER_ID)
        ]?.target,
      ).toEqual({ kind: "approval", approvalId: "approval-1" });
    });

    it("flashes a notified comment thread on the artifact in the modal, without opening the comments panel", async () => {
      holdChats(openSession(), HOST_ID);
      seedScreen([BOT_TILE]);
      const panels = useLeftPanelStore.getState();

      mountHook(followNotification(artifactNotification("thread-9"), 5_400));

      await waitFor(() => {
        expect(
          useCommentThreadsStore.getState().flashByEpicId[ASSISTANT_ID]
            ?.threadId,
        ).toBe("thread-9");
      });
      expect(modalTile()?.id).toBe(SPEC_ID);
      expect(useLeftPanelStore.getState()).toBe(panels);
    });

    it("opens no modal for a browser tab an agent opens, on a desktop or in the installed app", () => {
      holdChats(openSession(), HOST_ID);
      seedScreen([BOT_TILE]);
      const before = canvas();
      const settings = useSettingsStore.getState();
      useSettingsStore.setState({
        agentTabSurfacing: "surface",
        tilePlacement: { ...settings.tilePlacement, browser: "pip" },
      });
      setEpicSurfaceVisibility(ASSISTANT_ID, TAB_ID, true);
      onTestFinished(() => {
        setMobileApp(false);
        dismissPip(ASSISTANT_ID);
        setEpicSurfaceVisibility(ASSISTANT_ID, TAB_ID, false);
        useSettingsStore.setState({
          agentTabSurfacing: settings.agentTabSurfacing,
          tilePlacement: settings.tilePlacement,
        });
      });
      mountHook(bareIntent());
      const push = (tabId: string): void => {
        act(() => {
          expect(
            surfaceHostOpenedTab({
              epicId: ASSISTANT_ID,
              viewTabId: TAB_ID,
              hostId: HOST_ID,
              sessionId: "session-agent",
              tabId,
              source: "agent",
              navigateNested: commitWithoutNavigation,
            }),
          ).toBe(true);
        });
      };

      push("tab-desktop");

      // The desktop floats it, which shows the push reached the open.
      expect(getPipSnapshot(ASSISTANT_ID).pendingTarget?.tabId).toBe(
        "tab-desktop",
      );
      expect(modalTile()).toBeNull();

      // The installed app can hold a browser in a modal, so here only who
      // asked keeps it shut.
      setMobileApp(true);
      push("tab-phone");

      expect(modalTile()).toBeNull();
      expect(canvas()).toBe(before);
    });

    it("rebinds a worker's chat in the modal when the chat moves to another computer", async () => {
      const handle = openSession();
      holdChats(handle, HOST_ID);
      seedScreen([BOT_TILE]);
      const before = canvas();
      mountHook(followNotification(chatNotification(WORKER_ID), 5_500));
      await waitFor(() => {
        expect(modalTile()?.hostId).toBe(HOST_ID);
      });
      const instanceId = modalTile()?.instanceId;

      act(() => {
        holdChats(handle, "host-2");
      });

      await waitFor(() => {
        expect(modalTile()?.hostId).toBe("host-2");
      });
      expect(modalTile()?.id).toBe(WORKER_ID);
      // A tile's host is fixed for its instance, so the move is a new one.
      expect(modalTile()?.instanceId).not.toBe(instanceId);
      expect(canvas()).toEqual(before);
    });
  });
});

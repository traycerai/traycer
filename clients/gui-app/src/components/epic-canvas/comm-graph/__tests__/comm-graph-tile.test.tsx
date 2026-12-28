import { numberedMessage } from "@/lib/comm-graph/__tests__/numbered-message-fixture";
import { readDesktopHorizontalWheelOwnership } from "@/components/layout/shell/desktop-history-gesture-ownership";
const useHostNotificationIndicatorsMock = vi.hoisted(() =>
  vi.fn(() => ({
    data: { epics: {}, chats: {} },
    copy: { kind: "released" as const },
    isPending: false,
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
  })),
);
vi.mock("@/hooks/notifications/use-host-notification-indicators-query", () => ({
  useHostNotificationIndicators: useHostNotificationIndicatorsMock,
}));

// The tile now offers jump-to-source, so it reaches `useEpicTileNavigation` ->
// `useRouter`. A non-router value is the hook's documented degrade path (it
// falls back to preparing the focus target without navigating), which is all
// these canvas-focused cases need.
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouter: () => null,
}));

const hostDirectoryMock = vi.hoisted(() => ({
  findById: (hostId: string) => ({
    hostId,
    label: hostId,
    kind: "remote" as const,
    websocketUrl: `wss://${hostId}.example/stream`,
    version: "1.0.0",
    transportDialability: "dialable" as const,
  }),
  onChange: () => ({ dispose: () => undefined }),
}));

const listedDirectory = vi.hoisted(() => ({
  rows: undefined as ReadonlyArray<HostDirectoryEntry> | null | undefined,
  listeners: new Set<() => void>(),
}));

vi.mock("@/lib/host", () => ({
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
  useHostDirectory: () => hostDirectoryMock,
  // `EpicSessionProvider` folds the host binding's owner identity into its
  // rebuild decision; a null binding is the legitimate "directory not bound
  // yet" state and keeps the identity key null.
  useHostBinding: () => null,
}));

// The epic session and the comm-graph fan-in both build durable transports.
// This stub used to THROW on the reasoning that neither would reach it. Half of
// that reasoning is gone: the session's stream-factory override was deleted, so
// `EpicSessionProvider` now opens a transport unconditionally and the throw
// failed every test here.
//
// The comm-graph half still holds, and by construction rather than by this
// stub: `use-comm-graph-snapshot.ts` builds its cloud opener as
// `cloudOpenerOverride ?? createCommGraphCloudSubscriptionOpener(openTransport)`,
// and `??` short-circuits - with `setPagedGraphOpenerForTests`
// installed the wrapped opener is never even constructed, let alone invoked.
// What the throw added on top of that was redundancy, and it is what is lost
// here; the primary guarantee is the override, which this file still installs.
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

// Nobody listed is known to be there to dial, so the feed is asked of the
// computers the task's agents run on.
vi.mock("@/hooks/host/use-listed-hosts", async () => {
  const { personComputer } =
    await import("@/lib/comm-graph/__tests__/listed-computers");
  const listed = ["host-a", "host-b"].map((hostId) => ({
    ...personComputer(hostId),
    websocketUrl: null,
    transportDialability: "not-dialable" as const,
  }));
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    listedDirectory.listeners.add(listener);
    return () => {
      listedDirectory.listeners.delete(listener);
    };
  };
  const getSnapshot = () =>
    listedDirectory.rows === undefined ? listed : listedDirectory.rows;
  return { useListedHosts: () => useSyncExternalStore(subscribe, getSnapshot) };
});

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({
    resolvedTheme: "light" as const,
    themePreset: "default",
  }),
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-a",
}));

// The epic session reads the authority's effective host directly.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-a",
  useDerivedEffectiveHostId: () => "host-a",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

// Nodes render `WorktreeOwnerMetadataTooltip` for their hover card, which
// derives PR pills from `pr.subscribeListForEpic` via this hook - unmocked,
// it reaches for `useHostDirectoryEntryForHostId` (absent from the partial
// host-client mock above) and a real stream client, neither of which this
// file provides. This suite is about comm-graph node projection, not PR
// pills, so an inert result suffices.
vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerListPrReferences: () => ({
    references: [],
    isPending: false,
    error: false,
    sendRefresh: () => undefined,
  }),
}));

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import {
  advanceLegendListTime,
  installLegendListTestClock,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { personComputer } from "@/lib/comm-graph/__tests__/listed-computers";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { CommGraphTile } from "@/components/epic-canvas/renderers/comm-graph-tile";
import * as commGraphCanvasModule from "@/components/epic-canvas/comm-graph/comm-graph-canvas";
import * as officeCanvasModule from "@/components/epic-canvas/comm-graph/office/comm-graph-office-canvas";
import {
  commGraphCursorForEvent,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  readCommGraphTimelineEpicState,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";
import type { CommGraphOfficeCanvasProps } from "@/components/epic-canvas/comm-graph/office/comm-graph-office-canvas";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import { makeTestEpic } from "@/lib/comm-graph/office/office-test-epic";
import type {
  OfficeAgentStatus,
  OfficeSize,
  OfficeViewId,
} from "@/lib/comm-graph/office/office-types";
import {
  OFFICE_BENCH_SCRIPT_STEP_MS,
  OFFICE_BENCH_SEED,
  officeBench,
  parseOfficeBenchSearch,
} from "@/components/epic-canvas/comm-graph/office/office-bench";

import {
  OFFICE_VIEWS,
  type OfficePlanInput,
} from "@/lib/comm-graph/office/views/office-view";
import { OFFICE_VIEW_CHOICES } from "@/lib/comm-graph/office/office-view-vocabulary";
import {
  EMPTY_GRAPH_RESUME,
  setPagedGraphOpenerForTests,
} from "@/lib/comm-graph/__tests__/cloud-page-ports";
import { __setCommGraphCloudPageReaderForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import type { StretchPageAnswer } from "@/lib/comm-graph/held-stretch-page";
import type { CommGraphSubscriptionHandlers } from "@/lib/comm-graph/comm-graph-subscription";
import type {
  CommGraphCloudSubscriptionHandlers,
  CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type {
  EpicCommunicationGraphEvent,
  HostCommunicationGraphCloudFeedEvent,
} from "@traycer/protocol/host/epic/communication-graph";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  commGraphTileId,
  DEFAULT_COMM_GRAPH_VIEW,
  makeCommGraphTileRef,
} from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import type {
  CommGraphTileRef,
  CommGraphTileViewState,
  EpicCanvasState,
  OfficeViewChoice,
} from "@/stores/epics/canvas/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicCanvas } from "@/stores/epics/canvas/canvas-selectors";
import { TestEpicSessionWrapper } from "@/components/epic-canvas/__tests__/test-epic-session";
import {
  createEpicSessionTestHarness,
  type EpicHarnessSeed,
} from "@/components/epic-canvas/__tests__/test-epic-session-harness";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { chatRecordSummaryStreamV112Schema } from "@traycer/protocol/host/epic/chat-records";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { openLoadedEpicSessionAtHost } from "@/lib/registries/test-support/epic-session-swap-test-support";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import type { TileFindAdapter } from "@/stores/tile-find";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  parseTileRef,
  serializeTileRef,
} from "@/stores/epics/canvas/tile-schema";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type {
  OfficeLayout,
  OfficeRect,
} from "@/lib/comm-graph/office/office-types";
import { useCommGraphAgents } from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";

/**
 * The Building's REAL planner, captured at import before any spy can replace
 * it - so a case that spies on `plan` to record what was drawn can still ask
 * what a plan of its own would have come to.
 */
const BUILDING_PLAN = OFFICE_VIEWS.building.plan;

const EPIC_ID = "epic-comm-graph";
const CHAT_ID = "chat-1";
const ARCHIVED_CHAT_ID = "chat-archived";
const LEGACY_CHAT_ID = "chat-legacy";
const TUI_ID = "tui-1";
const HOST_A = "host-a";
const HOST_B = "host-b";
const PROFILE = { userId: "user-1", userName: "U", email: "u@example.com" };
const CONTEXT = { userId: "user-1", username: "U" };

const harness = createEpicSessionTestHarness(EPIC_ID);
let queryClient: QueryClient;

/**
 * There is ONE relay per epic now, not one dial per origin host. This stays a
 * `Map` keyed by origin host id - the seam every case below drives - but each
 * entry is a thin adapter matching the OLD per-host handler shape, forwarding
 * to the single live relay and stamping its own key on as `originHostId`. The
 * map is populated for BOTH origin hosts at once, the moment the one relay
 * opens (see `beforeEach`), which is what keeps every existing
 * `Array.from(openedByHost.keys()).sort()).toEqual([HOST_A, HOST_B])`
 * readiness check meaningful unchanged - it now reads "the relay opened",
 * which happens once for both hosts together rather than twice independently.
 */
const relayHandlers: { current: CommGraphCloudSubscriptionHandlers | null } = {
  current: null,
};
const openedByHost = new Map<string, CommGraphSubscriptionHandlers>();
const openRequests: CommGraphCloudSubscriptionRequest[] = [];
let nextIngestVersion = 0;

function toCloudEvent(
  hostId: string,
  event: EpicCommunicationGraphEvent,
): HostCommunicationGraphCloudFeedEvent {
  nextIngestVersion += 1;
  return {
    // Matches the OLD local convention exactly (`commGraphEventKey` prefers
    // `eventId` when present) so every existing `${hostId}:${id}`-shaped test
    // id keeps meaning the same row.
    eventId: `${hostId}:${event.id}`,
    originHostId: hostId,
    originSequence: event.id,
    ingestVersion: nextIngestVersion,
    kind: event.kind,
    capturedAt: event.timestamp,
    senderAgentId: event.senderAgentId,
    receiverAgentId: event.receiverAgentId,
    responseId: event.responseId,
    inReplyTo: event.inReplyTo,
    expectReply: event.expectReply,
    messageText: event.messageText,
    noticeReason: event.noticeReason,
    originKind: event.originKind,
    originChatId: event.originChatId,
    originRefId: event.originRefId,
    peerEpicId: event.peerEpicId,
    historicalUpload: false,
  };
}

function adapterFor(hostId: string): CommGraphSubscriptionHandlers {
  return {
    onSnapshot: (events, headId) => {
      const cloudEvents = events.map((event) => toCloudEvent(hostId, event));
      // The old wire's `null` meant "empty log, no boundary row". The cloud
      // feed's ingest-version counter has no such sentinel - a fresh, empty
      // feed legitimately hands back its current (zero) head - so an empty
      // delivery still stamps a real, present boundary.
      void headId;
      const headVersion =
        cloudEvents.length === 0
          ? nextIngestVersion
          : Math.max(
              ...cloudEvents.map((cloudEvent) => cloudEvent.ingestVersion),
            );
      relayHandlers.current?.onSnapshot(cloudEvents, headVersion, null);
      // The old per-host boundary considered a delivered snapshot immediately
      // caught up (`initialHistoryCaughtUp` in the local manager derives this
      // from boundary+cursor alone - no separate signal). The cloud manager
      // instead needs an explicit "caught up" wire frame, distinct from the
      // snapshot itself - so this adapter fires it right behind the
      // snapshot, preserving what every existing call site already means:
      // "this host handed over its history, in full, in one shot".
      const caughtUpEvent = cloudEvents.find(
        (cloudEvent) => cloudEvent.ingestVersion === headVersion,
      );
      relayHandlers.current?.onCaughtUp(
        caughtUpEvent === undefined
          ? null
          : {
              ingestVersion: caughtUpEvent.ingestVersion,
              eventId: caughtUpEvent.eventId,
            },
        headVersion,
      );
    },
    onEvent: (event) => {
      relayHandlers.current?.onEvent(toCloudEvent(hostId, event));
    },
    onStatus: (status) => {
      relayHandlers.current?.onStatus(status);
    },
  };
}

const SEED: EpicHarnessSeed = {
  title: "Epic",
  artifactRecords: [],
  chats: [
    {
      ...listedChatRecord({
        chatId: CHAT_ID,
        title: "Orchestrator",
        parentChatId: null,
        ownerUserId: PROFILE.userId,
        originHostId: HOST_A,
        docResident: true,
      }),
      createdAt: 1,
      updatedAt: 1,
    },
    {
      ...listedChatRecord({
        chatId: ARCHIVED_CHAT_ID,
        title: "Researcher",
        parentChatId: CHAT_ID,
        ownerUserId: PROFILE.userId,
        originHostId: HOST_A,
        docResident: true,
      }),
      chatKind: "bot",
      createdAt: 2,
      updatedAt: 2,
      archived: true,
      archivedAt: 999,
    },
    {
      ...listedChatRecord({
        chatId: LEGACY_CHAT_ID,
        title: "Legacy",
        parentChatId: null,
        ownerUserId: PROFILE.userId,
        originHostId: HOST_A,
        docResident: true,
      }),
      createdAt: 4,
      updatedAt: 4,
    },
    {
      ...listedChatRecord({
        chatId: TUI_ID,
        title: "Reviewer",
        parentChatId: CHAT_ID,
        ownerUserId: PROFILE.userId,
        originHostId: HOST_B,
        docResident: true,
      }),
      chatKind: "bot",
      createdAt: 3,
      updatedAt: 3,
    },
  ],
};

const EMPTY_SEED: EpicHarnessSeed = {
  title: "Epic",
  artifactRecords: [],
  chats: [],
};

/**
 * Every case below asserts on React Flow nodes, so the tile is opened in the
 * NODE-GRAPH mode explicitly. The tile's own default is the office floor, which
 * draws to a canvas and mounts no nodes at all.
 */
function graphModeTileRef(): CommGraphTileRef {
  const ref = makeCommGraphTileRef(EPIC_ID);
  return { ...ref, view: { ...ref.view, mode: "graph" } };
}

async function renderTile(): Promise<void> {
  await renderTileWithFindRegistration(undefined);
}

async function renderTileWithFindRegistration(
  onRegister: ((adapter: TileFindAdapter) => void) | undefined,
): Promise<void> {
  const node = graphModeTileRef();
  const tile = <CommGraphTile node={node} viewTabId={EPIC_ID} />;
  render(
    <QueryClientProvider client={queryClient}>
      <TestEpicSessionWrapper epicId={EPIC_ID}>
        {onRegister === undefined ? (
          tile
        ) : (
          <TileFindContext.Provider
            value={{
              tileInstanceId: node.instanceId,
              registerAdapter: (adapter) => {
                onRegister(adapter);
                return () => undefined;
              },
            }}
          >
            {tile}
          </TileFindContext.Provider>
        )}
      </TestEpicSessionWrapper>
    </QueryClientProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
}

/**
 * A controllable stand-in for the real `IntersectionObserver`, the same
 * pattern `comm-graph-office-canvas.test.tsx` uses: jsdom has no
 * implementation of its own, and Auto's probe never fires for an ineligible
 * canvas.
 */
type ObserverEntryLike = { readonly isIntersecting: boolean };
type ObserverCallback = (entries: ReadonlyArray<ObserverEntryLike>) => void;
let activeObserverCallbacks: Array<ObserverCallback> = [];

class ControllableIntersectionObserver {
  private readonly callback: ObserverCallback;
  constructor(callback: ObserverCallback) {
    this.callback = callback;
    activeObserverCallbacks.push(callback);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    activeObserverCallbacks = activeObserverCallbacks.filter(
      (registered) => registered !== this.callback,
    );
  }
  takeRecords(): ReadonlyArray<ObserverEntryLike> {
    return [];
  }
}

function setIntersecting(value: boolean): void {
  act(() => {
    for (const callback of activeObserverCallbacks) {
      callback([{ isIntersecting: value }]);
    }
  });
}

/** Stubs the office canvas container's measured box and fires the resize path that reads it. */
function setOfficeCanvasSize(size: { width: number; height: number }): void {
  const container = screen.getByTestId("comm-graph-office-canvas");
  vi.spyOn(container, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect(size),
  );
  fireEvent(window, new Event("resize"));
}

/**
 * The tile box every case below stubs when it wants the office drawn at a
 * workaday size - and, for the cases that read Auto's answer, the box on which
 * this fixture reaches the Floor.
 *
 * GEOMETRY, WITH THE MARGIN NAMED. This epic's four agents sit on two floors
 * (`host-a` x3, `host-b`), and the box has to fit them at the Floor's
 * `OFFICE_LOD_OFFICE_ZOOM` (`0.7`) with room to spare: a box with one tile of
 * height in hand is spent by the next change to any plan, and then the fifteen
 * cases that read Auto's answer go red together. Whoever grows the Floor should
 * re-measure here.
 *
 * Deliberately not fixed by making the fixture single-host, which would be
 * roomier still (704x400, 1.477x): the fifteen cases that read Auto's answer
 * all gate on BOTH hosts having subscribed, `markHistoryCaughtUp` drives both
 * snapshots, and "does not run while the snapshot is a partial one" has no
 * meaning at all with one host to be partial about.
 */
const OFFICE_CANVAS = { width: 1040, height: 1000 };

/**
 * The world box the persisted camera `{x: -10000, y: -20000, zoom: 4}` frames
 * on an `OFFICE_CANVAS` tile - what the four "the runtime kept the persisted
 * framing" cases below assert, and the one thing in them that the canvas box
 * decides. `x`/`y` come from the camera (`10000/4`, `20000/4`); the extent is
 * the box over the zoom, so it is read off `OFFICE_CANVAS` rather than written
 * out, and growing that box moves it instead of reddening four cases whose
 * claim has nothing to do with how big the tile is.
 */
const PERSISTED_CAMERA_FRAME = {
  x: 2500,
  y: 5000,
  width: OFFICE_CANVAS.width / 4,
  height: OFFICE_CANVAS.height / 4,
};

const AUTO_TAB_ID = "tab-comm-graph-auto";

/**
 * Auto lives in the TILE, so exercising it needs the tile's own writes to
 * land somewhere readable - which means going through the real canvas store
 * rather than a `node` prop held in local state, the same reason
 * `comm-graph-view-mode-toggle.test.tsx` reads the tile back out of it.
 */
function commGraphTileIn(canvas: EpicCanvasState): CommGraphTileRef | null {
  for (const ref of Object.values(canvas.tilesByInstanceId)) {
    if (ref === undefined) continue;
    if (ref.type === "comm-graph") return ref;
  }
  return null;
}

function storedView(): CommGraphTileViewState | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[AUTO_TAB_ID];
  if (canvas === undefined) return null;
  return commGraphTileIn(canvas)?.view ?? null;
}

function TileFromStore() {
  const tile = commGraphTileIn(useEpicCanvas(AUTO_TAB_ID));
  if (tile === null) return null;
  return <CommGraphTile node={tile} viewTabId={AUTO_TAB_ID} />;
}

/** Radix opens on pointerdown, not click - a bare click leaves the menu shut. */
function openPicker(): void {
  fireEvent.pointerDown(screen.getByTestId("comm-graph-office-view-picker"), {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });
}

/**
 * Reaches the office resolved to Floor - the app's default - through the
 * real store and the real canvas: the state every pick below starts from.
 *
 * There is no measurement step to wait on any more: `resolvedViewId` is
 * `officeView ?? settingsDefaultView`, decided at render, so the picker
 * already shows "Floor" the instant the canvas mounts and subscribes.
 */
async function reachFloor(): Promise<void> {
  await renderOfficeTile();
  await waitFor(() => {
    expect(Array.from(openedByHost.keys()).sort()).toEqual([HOST_A, HOST_B]);
  });
  setIntersecting(true);
  setOfficeCanvasSize(OFFICE_CANVAS);
  await waitFor(() => {
    expect(
      screen.getByTestId("comm-graph-office-view-picker").textContent,
    ).toBe("Floor");
  });
}

/**
 * Picks a view through the REAL picker - the dropdown a person opens and the
 * radio item they click - and settles the canvas that results.
 *
 * Shared by the switch cases and the bench, which both need a scene in hand:
 * a pick is what puts one there.
 */
async function pickView(viewId: OfficeViewChoice): Promise<void> {
  openPicker();
  await act(async () => {
    fireEvent.click(screen.getByTestId(`comm-graph-office-view-${viewId}`));
    await Promise.resolve();
  });
  setIntersecting(true);
  setOfficeCanvasSize(OFFICE_CANVAS);
  await act(async () => {
    await Promise.resolve();
  });
}

/**
 * Picks a choice through the REAL picker without settling a scene afterwards
 * - the synchronous half of `pickView` above, for cases that need to inspect
 * what the pick's own write did BEFORE anything else runs.
 */
function chooseView(choice: OfficeViewChoice): void {
  openPicker();
  fireEvent.click(screen.getByTestId(`comm-graph-office-view-${choice}`));
}

/**
 * Opens the comm-graph tile through the REAL canvas store, on its own
 * default view (office mode, `officeView: null`, so the effective choice is
 * Settings' default of `"floor"`).
 */
async function renderOfficeTile(): Promise<void> {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId(AUTO_TAB_ID, EPIC_ID, undefined);
  store.openTileInTab(AUTO_TAB_ID, makeCommGraphTileRef(EPIC_ID));
  render(
    <QueryClientProvider client={queryClient}>
      <TestEpicSessionWrapper epicId={EPIC_ID}>
        <TileFromStore />
      </TestEpicSessionWrapper>
    </QueryClientProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
}

/**
 * Hands the mounted session legacy hostless chats (`hostId: null`) carried
 * provisionally across a session swap. They stand in only until the
 * successor's first list answer, so a caller holds the record list.
 */
async function carryHostlessChats(
  chats: readonly { readonly chatId: string; readonly title: string }[],
): Promise<void> {
  const predecessor = openLoadedEpicSessionAtHost(EPIC_ID, HOST_A);
  try {
    predecessor.store.getState().applyChatRecords(
      chats.map((chat) =>
        listedChatRecord({
          chatId: chat.chatId,
          title: chat.title,
          parentChatId: null,
          ownerUserId: PROFILE.userId,
          originHostId: HOST_A,
          docResident: true,
        }),
      ),
      null,
    );
    await predecessor.flush();
    await waitFor(() => {
      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
    });
    const successor = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (successor === null) throw new Error("the session did not open");
    const shown = predecessor.store.getState();
    const hostlessChats = {
      ...shown.chats,
      byId: Object.fromEntries(
        shown.chats.allIds.map((id) => [
          id,
          { ...shown.chats.byId[id], hostId: null },
        ]),
      ),
    };
    await act(async () => {
      successor.store
        .getState()
        .carryProvisionalRecords(hostlessChats, shown.recordStandIns);
      await Promise.resolve();
    });
  } finally {
    predecessor.dispose();
  }
}

/**
 * One chat the host pushed on `host.chatRecords.subscribe`, naming `hostId`.
 * It reaches the mounted session through the delta entry the stream mount
 * calls, without a list answer, so rows already carried stay.
 */
async function pushResolvedChat(
  chatId: string,
  title: string,
  hostId: string,
): Promise<void> {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the session did not open");
  const {
    docResident: _home,
    evicted: _evicted,
    ...streamFields
  } = listedChatRecord({
    chatId,
    title,
    parentChatId: null,
    ownerUserId: PROFILE.userId,
    originHostId: hostId,
    // A pushed row is a registry row, never the document remainder.
    docResident: false,
  });
  // The session is served by HOST_A: a chat of another computer reaches it
  // through that inbox as a foreign row.
  const record = chatRecordSummaryStreamV112Schema.parse({
    ...streamFields,
    origin: hostId === HOST_A ? "own" : "foreign",
  });
  await act(async () => {
    handle.store
      .getState()
      .applyChatRecordDeltas([{ kind: "upsert", epicId: EPIC_ID, record }]);
    await Promise.resolve();
  });
}

beforeEach(() => {
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  listedDirectory.rows = undefined;
  // Frames publish as they are applied: these cases read the snapshot in the
  // tick they push in.
  __setCommGraphDataCommitWindowMsForTests(0);
  openedByHost.clear();
  openRequests.length = 0;
  relayHandlers.current = null;
  nextIngestVersion = 0;
  useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
  activeObserverCallbacks = [];
  vi.stubGlobal("IntersectionObserver", ControllableIntersectionObserver);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  harness.install(SEED, "owner");
  setPagedGraphOpenerForTests((request) => {
    openRequests.push(request);
    relayHandlers.current = request.handlers;
    // ONE relay serves every origin host at once - both keys populate
    // together, the instant it opens.
    openedByHost.set(HOST_A, adapterFor(HOST_A));
    openedByHost.set(HOST_B, adapterFor(HOST_B));
    return { close: () => undefined };
  });
});

afterEach(() => {
  // Unmount BEFORE the auth store flips: a tile left mounted while auth
  // changes re-renders and re-claims the relay through the change, redialing
  // for no assertion left to see it.
  cleanup();
  // A feed outlives its tile: the next case starts with no history read.
  __resetCommGraphCloudRegistryForTests();
  setPagedGraphOpenerForTests(null);
  // The task's feed keeps its rows, which the next case would read.
  __resetCommGraphCloudRegistryForTests();
  useAuthStore.getState().setSignedOut();
  harness.teardown();
  queryClient.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  __setCommGraphDataCommitWindowMsForTests(null);
});

/**
 * Opens the tile on a PERSISTED view - round-tripped through the real
 * serializer, the same way a reload would hand it back - rather than a
 * literal passed straight to the store. `officeView`/`officeAutoView`
 * restoration is a parse-time concern, and a literal would skip exactly the
 * path these cases are about.
 */
async function renderSeededOffice(view: CommGraphTileViewState): Promise<void> {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId(AUTO_TAB_ID, EPIC_ID, undefined);
  const ref = makeCommGraphTileRef(EPIC_ID);
  const restored = parseTileRef(serializeTileRef({ ...ref, view }));
  if (restored === null || restored.type !== "comm-graph") {
    throw new Error("failed tile restore");
  }
  store.openTileInTab(AUTO_TAB_ID, restored);
  render(
    <QueryClientProvider client={queryClient}>
      <TestEpicSessionWrapper epicId={EPIC_ID}>
        <TileFromStore />
      </TestEpicSessionWrapper>
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(Array.from(openedByHost.keys()).sort()).toEqual([HOST_A, HOST_B]),
  );
}

function caughtUp(): void {
  act(() => {
    openedByHost.get(HOST_A)?.onSnapshot([], null);
    openedByHost.get(HOST_B)?.onSnapshot([], null);
  });
}

/**
 * A real 2d context (recording nothing usable, but not throwing) plus a
 * controllable `requestAnimationFrame`, so the frame loop actually RUNS in
 * jsdom instead of being gated off by `get2dContext`'s null. Ported from
 * `comm-graph-office-canvas.test.tsx`'s helper of the same purpose: the
 * regression is about what the RUNTIME actually framed on its first frame,
 * not merely what the store says, so the loop has to run for real.
 */
function installCanvas(): { readonly step: () => void } {
  const noop = () => undefined;
  // Typed at the proxy's SOURCE rather than asserted onto afterwards: a
  // literal carrying three of this interface's hundred-odd members does not
  // overlap it enough for a single assertion, and widening through `unknown`
  // is what the type rules forbid. Anything the painter reaches for that is
  // not answered here is a no-op.
  const blank = {} as CanvasRenderingContext2D;
  const context = new Proxy(blank, {
    get: (_target, key): unknown => {
      if (key === "measureText") {
        // A CONSTANT, and deliberately so: `set` discards every write, so
        // nothing here carries state and `save`/`restore` have nothing to
        // unwind. That is what keeps this double clear of the defect the
        // canvas suite's two doubles had, where a persisted
        // `font` / `letterSpacing` made every measurement after the first
        // sign plate model a browser that does not exist.
        //
        // It is immune by CONSTRUCTION, not by design, and the distinction
        // matters to whoever reads this next: 6 px/char is the untracked
        // name-tag face and nothing else. It is font-blind, so it is
        // accidentally right for a tag and under-reports a sign plate by its
        // tracking and its padding. No case in this file reads a width
        // today. The first one that asserts a FIT must not use this - give
        // it a real modelled measure, or it will pass against a face that
        // was never drawn.
        return (text: string) => ({ width: text.length * 6 });
      }
      if (key === "createImageData") {
        return (width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4),
        });
      }
      return noop;
    },
    set: () => true,
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => context,
  );
  // THE SAME BOX THE CASES ASK FOR, not the historical `1040x700`.
  //
  // A probe taken BEFORE a case calls `setOfficeCanvasSize` carries whatever
  // this default says, and Auto latches its first answer - it does not
  // re-measure once an outcome is written. At `1040x700` this fixture fits the
  // Floor at 0.52 against a 0.7 threshold, so such a probe answered Towers and
  // kept it, which is a real box and so sails past the probe's `width <= 0`
  // guard. That cost about one CI run in three in `shard 14` and never
  // reproduced locally, because whether the resize has propagated before the
  // catch-up opens Auto's gate is an interleaving question.
  //
  // Sized off `OFFICE_CANVAS` rather than repeating its numbers, so raising the
  // box the cases use raises this with it instead of re-opening the gap.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, OFFICE_CANVAS.width, OFFICE_CANVAS.height),
  );
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    nextId += 1;
    callbacks.set(nextId, callback);
    return nextId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id));
  let now = performance.now();
  return {
    step: () =>
      act(() => {
        now += 100;
        const pending = [...callbacks.values()];
        callbacks.clear();
        for (const callback of pending) callback(now);
      }),
  };
}

/**
 * What a `vi.spyOn` actually recorded, read back through a type guard.
 *
 * A spy's `calls`/`contexts` are `any`, and lint refuses a field read off
 * one - narrowing at this boundary is the route that works (see
 * `comm-graph-office-canvas.test.tsx`'s `isOfficeRect`/`lastFramedRect`,
 * which this mirrors).
 */
interface SpiedCalls {
  readonly mock: { readonly calls: ReadonlyArray<ReadonlyArray<unknown>> };
}
interface SpiedContexts {
  readonly mock: { readonly contexts: ReadonlyArray<unknown> };
}

function isOfficeRect(value: unknown): value is OfficeRect {
  if (typeof value !== "object" || value === null) return false;
  if (!("x" in value && "y" in value)) return false;
  if (!("width" in value && "height" in value)) return false;
  return (
    typeof value.x === "number" &&
    typeof value.y === "number" &&
    typeof value.width === "number" &&
    typeof value.height === "number"
  );
}

interface TileCamera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

function isTileCamera(value: unknown): value is TileCamera {
  if (typeof value !== "object" || value === null) return false;
  if (!("x" in value && "y" in value && "zoom" in value)) return false;
  return (
    typeof value.x === "number" &&
    typeof value.y === "number" &&
    typeof value.zoom === "number"
  );
}

/** The `view` prop most recently handed to a spied-on canvas component. */
function lastCanvasCamera(spy: SpiedCalls): TileCamera | null {
  const props = spy.mock.calls.at(-1)?.[0];
  if (typeof props !== "object" || props === null || !("view" in props)) {
    return null;
  }
  return isTileCamera(props.view) ? props.view : null;
}

/**
 * The `ready` prop most recently handed to a spied-on canvas component - the
 * fact under test, read the same way `lastCanvasCamera` reads `view`:
 * off what the canvas was actually GIVEN, not off a side effect of what it
 * did with it. Typed directly against `CommGraphOfficeCanvasProps` through
 * the spy's own `MockInstance` generic, rather than the untyped-call-args
 * shape `lastCanvasCamera` has to narrow at runtime.
 */
function statusMapOfSync(
  spy: SpiedCalls,
): ReadonlyMap<string, OfficeAgentStatus> {
  const input = spy.mock.calls.at(-1)?.[0];
  if (typeof input !== "object" || input === null) {
    throw new Error("expected a scene sync");
  }
  if (!("statusById" in input)) {
    throw new Error("expected a scene input");
  }
  const map = input.statusById;
  if (!(map instanceof Map)) {
    throw new Error("expected a status map");
  }
  return map;
}

function lastCanvasReady(
  spy: MockInstance<typeof officeCanvasModule.CommGraphOfficeCanvas>,
): boolean | null {
  const props: CommGraphOfficeCanvasProps | undefined =
    spy.mock.calls.at(-1)?.[0];
  return props === undefined ? null : props.ready;
}

/**
 * The most recent real frame the runtime drew, and the bounds of the view it
 * drew - both from the ACTUAL scene, not the store. The regression is exactly the gap
 * between what the store says and what the runtime already framed on its
 * first frame, so this is the reading that can tell the two apart.
 */
function lastFrameAndBounds(
  frames: SpiedCalls,
  sync: SpiedContexts,
): {
  readonly frame: OfficeRect;
  readonly view: OfficeViewId;
  readonly world: OfficeSize;
  readonly bounds: OfficeRect;
} {
  const frame = frames.mock.calls.at(-1)?.[1];
  const scene = sync.mock.contexts.at(-1);
  if (!isOfficeRect(frame) || !(scene instanceof OfficeScene)) {
    throw new Error("no real scene frame");
  }
  const layout = scene.layout();
  if (layout === null) throw new Error("no layout");
  return {
    frame,
    view: layout.view,
    world: scene.worldSize(),
    bounds: OFFICE_VIEWS[layout.view].painter.projector(layout).bounds,
  };
}

/**
 * Gates the tile behind the epic's own agent load, so a mount that should
 * witness a Settings change actually has agents by the time its effects
 * run. A cold mount (agents still empty on the first render) can mask the
 * "unmounted" reproduction entirely - the effect that resets the camera
 * closes over an empty `node.view` update cycle no differently, but the
 * render-time decision this change added reads `agents.length` nowhere, so
 * the real risk is a probe that never reaches a truthful `drawReady`
 * because the office canvas measured before agents existed. Loading first is
 * what the original probe does to rule that out.
 */
function LoadedTileGate(props: { readonly show: boolean }) {
  const { chats } = useCommGraphAgents();
  return (
    <>
      <div data-testid="loaded-agent-count">{chats.length}</div>
      {props.show ? <TileFromStore /> : null}
    </>
  );
}

async function renderSeededOfficeInLoadedSession(
  view: CommGraphTileViewState,
): Promise<void> {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId(AUTO_TAB_ID, EPIC_ID, undefined);
  const ref = makeCommGraphTileRef(EPIC_ID);
  const restored = parseTileRef(serializeTileRef({ ...ref, view }));
  if (restored === null || restored.type !== "comm-graph") {
    throw new Error("failed tile restore");
  }
  store.openTileInTab(AUTO_TAB_ID, restored);
  const element = (show: boolean) => (
    <QueryClientProvider client={queryClient}>
      <TestEpicSessionWrapper epicId={EPIC_ID}>
        <LoadedTileGate show={show} />
      </TestEpicSessionWrapper>
    </QueryClientProvider>
  );
  const mount = render(element(false));
  await waitFor(() =>
    expect(screen.getByTestId("loaded-agent-count").textContent).toBe("4"),
  );
  mount.rerender(element(true));
  await waitFor(() =>
    expect(Array.from(openedByHost.keys()).sort()).toEqual([HOST_A, HOST_B]),
  );
}

/**
 * Integrated: real epic projection + real canvas store, with only the stream
 * boundary faked (`setPagedGraphOpenerForTests`).
 *
 * KNOWN jsdom GAP: React Flow renders an edge only after BOTH endpoint nodes
 * have been measured, and jsdom reports every element as 0x0 with a
 * ResizeObserver that never fires - so edges (and their labels) never mount
 * here. Edge behaviour is covered where it actually lives instead:
 * aggregation, counts, last activity and open-thread detection in
 * `lib/comm-graph/__tests__/comm-graph-model.test.ts`, and the click-through
 * message list in `comm-graph-thread-panel.test.tsx`. What is left to the
 * dev-app check is purely the rendered edge itself: that the label shows
 * count + relative last activity, dashes for an open thread, and opens the
 * message list on click.
 */
describe("CommGraphTile", () => {
  it("registers a ready zero-result Find adapter for an empty graph", async () => {
    harness.teardown();
    harness.install(EMPTY_SEED, "owner");
    const registration: { adapter: TileFindAdapter | null } = {
      adapter: null,
    };

    await renderTileWithFindRegistration((adapter) => {
      registration.adapter = adapter;
    });

    await waitFor(() => {
      expect(screen.getByTestId("comm-graph-empty")).toBeDefined();
      expect(registration.adapter).not.toBeNull();
    });
    const registeredAdapter = registration.adapter;
    if (registeredAdapter === null) {
      throw new Error("empty communication graph did not register Find");
    }
    act(() => {
      void registeredAdapter.search({
        requestId: 1,
        query: "agent",
        matchCase: false,
      });
    });
    expect(registeredAdapter.getSnapshot()).toMatchObject({
      requestId: 1,
      status: "ready",
      current: 0,
      total: 0,
      exactHighlight: "none",
    });
  });

  describe("the focus on a notice as the last agent goes and the first comes", () => {
    /** Whether the notice's line cuts off what it says. */
    let isCut = true;

    beforeEach(() => {
      const head = Promise.withResolvers<StretchPageAnswer>();
      __setCommGraphCloudPageReaderForTests(() => head.promise);
      isCut = true;
      // jsdom lays nothing out, so the line says it is cut here.
      vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(
        function (this: Element) {
          return isCut && this.hasAttribute("data-comm-graph-notice-line")
            ? 1
            : 0;
        },
      );
      harness.teardown();
      harness.install(EMPTY_SEED, "owner");
    });

    async function removeChat(chatId: string): Promise<void> {
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error("the session did not open");
      await act(async () => {
        handle.store.getState().applyChatRecordDeltas([
          {
            kind: "remove",
            epicId: EPIC_ID,
            chatId,
            ownerUserId: PROFILE.userId,
            originHostId: HOST_A,
            ownerEpoch: 0,
            reason: "deleted",
          },
        ]);
        await Promise.resolve();
      });
    }

    /** What the notice says, a button where its line is cut. */
    const noticeButton = () =>
      within(screen.getByTestId("comm-graph-notice")).getByRole("button");

    const emptied = async (): Promise<void> => {
      await removeChat(CHAT_ID);
      await screen.findByTestId("comm-graph-empty");
    };
    const filled = async (): Promise<void> => {
      await pushResolvedChat(CHAT_ID, "Orchestrator", HOST_A);
      await screen.findByTestId("comm-graph-canvas");
    };

    const nothing = async (): Promise<void> => {};

    it.each([
      {
        change: "the last agent goes",
        first: filled,
        then: emptied,
        isStillCut: true,
        focused: noticeButton,
      },
      {
        change: "the last agent goes, with room for the whole notice",
        first: filled,
        then: emptied,
        isStillCut: false,
        focused: () => screen.getByTestId("comm-graph-empty"),
      },
      {
        change: "the first agent comes",
        first: nothing,
        then: filled,
        isStillCut: true,
        focused: noticeButton,
      },
      {
        change: "the first agent comes, with room for the whole notice",
        first: nothing,
        then: filled,
        isStillCut: false,
        focused: () => screen.getByTestId("comm-graph-mode-graph"),
      },
    ])(
      "stays in the graph as $change",
      async ({ first, then, isStillCut, focused }) => {
        await renderTile();
        await screen.findByTestId("comm-graph-empty");
        await first();
        const button = noticeButton();
        act(() => button.focus());
        expect(document.activeElement).toBe(button);

        isCut = isStillCut;
        await then();

        await waitFor(() => {
          expect(document.activeElement).toBe(focused());
        });
        expect(button.isConnected).toBe(false);
      },
    );
  });

  it("owns horizontal swipes across the whole graph", async () => {
    await renderTile();

    const canvas = await screen.findByTestId("comm-graph-canvas");

    expect(readDesktopHorizontalWheelOwnership(canvas)).toEqual({
      back: true,
      forward: true,
    });
  });

  it.each([
    { drawing: "graph", renderDrawing: renderTile },
    {
      drawing: "office",
      renderDrawing: () => renderSeededOffice(DEFAULT_COMM_GRAPH_VIEW),
    },
  ])(
    "says over the $drawing that messages are loading until the history arrives",
    async ({ renderDrawing }) => {
      const older = Promise.withResolvers<StretchPageAnswer>();
      const page = {
        taskId: EPIC_ID,
        rows: [],
        next: { capturedAt: 10, eventId: "before-history" },
        readAt: 0,
        chats: [],
      };
      __setCommGraphCloudPageReaderForTests((_hostId, read) =>
        read.cursor === null
          ? Promise.resolve({ page, resumeCursor: EMPTY_GRAPH_RESUME })
          : older.promise,
      );
      await renderDrawing();
      await waitFor(() => {
        expect(Array.from(openedByHost.keys()).sort()).toEqual([
          HOST_A,
          HOST_B,
        ]);
      });
      expect(screen.getByTestId("comm-graph-notice").textContent).toBe(
        "Loading messages",
      );

      await act(() => {
        older.resolve({
          page: { ...page, next: null },
          resumeCursor: EMPTY_GRAPH_RESUME,
        });
        return older.promise;
      });

      expect(screen.queryByTestId("comm-graph-notice")).toBeNull();
    },
  );

  it("opens one relay subscription covering every host the epic's agents reference", async () => {
    await renderTile();

    await waitFor(() => {
      expect(Array.from(openedByHost.keys()).sort()).toEqual([HOST_A, HOST_B]);
    });
    expect(openRequests).toHaveLength(1);
    for (const request of openRequests) {
      expect(request.epicId).toBe(EPIC_ID);
      expect(request.readSinceCursor()).toEqual(EMPTY_GRAPH_RESUME);
    }
  });

  it("renders every agent, with archived ones shown and muted", async () => {
    await renderTile();

    await waitFor(() => {
      expect(screen.getByTestId(`comm-graph-node-${CHAT_ID}`)).toBeDefined();
    });
    expect(screen.getByText("Orchestrator")).toBeDefined();
    expect(screen.getByText("Reviewer")).toBeDefined();
    const archived = screen.getByTestId(`comm-graph-node-${ARCHIVED_CHAT_ID}`);
    expect(archived.getAttribute("data-archived")).toBe("true");
    expect(archived.className).toContain("opacity-50");
  });

  describe("at a held row", () => {
    afterEach(() => {
      cleanup();
      useCommGraphTimelineStore.setState({ stateByEpicId: {} });
      __resetCommGraphCloudRegistryForTests();
    });

    it("mutes an archived agent once the position alone passes the archiving", async () => {
      await renderTile();
      await waitFor(() => {
        expect(openedByHost.has(HOST_A)).toBe(true);
      });
      // The same two agents talk, before `Researcher` was archived and after.
      const before: EpicCommunicationGraphEvent = {
        id: 1,
        timestamp: 500,
        kind: "a2a_message",
        senderAgentId: TUI_ID,
        receiverAgentId: CHAT_ID,
        responseId: null,
        inReplyTo: null,
        expectReply: false,
        messageText: "hi",
        noticeReason: null,
        originKind: null,
        originChatId: null,
        originRefId: null,
        peerEpicId: null,
      };
      const after = { ...before, id: 2, timestamp: 1_000 };
      const last = { ...before, id: 3, timestamp: 1_100 };
      act(() => {
        openedByHost.get(HOST_A)?.onSnapshot([before, after, last], 3);
      });
      const hold = (event: EpicCommunicationGraphEvent) => {
        act(() => {
          useCommGraphTimelineStore.getState().setCursor(
            EPIC_ID,
            commGraphCursorForEvent({
              ...event,
              hostId: HOST_A,
              eventId: `${HOST_A}:${event.id}`,
            }),
          );
        });
      };
      const archived = () =>
        screen
          .queryByTestId(`comm-graph-node-${ARCHIVED_CHAT_ID}`)
          ?.getAttribute("data-archived");

      hold(before);
      await waitFor(() => {
        expect(archived()).toBe("false");
      });

      hold(after);
      await waitFor(() => {
        expect(archived()).toBe("true");
      });
    });

    it("says what the records say at the held newest row, and what they say now once live", async () => {
      await renderTile();
      await waitFor(() => {
        expect(openedByHost.has(HOST_A)).toBe(true);
      });
      // Sent after `Orchestrator`, `Researcher` and `Reviewer` were made, before
      // `Legacy` was and before `Researcher` was archived.
      const message: EpicCommunicationGraphEvent = {
        id: 1,
        timestamp: 3,
        kind: "a2a_message",
        senderAgentId: TUI_ID,
        receiverAgentId: CHAT_ID,
        responseId: null,
        inReplyTo: null,
        expectReply: false,
        messageText: "hi",
        noticeReason: null,
        originKind: null,
        originChatId: null,
        originRefId: null,
        peerEpicId: null,
      };
      act(() => {
        openedByHost.get(HOST_A)?.onSnapshot([message], 1);
      });
      const node = (chatId: string) =>
        screen.queryByTestId(`comm-graph-node-${chatId}`);
      await waitFor(() => {
        expect(node(LEGACY_CHAT_ID)).not.toBeNull();
      });
      expect(node(ARCHIVED_CHAT_ID)?.getAttribute("data-archived")).toBe(
        "true",
      );

      act(() => {
        useCommGraphTimelineStore.getState().setCursor(
          EPIC_ID,
          commGraphCursorForEvent({
            ...message,
            hostId: HOST_A,
            eventId: `${HOST_A}:1`,
          }),
        );
      });
      await waitFor(() => {
        expect(node(LEGACY_CHAT_ID)).toBeNull();
      });
      expect(node(ARCHIVED_CHAT_ID)?.getAttribute("data-archived")).toBe(
        "false",
      );

      // A row after both, which names neither.
      act(() => {
        openedByHost.get(HOST_A)?.onEvent({
          ...message,
          id: 2,
          timestamp: 5_000,
        });
      });
      await waitFor(() => {
        expect(
          screen.queryByTestId(`comm-graph-transport-marker-${HOST_A}:2`),
        ).not.toBeNull();
      });
      expect(node(LEGACY_CHAT_ID)).toBeNull();
      expect(node(ARCHIVED_CHAT_ID)?.getAttribute("data-archived")).toBe(
        "false",
      );

      act(() => {
        useCommGraphTimelineStore.getState().setCursor(EPIC_ID, null);
      });
      await waitFor(() => {
        expect(node(LEGACY_CHAT_ID)).not.toBeNull();
      });
      expect(node(ARCHIVED_CHAT_ID)?.getAttribute("data-archived")).toBe(
        "true",
      );
    });
  });

  it("keeps a legacy chat's host unresolved and captions the node as such", async () => {
    harness.teardown();
    harness.install(EMPTY_SEED, "owner");
    harness.holdRecordList();
    await renderTile();
    await carryHostlessChats([{ chatId: LEGACY_CHAT_ID, title: "Legacy" }]);

    await waitFor(() => {
      expect(
        screen.getByTestId(`comm-graph-node-${LEGACY_CHAT_ID}`),
      ).toBeDefined();
    });
    // Assigning the serving computer would reset the node's subscription,
    // events and cursor whenever the app connects to another computer.
    // `host-unknown` is a property of the agent's OWN record (a chat a swap
    // carried with no host), never a subscription status, so it can never
    // reach `snapshot.hosts` and the header's feed-health dot has no way to
    // roll it up - the node is the only place this can ever be surfaced, and
    // it stays captioned here even though the transport statuses do not.
    expect(
      screen
        .getByTestId(`comm-graph-node-${LEGACY_CHAT_ID}`)
        .getAttribute("data-host-status"),
    ).toBe("host-unknown");
    const notice = screen.getByTestId(
      `comm-graph-node-notice-${LEGACY_CHAT_ID}`,
    );
    expect(notice.textContent).toBe("Host unknown");
    // No subscription: an unresolved host is not a host to dial. Conclusive
    // once the render has settled: the snapshot hook's effects hand the host
    // set to the subscription managers, which call the opener synchronously,
    // and no timer stands between a host set and its dial.
    expect(openRequests).toEqual([]);
  });

  it("keeps a row pushed while the record list is held when the list answers", async () => {
    harness.teardown();
    harness.install(SEED, "owner");
    const release = harness.holdRecordList();
    await renderTile();
    await pushResolvedChat(CHAT_ID, "Pushed while held", HOST_B);

    await act(async () => {
      release();
      await Promise.resolve();
    });

    // "Reviewer" is a row only the list carries, so its node shows the list
    // was applied before the pushed row's survival is read.
    await waitFor(() => {
      expect(screen.getByText("Reviewer")).toBeDefined();
    });
    expect(screen.getByText("Pushed while held")).toBeDefined();
    expect(screen.queryByText("Orchestrator")).toBeNull();
  });

  it("opens the relay for the resolved host while a carried chat stays captioned 'Host unknown'", async () => {
    harness.teardown();
    harness.install(EMPTY_SEED, "owner");
    harness.holdRecordList();
    await renderTile();
    await carryHostlessChats([{ chatId: LEGACY_CHAT_ID, title: "Legacy" }]);
    await waitFor(() => {
      expect(
        screen.getByTestId(`comm-graph-node-${LEGACY_CHAT_ID}`),
      ).toBeDefined();
    });
    expect(openRequests).toEqual([]);

    await pushResolvedChat(CHAT_ID, "Orchestrator", HOST_B);

    await waitFor(() => {
      expect(openRequests.map((request) => request.hostId)).toEqual([HOST_B]);
    });
    expect(openRequests.map((request) => request.epicId)).toEqual([EPIC_ID]);
    expect(
      screen
        .getByTestId(`comm-graph-node-${LEGACY_CHAT_ID}`)
        .getAttribute("data-host-status"),
    ).toBe("host-unknown");
    expect(
      screen.getByTestId(`comm-graph-node-notice-${LEGACY_CHAT_ID}`)
        .textContent,
    ).toBe("Host unknown");
    expect(
      screen
        .getByTestId(`comm-graph-node-${CHAT_ID}`)
        .getAttribute("data-host-status"),
    ).not.toBe("host-unknown");
  });

  // ONE relay serves every origin host now, so a degraded transport status
  // is never independent per host - the manager stamps it onto every origin
  // host's snapshot uniformly (`CommGraphCloudSubscriptionManager.publish`).
  // This replaces two prior cases, one per status, that each asserted a
  // status landing on ONLY one origin host's agents while the other host's
  // agents stayed unaffected ("degrade is per subscription") - that per-host
  // independence no longer exists to assert.
  it.each(["unsupported", "unreachable"] as const)(
    "stamps a uniform %s status on agents from every origin host via data-host-status, without captioning either node",
    async (status) => {
      await renderTile();
      await waitFor(() => {
        expect(openedByHost.has(HOST_B)).toBe(true);
      });

      act(() => {
        openedByHost.get(HOST_A)?.onStatus(status, null);
        // Two origin hosts fall back to two relay CANDIDATES here (nobody
        // listed in this file can be dialed), and the manager fails over
        // through them one at a time on rejection - synchronously, within
        // this same call. The failover redial's fresh dial starts back at
        // "connecting", so the second candidate needs driving too, or the
        // status reverts to "connecting" instead of sticking.
        relayHandlers.current?.onStatus(status);
      });

      await waitFor(() => {
        expect(
          screen
            .getByTestId(`comm-graph-node-${TUI_ID}`)
            .getAttribute("data-host-status"),
        ).toBe(status);
      });
      // Feed degradation is feed health, not agent state - no caption on the
      // node either host's agent renders through.
      expect(
        screen.queryByTestId(`comm-graph-node-notice-${TUI_ID}`),
      ).toBeNull();
      expect(
        screen
          .getByTestId(`comm-graph-node-${CHAT_ID}`)
          .getAttribute("data-host-status"),
      ).toBe(status);
      expect(
        screen.queryByTestId(`comm-graph-node-notice-${CHAT_ID}`),
      ).toBeNull();
    },
  );

  describe("immediate office rendering (no measurement step)", () => {
    // Auto's decision arithmetic and its persisted outcome (`officeAutoView`)
    // are gone: `resolvedViewId` is `officeView ?? settingsDefaultView`,
    // decided synchronously at render, so the office renders the resolved
    // view the instant the canvas mounts - there is no "measuring..." stage
    // to gate on, and no feed catch-up to wait for either.
    it("resolves and draws Floor - the app's default - before the tile is even intersecting or sized", async () => {
      await renderOfficeTile();
      await waitFor(() => {
        expect(Array.from(openedByHost.keys()).sort()).toEqual([
          HOST_A,
          HOST_B,
        ]);
      });

      // No `setIntersecting`, no `setOfficeCanvasSize`, no snapshot delivered
      // yet - the old Auto gate needed every one of those before it would
      // even measure. The resolved view is a fact about `officeView` and the
      // Settings default alone, so the picker already names it.
      expect(
        screen.getByTestId("comm-graph-office-view-picker").textContent,
      ).toBe("Floor");
      expect(storedView()?.officeView).toBeNull();
    });

    it("draws the office before the feed has caught up - readiness never waited on Auto's measurement", async () => {
      await renderOfficeTile();
      await waitFor(() => {
        expect(Array.from(openedByHost.keys()).sort()).toEqual([
          HOST_A,
          HOST_B,
        ]);
      });
      setIntersecting(true);
      setOfficeCanvasSize(OFFICE_CANVAS);

      // No `onSnapshot` for either host - the feed is deliberately left
      // uncaught-up - yet the canvas is already up and the picker already
      // resolved, because `ready` is `agents.length > 0 && mode === "office"`
      // now, independent of `initialHistoryCaughtUp`.
      await waitFor(() => {
        expect(screen.getByTestId("comm-graph-office-canvas")).toBeDefined();
      });
      expect(
        screen.getByTestId("comm-graph-office-view-picker").textContent,
      ).toBe("Floor");
    });

    it("resolves a hostless epic the same way - there is no host-emptiness special case left to prove (Finding 38, superseded)", async () => {
      // The old `isFeedSettled` short-circuit that treated an empty host set
      // as pre-settled existed only to unblock Auto's measurement gate on a
      // fully hostless epic. That gate is gone, so a hostless epic needs no
      // special case at all: it resolves and draws exactly like any other.
      harness.teardown();
      harness.install(EMPTY_SEED, "owner");
      harness.holdRecordList();

      await renderOfficeTile();
      await carryHostlessChats([
        { chatId: CHAT_ID, title: "Orchestrator" },
        { chatId: TUI_ID, title: "Reviewer" },
      ]);
      await waitFor(() => {
        expect(screen.getByTestId("comm-graph-office-canvas")).toBeDefined();
      });
      expect(openRequests).toEqual([]);

      setIntersecting(true);
      setOfficeCanvasSize(OFFICE_CANVAS);

      expect(
        screen.getByTestId("comm-graph-office-view-picker").textContent,
      ).toBe("Floor");
    });

    it("still resolves to Floor after a mode round trip - there is no measurement pass left to repeat or skip", async () => {
      await reachFloor();

      await act(async () => {
        fireEvent.click(screen.getByTestId("comm-graph-mode-graph"));
        await Promise.resolve();
      });
      await act(async () => {
        fireEvent.click(screen.getByTestId("comm-graph-mode-office"));
        await Promise.resolve();
      });

      expect(
        screen.getByTestId("comm-graph-office-view-picker").textContent,
      ).toBe("Floor");
    });
  });

  describe("Settings default view", () => {
    it("resets a followed default camera when Settings changes the resolved view", async () => {
      // The camera under test is the OFFICE's, which now lives in
      // `officeCamera` and not the top-level x/y/zoom (the graph's now) - the
      // claim is unchanged, only where it is read from.
      useSettingsStore.getState().setAgentOfficeDefaultView("floor");
      await renderSeededOffice({
        ...DEFAULT_COMM_GRAPH_VIEW,
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
      });
      expect(
        screen.getByTestId("comm-graph-office-view-picker").textContent,
      ).toBe("Floor");

      act(() =>
        useSettingsStore.getState().setAgentOfficeDefaultView("building"),
      );

      expect(
        screen.getByTestId("comm-graph-office-view-picker").textContent,
      ).toBe("Building");
      expect(storedView()).toMatchObject({
        officeCamera: null,
        officeView: null,
      });
    });

    it("leaves an explicitly picked tile unchanged when Settings default changes", async () => {
      await renderSeededOffice({
        ...DEFAULT_COMM_GRAPH_VIEW,
        officeView: "campus",
        x: 25,
        y: 40,
        zoom: 2,
      });
      expect(
        screen.getByTestId("comm-graph-office-view-picker").textContent,
      ).toBe("Campus");

      act(() =>
        useSettingsStore.getState().setAgentOfficeDefaultView("building"),
      );

      expect(
        screen.getByTestId("comm-graph-office-view-picker").textContent,
      ).toBe("Campus");
      expect(storedView()).toMatchObject({
        officeView: "campus",
        x: 25,
        y: 40,
        zoom: 2,
      });
    });
  });

  describe("persisted camera record (officeCameraView)", () => {
    it("resets the camera on mount when the record disagrees with the resolved view", async () => {
      // The default moved while this tile was CLOSED - nothing mounted to
      // witness the change, so the only evidence is the record the camera
      // itself carries.
      //
      // The camera under test is the office's own, seeded through
      // `officeCamera` rather than the top-level fields, which are the
      // graph's now and would sit unread by anything in office mode.
      useSettingsStore.getState().setAgentOfficeDefaultView("building");
      await renderSeededOffice({
        ...DEFAULT_COMM_GRAPH_VIEW,
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
        officeCameraView: "floor",
      });

      await waitFor(() =>
        expect(
          screen.getByTestId("comm-graph-office-view-picker").textContent,
        ).toBe("Building"),
      );
      expect(storedView()).toMatchObject({
        officeCamera: null,
        officeCameraView: "building",
      });
    });

    it("leaves the camera untouched on mount when the record already matches the resolved view", async () => {
      // Seeded in `officeCamera`, which is the field the mount-time
      // reset would clear. Seeding the graph's `x`/`y`/`zoom` would make this
      // vacuous - nothing in this scenario writes them either way, so the
      // case would stay green even if the reset fired on every mount.
      useSettingsStore.getState().setAgentOfficeDefaultView("floor");
      await renderSeededOffice({
        ...DEFAULT_COMM_GRAPH_VIEW,
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
        officeCameraView: "floor",
      });

      expect(storedView()).toMatchObject({
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
        officeCameraView: "floor",
      });
    });

    it("writes the resolved view into the record when the office camera actually pans", async () => {
      installLegendListTestClock();
      // The read-side cases above all pass even if the write side never
      // fires a non-null value - this is the one that makes the field real:
      // a pan through the office's OWN camera path must land the view it
      // panned, not merely leave whatever was already there.
      await reachFloor();

      fireEvent.wheel(screen.getByTestId("comm-graph-office-canvas"), {
        deltaX: 80,
        deltaY: 90,
      });
      // The write is debounced (150ms).
      await advanceLegendListTime(180);

      expect(storedView()?.officeCameraView).toBe("floor");
      expect(storedView()?.officeCamera).not.toBeNull();
    });
  });

  describe("actual runtime camera on a default change (fixup 2, R1)", () => {
    // The store's own reset used to run in an EFFECT, which is one commit too
    // late: the replacement canvas already built its one-time runtime from
    // the OLD camera on its first render, framing far outside the new view's
    // world. The store said neutral while the runtime kept the stale
    // framing, and the next wheel gesture persisted THAT, stamped with the
    // new view. Asserting the store alone is exactly what let this through -
    // every case below reads the real scene's frame instead.
    it.each(["mounted", "unmounted"] as const)(
      "resets the actual runtime camera for a %s default change",
      async (kind) => {
        installLegendListTestClock();
        const { step } = installCanvas();
        const frames = vi.spyOn(OfficeScene.prototype, "frame");
        const sync = vi.spyOn(OfficeScene.prototype, "sync");
        useSettingsStore
          .getState()
          .setAgentOfficeDefaultView(kind === "mounted" ? "floor" : "building");
        // The camera the office runtime actually reads is
        // `officeCamera`, not the top-level fields (the graph's now) -
        // seeded there so this is a real test of the runtime this test is
        // about, not of a field nothing reads in office mode.
        await renderSeededOfficeInLoadedSession({
          ...DEFAULT_COMM_GRAPH_VIEW,
          officeCamera: { x: -10000, y: -20000, zoom: 4 },
          officeCameraView: "floor",
        });
        setOfficeCanvasSize(OFFICE_CANVAS);
        setIntersecting(true);
        caughtUp();
        step();
        if (kind === "mounted") {
          // The default moves WHILE this tile watches - the case the effect
          // itself witnesses.
          act(() =>
            useSettingsStore.getState().setAgentOfficeDefaultView("building"),
          );
          setOfficeCanvasSize(OFFICE_CANVAS);
          setIntersecting(true);
          step();
        }
        // "unmounted" needs no further action: the tile mounted AFTER the
        // default already moved, so the record disagreeing at render is the
        // only evidence there ever was.

        const cameraBeforePan = storedView();
        expect(cameraBeforePan).toMatchObject({
          officeCamera: null,
          officeCameraView: "building",
        });
        // The ACTUAL claim: the runtime's own frame, built from whatever
        // camera the replacement canvas actually started with, has to
        // contain the Building world it is supposedly showing - not a Floor
        // camera's numbers reinterpreted as Building.
        const state = lastFrameAndBounds(frames, sync);
        const center = {
          x: state.bounds.x + state.bounds.width / 2,
          y: state.bounds.y + state.bounds.height / 2,
        };
        expect(center.x).toBeGreaterThanOrEqual(state.frame.x);
        expect(center.x).toBeLessThanOrEqual(state.frame.x + state.frame.width);
        expect(center.y).toBeGreaterThanOrEqual(state.frame.y);
        expect(center.y).toBeLessThanOrEqual(
          state.frame.y + state.frame.height,
        );

        // A wheel from here has to land somewhere - the write side must not
        // throw or silently drop, now that the runtime actually started
        // neutral rather than carrying the stale Floor framing forward.
        fireEvent.wheel(screen.getByTestId("comm-graph-office-canvas"), {
          deltaX: 20,
          deltaY: 30,
        });
        step();
        await advanceLegendListTime(180);
        expect(storedView()?.officeCameraView).toBe("building");
      },
    );

    it("preserves the actual runtime camera when the stored view and unchanged default agree", async () => {
      // Seeded through `officeCamera`, same reasoning as the case above.
      const { step } = installCanvas();
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      const sync = vi.spyOn(OfficeScene.prototype, "sync");
      useSettingsStore.getState().setAgentOfficeDefaultView("floor");
      await renderSeededOfficeInLoadedSession({
        ...DEFAULT_COMM_GRAPH_VIEW,
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
        officeCameraView: "floor",
      });
      setOfficeCanvasSize(OFFICE_CANVAS);
      setIntersecting(true);
      caughtUp();
      step();

      const state = lastFrameAndBounds(frames, sync);
      expect(storedView()).toMatchObject({
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
        officeCameraView: "floor",
      });
      // The runtime kept the persisted framing too - a control against the
      // case above, proving the render-time decision only intervenes when
      // the record actually disagrees.
      expect(state.frame).toEqual(PERSISTED_CAMERA_FRAME);
    });
  });

  describe("actual runtime camera on a live default change with no record (fixup 3, R1)", () => {
    // The record above (`officeCameraView`) is the only evidence available
    // at render for a tile that was already OPEN when the default moved -
    // but a camera persisted before that field existed carries `null`, and
    // `null` reads as "nobody framed this, keep it". That is correct for a
    // tile merely reopened, and WRONG for a tile watching the default move
    // right now: nothing in the record says a move was witnessed, so
    // without a second signal the render-time decision above has nothing
    // to catch this on. `useWitnessedOfficeViewMove` is that signal - a
    // render-phase state adjustment, not an effect, because `createOfficeRuntime`
    // reads x/y/zoom exactly once at construction and an effect's write
    // always lands one commit after the canvas that needed it.
    it("resets the actual runtime camera for a live default change with no framing record at all", async () => {
      installLegendListTestClock();
      // Seeded through `officeCamera` - the camera under test is the
      // office's, and the top-level fields are the graph's now.
      const { step } = installCanvas();
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      const sync = vi.spyOn(OfficeScene.prototype, "sync");
      useSettingsStore.getState().setAgentOfficeDefaultView("floor");
      await renderSeededOfficeInLoadedSession({
        ...DEFAULT_COMM_GRAPH_VIEW,
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
        // A camera from before this field existed - never framed a view.
        officeCameraView: null,
      });
      setOfficeCanvasSize(OFFICE_CANVAS);
      setIntersecting(true);
      caughtUp();
      step();

      // Not yet reset: nothing has moved, so the persisted framing survives
      // exactly as a legacy tile's should.
      expect(storedView()).toMatchObject({
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
        officeCameraView: null,
      });
      const beforeElement = screen.getByTestId("comm-graph-office-canvas");

      // The default moves WHILE this tile watches - the one signal the
      // record alone could never carry.
      act(() =>
        useSettingsStore.getState().setAgentOfficeDefaultView("building"),
      );
      setOfficeCanvasSize(OFFICE_CANVAS);
      setIntersecting(true);
      step();

      // A genuinely different view is a genuinely different canvas
      // instance, same as every other reset.
      expect(screen.getByTestId("comm-graph-office-canvas")).not.toBe(
        beforeElement,
      );
      expect(storedView()).toMatchObject({
        officeCamera: null,
        officeCameraView: "building",
      });
      // The ACTUAL claim: the runtime's own frame has to contain the
      // Building world it is supposedly showing - not a Floor camera's
      // numbers reinterpreted as Building, which is exactly what a witness
      // that never fired would have let through.
      const state = lastFrameAndBounds(frames, sync);
      const center = {
        x: state.bounds.x + state.bounds.width / 2,
        y: state.bounds.y + state.bounds.height / 2,
      };
      expect(center.x).toBeGreaterThanOrEqual(state.frame.x);
      expect(center.x).toBeLessThanOrEqual(state.frame.x + state.frame.width);
      expect(center.y).toBeGreaterThanOrEqual(state.frame.y);
      expect(center.y).toBeLessThanOrEqual(state.frame.y + state.frame.height);

      // And the write side agrees: a wheel from here persists coordinates
      // relative to the NEUTRAL camera the runtime actually started from,
      // not the stale Floor framing carried forward and re-stamped Building.
      fireEvent.wheel(screen.getByTestId("comm-graph-office-canvas"), {
        deltaX: 20,
        deltaY: 30,
      });
      step();
      await advanceLegendListTime(180);
      expect(storedView()).toMatchObject({ officeCameraView: "building" });
      // The persisted-relative-to-neutral claim reads `officeCamera`
      // now, not the top-level fields.
      expect(storedView()?.officeCamera?.x).not.toBe(-10020);
      expect(storedView()?.officeCamera?.y).not.toBe(-20030);
    });

    it("does not fire when the default never moves, even with no framing record", async () => {
      // The control against the case above: a witness with nothing to
      // report must not manufacture a reset on its own. `officeCameraView`
      // staying null (not stamped to the resolved view) is the tell - a
      // store-side stamp instead of a render-phase witness would have
      // written a fabricated record here even though nothing moved.
      // Seeded through `officeCamera`, same reasoning as the case above.
      const { step } = installCanvas();
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      const sync = vi.spyOn(OfficeScene.prototype, "sync");
      useSettingsStore.getState().setAgentOfficeDefaultView("floor");
      await renderSeededOfficeInLoadedSession({
        ...DEFAULT_COMM_GRAPH_VIEW,
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
        officeCameraView: null,
      });
      setOfficeCanvasSize(OFFICE_CANVAS);
      setIntersecting(true);
      caughtUp();
      step();

      const state = lastFrameAndBounds(frames, sync);
      expect(storedView()).toMatchObject({
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
        officeCameraView: null,
      });
      expect(state.frame).toEqual(PERSISTED_CAMERA_FRAME);
    });

    it("keeps a legacy camera when the default already moved before the tile ever mounted (accepted gap, D52)", async () => {
      // Nothing witnessed this move - the default was already `building` by
      // the time this tile opened, so there is no live change for
      // `useWitnessedOfficeViewMove` to catch, and no record to catch it at
      // render either. Resetting here would throw away the framing of
      // EVERY tile saved before `officeCameraView` existed the instant
      // Settings' default happened to differ from what they were framed
      // for - the worse of the two costs, and the accepted one.
      //
      // Seeded through `officeCamera`, same reasoning as every other
      // case in this describe block.
      const { step } = installCanvas();
      const frames = vi.spyOn(OfficeScene.prototype, "frame");
      const sync = vi.spyOn(OfficeScene.prototype, "sync");
      useSettingsStore.getState().setAgentOfficeDefaultView("building");
      await renderSeededOfficeInLoadedSession({
        ...DEFAULT_COMM_GRAPH_VIEW,
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
        officeCameraView: null,
      });
      setOfficeCanvasSize(OFFICE_CANVAS);
      setIntersecting(true);
      caughtUp();
      step();

      const state = lastFrameAndBounds(frames, sync);
      expect(storedView()).toMatchObject({
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
        officeCameraView: null,
      });
      expect(state.frame).toEqual(PERSISTED_CAMERA_FRAME);
    });

    it("stops overriding the camera it hands the canvas once the reset has landed", async () => {
      installLegendListTestClock();
      // `useWitnessedOfficeViewMove` clears `owed` at render, once the
      // store's record catches up with the resolved view. Without that
      // clear the latch never lets go: the tile keeps handing the canvas a
      // neutral camera long after the person has panned away from it.
      //
      // That defect is invisible in the SCENE'S OWN frame, which is why
      // none of the cases above would catch it: `createOfficeRuntime` reads
      // x/y/zoom exactly once at construction, so a canvas that is not
      // remounted never re-reads the prop and a stale override never
      // reaches a rendered frame. It is only visible one layer up, at the
      // prop boundary itself - so this reads what the canvas was actually
      // GIVEN on its most recent render, not what it drew.
      // Seeded through `officeCamera` (same reasoning as the rest of
      // this describe block), and the store-side comparison at the end
      // reads `officeCamera` too - the canvas's `view` prop is still the
      // PROJECTION (`officeCamera ?? NEUTRAL_CAMERA`) built for it, so
      // `handedCamera` is unaffected, but the raw stored view's x/y/zoom are
      // the graph's now and would never move regardless of what the office
      // panned to.
      const { step } = installCanvas();
      const office = vi.spyOn(officeCanvasModule, "CommGraphOfficeCanvas");
      useSettingsStore.getState().setAgentOfficeDefaultView("floor");
      await renderSeededOfficeInLoadedSession({
        ...DEFAULT_COMM_GRAPH_VIEW,
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
        officeCameraView: null,
      });
      setOfficeCanvasSize(OFFICE_CANVAS);
      setIntersecting(true);
      caughtUp();
      step();

      act(() =>
        useSettingsStore.getState().setAgentOfficeDefaultView("building"),
      );
      setOfficeCanvasSize(OFFICE_CANVAS);
      setIntersecting(true);
      step();

      // The pan that follows the reset - the moment `owed` has to have let
      // go by, or this camera stays neutral forever no matter where the
      // person pans to.
      fireEvent.wheel(screen.getByTestId("comm-graph-office-canvas"), {
        deltaX: 20,
        deltaY: 30,
      });
      step();
      await advanceLegendListTime(180);

      const handedCamera = lastCanvasCamera(office);
      if (handedCamera === null) {
        throw new Error("the office canvas never rendered with a view prop");
      }
      const storedOfficeCamera = storedView()?.officeCamera ?? null;
      if (storedOfficeCamera === null) {
        throw new Error("no stored office camera");
      }
      // The comparison below only means something if the store actually
      // moved off neutral - otherwise a wheel that silently became a no-op
      // would still pass, since a neutral `handedCamera` and a neutral
      // `stored` agree trivially. This is what stops that from happening
      // unnoticed; it doesn't pin exact coordinates, same reasoning as case 1.
      expect(storedOfficeCamera).not.toMatchObject({ x: 0, y: 0, zoom: 1 });
      expect(handedCamera).toMatchObject({
        x: storedOfficeCamera.x,
        y: storedOfficeCamera.y,
        zoom: storedOfficeCamera.zoom,
      });
    });
  });

  describe("graph camera untouched by an office default change (fixup 2, R3)", () => {
    it("leaves the active graph camera alone, and Office resumes framing neutral once it is active again", async () => {
      // The camera split restructures exactly what this case is about, so the claim is
      // re-read rather than merely re-pointed at new fields.
      //
      // Before the split: the graph's pan survived a default change made while
      // Graph was active (R3's own claim), and switching back to Office then
      // RESET the shared viewport - which is what kept the office from
      // inheriting the graph's numbers as if they were an office camera.
      //
      // After it: a mode switch resets nothing at all, in either direction
      // (that reset is precisely what N10 cost the office camera). The
      // graph's pan surviving the default change is UNCHANGED - it is still
      // the graph's alone, and a Settings change under Graph still can't
      // touch it. What differs is the second half: Office does not "resume
      // framing neutral" because a switch reset it - it never had anything
      // else to frame. `officeCamera` is a field of its own that this
      // sequence never touches, so the projection (`officeCamera ??
      // NEUTRAL_CAMERA`) still hands the office a neutral camera regardless
      // of where the graph's x/y/zoom sit. Read off what the office canvas
      // is actually HANDED - the raw stored view no longer speaks for the
      // office at all once Graph has moved its own fields.
      const officeSpy = vi.spyOn(officeCanvasModule, "CommGraphOfficeCanvas");
      useSettingsStore.getState().setAgentOfficeDefaultView("floor");
      await renderSeededOffice({
        ...DEFAULT_COMM_GRAPH_VIEW,
        mode: "graph",
        officeCameraView: null,
      });
      act(() => {
        useEpicCanvasStore
          .getState()
          .updateCommGraphTileCameraInTab(
            AUTO_TAB_ID,
            commGraphTileId(EPIC_ID),
            { x: 155, y: 266, zoom: 2 },
          );
      });

      // The default moves while GRAPH is the active mode - the office has no
      // canvas mounted to reset, and the record disagreeing afterwards must
      // not spill onto the graph's own camera.
      act(() =>
        useSettingsStore.getState().setAgentOfficeDefaultView("building"),
      );

      expect(storedView()).toMatchObject({
        mode: "graph",
        x: 155,
        y: 266,
        zoom: 2,
        officeCamera: null,
        officeCameraView: null,
      });

      // Switching back to Office is NOT a camera event any more - the
      // graph's pan survives the switch untouched, in either field.
      fireEvent.click(screen.getByTestId("comm-graph-mode-office"));

      expect(storedView()).toMatchObject({
        mode: "office",
        x: 155,
        y: 266,
        zoom: 2,
        officeCamera: null,
        officeCameraView: null,
      });
      // The office still resumes framing NEUTRAL - not because anything
      // reset just now, but because `officeCamera` was never anything else,
      // and the projection reads that field alone, never the graph's.
      const camera = lastCanvasCamera(officeSpy);
      if (camera === null) {
        throw new Error("no camera prop was passed to the Office canvas");
      }
      expect(camera).toMatchObject({ x: 0, y: 0, zoom: 1 });
    });

    /**
     * FAILS AGAINST THE CURRENT TREE, unmodified - not a mutation-only
     * probe. `officeViewForCanvas`'s `mode !== "office"` gate (the one the
     * coordinator asked this case to guard) is not the thing that trips it:
     * that gate is intact and does its job for the render-time `view` prop.
     * A SEPARATE effect - "THE CAMERA IS ABOUT A VIEW" in
     * `comm-graph-tile.tsx` (the `resolvedViewId`/`officeCameraView`
     * mismatch writer just above the Auto effect) - has no such gate. It
     * compares `node.view.officeCameraView` against `resolvedViewId`
     * unconditionally, and `resolvedViewId` is computed independent of
     * `node.view.mode` - so a stale office record mismatching the CURRENT
     * office default fires this effect and overwrites the GRAPH's own
     * camera with `NEUTRAL_CAMERA` even while Graph is the active mode and
     * the office canvas is not even mounted. Reported to the coordinator
     * rather than adjusted here - this exact scenario should fail today,
     * and the actual failure is:
     *   expected { x: 0, y: 0, zoom: 1, ... } to match object
     *   { x: 155, y: 266, zoom: 2 }
     */
    it("hands the Graph canvas its own stored camera untouched, even when the office record is stale", async () => {
      const canvasSpy = vi.spyOn(commGraphCanvasModule, "CommGraphCanvas");
      useSettingsStore.getState().setAgentOfficeDefaultView("building");
      await renderSeededOffice({
        ...DEFAULT_COMM_GRAPH_VIEW,
        mode: "graph",
        x: 155,
        y: 266,
        zoom: 2,
        // Stale: framed under Floor while Office (unseen, since Graph is
        // active) now resolves to Building via the changed default.
        officeCameraView: "floor",
      });

      // Reading what the CANVAS was given, not the store - the store is
      // untouched in the R3 scenario either way, so asserting
      // `storedView()` there is the right read; here it is NOT untouched,
      // which is exactly the finding above.
      const camera = lastCanvasCamera(canvasSpy);
      if (camera === null) {
        throw new Error("no camera prop was passed to the Graph canvas");
      }
      expect(camera).toMatchObject({ x: 155, y: 266, zoom: 2 });
    });
  });

  describe("each renderer owns its camera, so a Graph detour cannot lose the office's framing (fixup 11, D68, N10)", () => {
    it("mounts the office back on its saved camera after a Graph detour that moved the graph's own camera", async () => {
      // THE HEADLINE. The live re-run's N10: zoom into the office, switch to
      // Graph, switch back, and before the split the office returned at its
      // auto-fit rather than where it was left - because the one shared
      // camera was reset on every mode switch. Reproduced here end to end:
      // an office camera change, a detour through Graph that moves the
      // GRAPH's own camera, and back - the office must mount on the camera
      // it had, untouched by anything the graph did while it was away.
      const office = vi.spyOn(officeCanvasModule, "CommGraphOfficeCanvas");
      await reachFloor();

      // The office camera change.
      act(() => {
        useEpicCanvasStore
          .getState()
          .updateCommGraphTileOfficeCameraInTab(
            AUTO_TAB_ID,
            commGraphTileId(EPIC_ID),
            { x: 55, y: 66, zoom: 3 },
            "floor",
          );
      });
      expect(storedView()?.officeCamera).toEqual({ x: 55, y: 66, zoom: 3 });

      // The detour.
      await act(async () => {
        fireEvent.click(screen.getByTestId("comm-graph-mode-graph"));
        await Promise.resolve();
      });
      expect(storedView()?.mode).toBe("graph");

      // A graph move-end camera write DURING the detour - exactly what a
      // debounced pan on the Graph canvas does.
      act(() => {
        useEpicCanvasStore
          .getState()
          .updateCommGraphTileCameraInTab(
            AUTO_TAB_ID,
            commGraphTileId(EPIC_ID),
            { x: 900, y: -400, zoom: 1.5 },
          );
      });

      // Back to Office. Before the split this reset the shared camera to neutral;
      // now nothing resets on a mode switch in either direction, so the
      // office's saved camera is exactly where the first write left it -
      // the graph's pan during the detour never had anywhere to reach it.
      await act(async () => {
        fireEvent.click(screen.getByTestId("comm-graph-mode-office"));
        await Promise.resolve();
      });

      expect(storedView()).toMatchObject({
        mode: "office",
        officeCamera: { x: 55, y: 66, zoom: 3 },
        // The graph's own camera also survived the round trip, untouched by
        // the office's return - each renderer really does own its own.
        x: 900,
        y: -400,
        zoom: 1.5,
      });
      // THE ACTUAL CLAIM: the office canvas mounts framing the SAVED camera,
      // not the auto-fit N10 saw and not the graph's numbers either.
      const camera = lastCanvasCamera(office);
      if (camera === null) {
        throw new Error("no camera prop was passed to the Office canvas");
      }
      expect(camera).toMatchObject({ x: 55, y: 66, zoom: 3 });
    });

    it("a mode switch leaves the graph's camera exactly where it was, in either direction", async () => {
      // Red before the split: `handleModeChange` reset the shared viewport to
      // neutral on every switch, so the graph's own pan never survived one
      // either. Now the mode is the only thing a switch touches.
      const graphCanvas = vi.spyOn(commGraphCanvasModule, "CommGraphCanvas");
      await renderSeededOffice({
        ...DEFAULT_COMM_GRAPH_VIEW,
        mode: "graph",
        x: 300,
        y: -150,
        zoom: 1.75,
      });
      expect(storedView()).toMatchObject({
        mode: "graph",
        x: 300,
        y: -150,
        zoom: 1.75,
      });

      fireEvent.click(screen.getByTestId("comm-graph-mode-office"));
      expect(storedView()).toMatchObject({
        mode: "office",
        x: 300,
        y: -150,
        zoom: 1.75,
      });

      fireEvent.click(screen.getByTestId("comm-graph-mode-graph"));
      expect(storedView()).toMatchObject({
        mode: "graph",
        x: 300,
        y: -150,
        zoom: 1.75,
      });
      const camera = lastCanvasCamera(graphCanvas);
      if (camera === null) {
        throw new Error("no camera prop was passed to the Graph canvas");
      }
      expect(camera).toMatchObject({ x: 300, y: -150, zoom: 1.75 });
    });
  });

  describe("flushing a pending office framing across a mode switch (Codex 4011701267)", () => {
    it("folds a pending, still-debounced office pan into the same write that flips the mode, instead of losing it when the canvas unmounts", async () => {
      // The office camera persist is debounced 150ms; a wheel right before
      // switching to Graph is still PENDING when the switch unmounts the
      // office canvas, and that unmount cancels the timer - correct for a
      // view-pick remount, wrong here, since the split promises a mode switch
      // keeps each renderer's camera. No `await`/timer advance between the
      // wheel and the click: the claim is about catching the write BEFORE
      // the debounce has any chance to fire on its own.
      await reachFloor();
      expect(storedView()?.officeCamera).toBeNull();

      fireEvent.wheel(screen.getByTestId("comm-graph-office-canvas"), {
        deltaX: 80,
        deltaY: 90,
      });
      await act(async () => {
        fireEvent.click(screen.getByTestId("comm-graph-mode-graph"));
        await Promise.resolve();
      });

      expect(storedView()?.mode).toBe("graph");
      // RED pre-fix: `officeCamera` stays `null` - the pending pan never
      // reaches the store, dropped along with the cancelled timer.
      expect(storedView()?.officeCamera).not.toBeNull();
      expect(storedView()?.officeCameraView).toBe("floor");
    });

    it("still drops a pending pan when a genuine VIEW PICK remounts the canvas within the debounce window (guard - unaffected by the mode-switch flush)", async () => {
      // Codex's fix folds the pending framing in ONLY on a mode switch;
      // `onRegisterFlush` is never consulted by a view pick, so this
      // pre-existing drop (a pan on the OLD view has no business landing on
      // the new one) must survive untouched.
      await reachFloor();

      fireEvent.wheel(screen.getByTestId("comm-graph-office-canvas"), {
        deltaX: 80,
        deltaY: 90,
      });
      await pickView("building");

      expect(storedView()?.officeView).toBe("building");
      expect(storedView()?.officeCameraView).toBe("building");
      expect(storedView()?.officeCamera).toBeNull();
    });
  });

  describe("a mode switch releases the camera witness it was never meant to satisfy (fixup 12)", () => {
    // FINDING A. `nextArmedOn` releases the witness once TWO things are both
    // true: some writer has replaced the stored view object, AND the record
    // already names the arriving view. A mode switch satisfies the first
    // half for free (`handleModeChange` writes `{ ...node.view, mode }`, a
    // NEW object) and, whenever the record already happened to name the
    // view the default just moved TO, the second half is satisfied too -
    // with no office writer having framed anything. The module's own
    // comment says this must not happen: the witness has to survive any
    // write that is not itself the office's camera settling.
    //
    // Every case below seeds the same tile: GRAPH mode (the mode switch
    // that matters is the one still ahead), `officeView: null` (a followed
    // default, nothing pinned), a camera that has never addressed
    // "building" at all (`{ x: -10000, y: -20000, zoom: 4 }`), and - the
    // detail that makes this the Graph-mode variant of the finding -
    // `officeCameraView: "building"` ALREADY on the record, for reasons
    // that have nothing to do with the move about to happen (the tile
    // could have been saved under a Settings default of Building long
    // before this move ever happened).
    function seededTile(): CommGraphTileViewState {
      return {
        ...DEFAULT_COMM_GRAPH_VIEW,
        mode: "graph",
        officeView: null,
        officeCameraView: "building",
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
      };
    }

    it("keeps the witness armed through a mode switch when the record already names the arriving view", async () => {
      useSettingsStore.getState().setAgentOfficeDefaultView("floor");
      await renderSeededOffice(seededTile());
      expect(storedView()?.mode).toBe("graph");

      // THE ARMING MOVE: the default moves floor -> building while Graph is
      // still up. Both reset effects return early outside office mode, so
      // this writes NOTHING to the store - the only trace it leaves is the
      // witness, which arms on the stored view object as it stands right
      // now (`officeCameraView: "building"` already, camera still the stale
      // one seeded above).
      act(() =>
        useSettingsStore.getState().setAgentOfficeDefaultView("building"),
      );

      const office = vi.spyOn(officeCanvasModule, "CommGraphOfficeCanvas");
      // THE RELEASING WRITE: a plain mode switch. `handleModeChange` writes
      // a new view object carrying the SAME `officeCameraView: "building"` it
      // already had - which is exactly the pre-existing match the release
      // predicate mistakes for a writer that has just spoken FOR "building".
      await act(async () => {
        fireEvent.click(screen.getByTestId("comm-graph-mode-office"));
        await Promise.resolve();
      });

      // ASSERTION 1: the office runtime has to be BUILT neutral. A released
      // witness hands the canvas the stale `{-10000, -20000, 4}` on its
      // very first render - the camera never had anything to do with
      // Building, and `createOfficeRuntime` only ever reads this once.
      expect(lastCanvasCamera(office)).toMatchObject({ x: 0, y: 0, zoom: 1 });

      await act(async () => {
        await Promise.resolve();
      });

      // ASSERTION 2: THE STORE IS SETTLED TOO. Reset effect 1 declines to
      // fire because the record already names "building" - so today the
      // projection would be neutral (once assertion 1 holds) while the
      // STORE keeps the stale camera, and a reload before the office
      // happens to pan hands it straight back with the record still
      // vouching for it.
      expect(storedView()).toMatchObject({
        officeCamera: null,
        officeCameraView: "building",
      });
    });

    it("keeps the witness armed through an ordinary Graph write - a write on its own can be about something else", async () => {
      // THE VARIANT the design comment names explicitly: "a write on its
      // own can be about something else (a Graph pan while the move waits
      // for the office to come back)". A camera pan through the Graph's
      // own writer touches only `x`/`y`/`zoom` - fields the office does not
      // read - and must not be read as a writer having spoken FOR the
      // arriving office view, any more than the mode switch above should
      // have been.
      useSettingsStore.getState().setAgentOfficeDefaultView("floor");
      await renderSeededOffice(seededTile());
      expect(storedView()?.mode).toBe("graph");

      act(() =>
        useSettingsStore.getState().setAgentOfficeDefaultView("building"),
      );

      // THE GRAPH PAN, between the arming move and the mode switch.
      act(() => {
        useEpicCanvasStore
          .getState()
          .updateCommGraphTileCameraInTab(
            AUTO_TAB_ID,
            commGraphTileId(EPIC_ID),
            { x: 900, y: -400, zoom: 1.5 },
          );
      });
      expect(storedView()).toMatchObject({
        mode: "graph",
        x: 900,
        y: -400,
        zoom: 1.5,
      });

      const office = vi.spyOn(officeCanvasModule, "CommGraphOfficeCanvas");
      await act(async () => {
        fireEvent.click(screen.getByTestId("comm-graph-mode-office"));
        await Promise.resolve();
      });

      // Same two assertions as the headline case...
      expect(lastCanvasCamera(office)).toMatchObject({ x: 0, y: 0, zoom: 1 });

      await act(async () => {
        await Promise.resolve();
      });

      expect(storedView()).toMatchObject({
        officeCamera: null,
        officeCameraView: "building",
        // ...plus the Graph's own camera has to have survived the whole
        // detour untouched - it is a different field entirely now,
        // and the office's own settling write touches only `officeCamera`
        // / `officeCameraView`.
        x: 900,
        y: -400,
        zoom: 1.5,
      });
    });

    it("a mode switch with no default move keeps the office camera exactly (N10 guard - what D68 exists for)", async () => {
      // THE GUARD. No Settings default move happens anywhere in this case:
      // the resolved view is already "building" when the tile mounts and
      // stays "building" throughout, so the witness never arms in the first
      // place - there is nothing here for the fix above to release
      // wrongly, or to hold rightly. This is exactly the case that added a
      // per-renderer camera to protect (a mode switch is not a camera
      // event), and the fix for the finding above must leave it alone:
      // expected GREEN both before this change and after it.
      useSettingsStore.getState().setAgentOfficeDefaultView("building");
      await renderSeededOffice(seededTile());
      expect(storedView()?.mode).toBe("graph");

      const office = vi.spyOn(officeCanvasModule, "CommGraphOfficeCanvas");
      await act(async () => {
        fireEvent.click(screen.getByTestId("comm-graph-mode-office"));
        await Promise.resolve();
      });

      expect(lastCanvasCamera(office)).toMatchObject({
        x: -10000,
        y: -20000,
        zoom: 4,
      });

      await act(async () => {
        await Promise.resolve();
      });

      expect(storedView()).toMatchObject({
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
        officeCameraView: "building",
      });
    });
  });

  describe("an explicit pick sees nothing left to preserve once the default resolves to something concrete (fixup 12, pick-arm timing)", () => {
    // The pick sibling has its own preservation arm: `next ===
    // resolvedViewId ? node.view.officeCamera : null`. To exercise it with a
    // witnessed move actually held, `resolvedViewId` has to stay CONCRETE
    // the whole time (there is no unresolved state left to route through
    // now that every choice is a real view), so this arms the witness on
    // building -> campus, both concrete.
    //
    // The reason this is expected to come back GREEN rather than red:
    // whenever `resolvedViewId` is concrete, the record/witness reset
    // effect is never blocked, and it carries NO
    // mode gate either. So it retires the stale camera and releases the
    // witness the moment the default move resolves, whether Graph or
    // Office is on screen, well before any pick could ever see an armed
    // witness sitting over a non-null camera. The pick arm is unreachable
    // by TIMING here - the other effect always wins the race - not because
    // the arm itself knows to decline a witnessed camera.
    it("an explicit pick of the already-resolved view finds nothing left to preserve (pick sibling) - green by timing, not by rule", async () => {
      useSettingsStore.getState().setAgentOfficeDefaultView("building");
      await renderSeededOffice({
        ...DEFAULT_COMM_GRAPH_VIEW,
        mode: "graph",
        officeView: null,
        officeCameraView: "building",
        officeCamera: { x: -10000, y: -20000, zoom: 4 },
      });
      expect(storedView()?.mode).toBe("graph");

      act(() =>
        useSettingsStore.getState().setAgentOfficeDefaultView("campus"),
      );

      // Confirms the timing claim above before doing anything else: the
      // camera is already retired, WHILE GRAPH IS STILL UP, with no mode
      // switch and no pick in sight yet.
      expect(storedView()).toMatchObject({
        mode: "graph",
        officeCamera: null,
        officeCameraView: "campus",
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId("comm-graph-mode-office"));
        await Promise.resolve();
      });

      // An explicit pick of "campus" - the view already resolved and
      // already showing - exercises the pick sibling's own keep arm.
      chooseView("campus");

      // GREEN: there was never a non-null camera left for this arm to
      // preserve by the time it could run.
      expect(storedView()).toMatchObject({
        officeView: "campus",
        officeCameraView: "campus",
        officeCamera: null,
      });
    });
  });

  describe("an office planned before the feed is in", () => {
    it("plans a restored Building before replay is ready, and names its sender once replay brings the message", async () => {
      const sync = vi.spyOn(OfficeScene.prototype, "sync");
      const plan = vi.spyOn(OFFICE_VIEWS.building, "plan");
      await renderSeededOffice({
        ...DEFAULT_COMM_GRAPH_VIEW,
        officeView: "building",
      });
      setOfficeCanvasSize(OFFICE_CANVAS);
      setIntersecting(true);
      // Measurement and eligibility alone are enough for an explicit view: the
      // feed is no input to whether it plans.
      expect(plan).toHaveBeenCalled();

      const event: CommGraphEvent = {
        id: 1,
        timestamp: 10,
        hostId: HOST_A,
        kind: "a2a_message",
        senderAgentId: ARCHIVED_CHAT_ID,
        receiverAgentId: CHAT_ID,
        responseId: "request-cold-review",
        inReplyTo: null,
        expectReply: true,
        messageText: "Review",
        noticeReason: null,
        originKind: null,
        originChatId: null,
        originRefId: null,
        peerEpicId: null,
      };
      act(() => {
        openedByHost.get(HOST_A)?.onSnapshot([event], 1);
        openedByHost.get(HOST_B)?.onSnapshot([], null);
      });

      // WAIT for the sync that carries the replayed status, rather than
      // reading whatever the last one happened to be. The snapshot lands,
      // the tile re-renders, the probe re-reports and only then does the
      // scene sync - several commits, and under a loaded cross-file run the
      // read can otherwise land on the sync from before the event.
      await waitFor(() => {
        expect(
          sync.mock.calls.at(-1)?.[0].statusById.get(ARCHIVED_CHAT_ID),
        ).toBe("awaiting");
      });
      const last = sync.mock.calls.at(-1)?.[0];
      if (last === undefined) throw new Error("scene never synced");
      expect(last.statusById.get(ARCHIVED_CHAT_ID)).toBe("awaiting");
      expect(last.partition.members.get(ARCHIVED_CHAT_ID)?.named).toBe(true);
    });
  });

  describe("the plan the settled feed owes", () => {
    /**
     * The floor an explicit view draws while the feed is behind is planned
     * before any message names anybody, so the sender's desk does not exist
     * yet. The agent set does not change when the message arrives, and a status
     * flip alone never re-plans: the name is what owes the plan.
     *
     * Read off the planner's own calls: the last plan the view was asked for is
     * the plan the canvas is drawing.
     */
    it("re-plans the rendered floor from the settled partition, so the woken agent's seat is the desk a settled plan gives it", async () => {
      const sync = vi.spyOn(OfficeScene.prototype, "sync");
      const planned: Array<{
        readonly input: OfficePlanInput;
        readonly layout: OfficeLayout;
      }> = [];
      const plan = vi
        .spyOn(OFFICE_VIEWS.building, "plan")
        .mockImplementation((input) => {
          const layout = BUILDING_PLAN(input);
          planned.push({ input, layout });
          return layout;
        });
      await renderSeededOffice({
        ...DEFAULT_COMM_GRAPH_VIEW,
        officeView: "building",
      });
      setOfficeCanvasSize(OFFICE_CANVAS);
      setIntersecting(true);
      // The draft: drawn, and drawn from a feed that has told nobody
      // anything yet.
      expect(plan).toHaveBeenCalled();
      const draft = planned.at(-1);
      if (draft === undefined) throw new Error("nothing was planned");
      expect(draft.input.previous).toBeNull();

      const event: CommGraphEvent = {
        id: 1,
        timestamp: 10,
        hostId: HOST_A,
        kind: "a2a_message",
        senderAgentId: ARCHIVED_CHAT_ID,
        receiverAgentId: CHAT_ID,
        responseId: "request-settle-probe",
        inReplyTo: null,
        expectReply: true,
        messageText: "Review",
        noticeReason: null,
        originKind: null,
        originChatId: null,
        originRefId: null,
        peerEpicId: null,
      };
      act(() => {
        openedByHost.get(HOST_A)?.onSnapshot([event], 1);
        openedByHost.get(HOST_B)?.onSnapshot([], null);
      });

      // The same wait the case above takes, and for the same reason: the
      // snapshot lands, the tile re-renders, the probe re-reports, and only
      // then does the scene sync.
      await waitFor(() => {
        expect(
          sync.mock.calls.at(-1)?.[0].statusById.get(ARCHIVED_CHAT_ID),
        ).toBe("awaiting");
      });
      const last = sync.mock.calls.at(-1)?.[0];
      if (last === undefined) throw new Error("scene never synced");
      // NO SECOND WAIT for a plan. The settle is reported by the very sync
      // whose argument the wait above just read, and a sync plans inside
      // itself - so the last plan is already the settled one if there is
      // going to be one at all. Waiting for a second plan would turn the
      // defect into a five-second timeout instead of the one-line
      // disagreement it is.
      const rendered = planned.at(-1);
      if (rendered === undefined) throw new Error("nothing was planned");

      // The floor a scene that had waited for the feed would have drawn.
      const settledPlan = BUILDING_PLAN({
        agents: last.agents,
        partition: last.partition,
        occupancy: new Map<string, string>(),
        needsCapacity: [],
        placesHad: new Map(),
        atWork: new Set(),
        activityById: last.activityById,
        viewport: last.viewport,
        previous: null,
        draft: null,
      });
      expect(rendered.layout.desks.get(ARCHIVED_CHAT_ID)?.kind).toBe(
        settledPlan.desks.get(ARCHIVED_CHAT_ID)?.kind,
      );
      expect(rendered.layout.desks.get(ARCHIVED_CHAT_ID)?.kind).toBe("desk");
      // The rendered floor was planned from the population that names the
      // sender.
      expect(
        rendered.input.partition.members.get(ARCHIVED_CHAT_ID)?.named,
      ).toBe(true);
    });
  });

  it("hands the canvas the picture at the cursor, and every agent of the task", async () => {
    const WORKER_ID = "chat-worker";
    harness.teardown();
    harness.install(
      {
        ...SEED,
        chats: [
          ...SEED.chats,
          {
            ...listedChatRecord({
              chatId: WORKER_ID,
              title: "Worker",
              parentChatId: CHAT_ID,
              ownerUserId: PROFILE.userId,
              originHostId: HOST_A,
              docResident: true,
            }),
            chatKind: "agent",
          },
        ],
      },
      "owner",
    );
    // A jump is offered only towards a host that is up to date.
    const listed = hostDirectoryMock.findById;
    vi.spyOn(hostDirectoryMock, "findById").mockImplementation((hostId) => ({
      ...listed(hostId),
      version: "999.0.0",
    }));
    const office = vi.spyOn(officeCanvasModule, "CommGraphOfficeCanvas");
    await renderSeededOffice(DEFAULT_COMM_GRAPH_VIEW);
    // The worker talks once, before anything the picture reaches back to.
    const events = Array.from(
      { length: 2_300 },
      (_unused, index): CommGraphEvent => ({
        id: index + 1,
        timestamp: (index + 1) * 10,
        hostId: HOST_A,
        kind: "a2a_message",
        senderAgentId: index === 0 ? WORKER_ID : ARCHIVED_CHAT_ID,
        receiverAgentId: CHAT_ID,
        responseId: null,
        inReplyTo: null,
        expectReply: false,
        messageText: "hi",
        noticeReason: null,
        originKind: null,
        originChatId: null,
        originRefId: null,
        peerEpicId: null,
      }),
    );
    act(() => {
      openedByHost.get(HOST_A)?.onSnapshot(events, events.length);
    });

    const delivered = office.mock.calls.at(-1)?.[0].asOfEvents.at(2_150);
    if (delivered === undefined) throw new Error("the rows never arrived");

    act(() => {
      useCommGraphTimelineStore
        .getState()
        .setCursor(EPIC_ID, commGraphCursorForEvent(delivered));
    });

    const props = office.mock.calls.at(-1)?.[0];
    if (props === undefined) throw new Error("the office never rendered");
    expect(props.asOfEvents).toHaveLength(2_151);
    expect(props.events).toHaveLength(2_000);
    expect(props.placedEvents).toHaveLength(2_149);
    expect(props.epicAgents.map((agent) => agent.id)).toContain(WORKER_ID);
    expect(props.agents.map((agent) => agent.id)).not.toContain(WORKER_ID);
    // Its message can still be followed back to it.
    expect(props.canJumpToSender(events[0])).toBe(true);
  });

  it("steps from a sought position only after its pages are in", async () => {
    const headRows = Array.from({ length: 2_000 }, (_, index) =>
      numberedMessage(index + 100),
    ).map((event) => ({
      ...event,
      eventId: "head-" + String(event.id),
      ingestVersion: event.id,
      environmentId: null,
      peerEnd: null,
    }));
    const last = headRows[headRows.length - 1];
    const resumeCursor = {
      eventId: last.eventId,
      ingestVersion: last.ingestVersion,
    };
    const head = { taskId: EPIC_ID, readAt: last.ingestVersion, chats: [] };
    const before = Promise.withResolvers<StretchPageAnswer>();
    const after = Promise.withResolvers<StretchPageAnswer>();
    __setCommGraphCloudPageReaderForTests((_hostId, read) => {
      if (read.cursor?.eventId === "gone")
        return read.direction === "before" ? before.promise : after.promise;
      const end =
        read.cursor === null
          ? headRows.length
          : headRows.findIndex((row) => row.eventId === read.cursor?.eventId);
      const start = Math.max(0, end - read.maxRows);
      const rows = headRows.slice(start, end);
      return Promise.resolve({
        page: {
          ...head,
          rows,
          next: { capturedAt: rows[0].timestamp, eventId: rows[0].eventId },
        },
        resumeCursor,
      });
    });
    await renderSeededOffice(DEFAULT_COMM_GRAPH_VIEW);
    const sought = { timestamp: 20, hostId: HOST_A, id: 99, eventId: "gone" };
    act(() => {
      useCommGraphTimelineStore.getState().setCursor(EPIC_ID, sought);
    });

    fireEvent.keyDown(screen.getByTestId("comm-graph-transport-track"), {
      key: "ArrowRight",
    });

    expect(readCommGraphTimelineEpicState(EPIC_ID)).toMatchObject({
      cursor: sought,
      pendingSteps: [1],
    });

    const previous = {
      ...headRows[0],
      eventId: "older",
      timestamp: 10,
      ingestVersion: 10,
    };
    const following = {
      ...headRows[0],
      eventId: "newer",
      timestamp: 30,
      ingestVersion: 30,
    };
    const followingRows = [following, ...headRows.slice(0, 499)];
    const end = followingRows[followingRows.length - 1];
    await act(() => {
      before.resolve({
        page: { ...head, rows: [previous], next: null },
        resumeCursor,
      });
      after.resolve({
        page: {
          ...head,
          rows: followingRows,
          next: { capturedAt: end.timestamp, eventId: end.eventId },
        },
        resumeCursor,
      });
      return Promise.all([before.promise, after.promise]);
    });
    expect(readCommGraphTimelineEpicState(EPIC_ID)).toMatchObject({
      cursor: { eventId: following.eventId },
      pendingSteps: [],
    });
  });

  describe("an explicit view draws while the feed is behind (fixup 8, H1)", () => {
    it("hands the canvas ready:true and lets the real Building planner run before the feed catches up", async () => {
      const office = vi.spyOn(officeCanvasModule, "CommGraphOfficeCanvas");
      const plan = vi.spyOn(OFFICE_VIEWS.building, "plan");
      await renderSeededOffice({
        ...DEFAULT_COMM_GRAPH_VIEW,
        officeView: "building",
      });
      setIntersecting(true);
      setOfficeCanvasSize(OFFICE_CANVAS);
      // Deliberately no `caughtUp()` here - this IS the H1 reproduction: the
      // local server lost its database mid-sitting and the feed never
      // caught up, and an explicit Building tile drew nothing for 25 minutes
      // while the Graph beside it drew every node from the same snapshot.
      // This is a standalone assertion on purpose, reachable only through
      // the prop the canvas was actually HANDED - a suite that only checked
      // the planner ran (below) could still be fooled by a `ready` wired to
      // something other than what changed.
      expect(lastCanvasReady(office)).toBe(true);
      // And the canvas acted on it for real: the actual Building planner ran
      // against the loaded snapshot, not merely a prop nobody consumed.
      expect(plan).toHaveBeenCalled();
    });

    it("letters a drawn office that is still behind its feed with no status line at all", async () => {
      // THE CHIP THIS USED TO PIN IS GONE, asked for by name:
      // "why do we still have this Catching up label above the zoom
      // buttons? We were supposed to remove all those labels!". The wait it
      // described is real - the floor draws from the agent list and fills in
      // who is BUSY as the feed replays - and the ruling is that it is not
      // worth a sentence of chrome over a drawing that is already on screen
      // and already settling.
      //
      // Kept as a case rather than deleted with the chip, from the state that
      // WOULD have shown it (a drawn Building tile, feed still replaying): the
      // absence is the decision, and an absence nothing asserts is an
      // invitation to put it back.
      await renderSeededOffice({
        ...DEFAULT_COMM_GRAPH_VIEW,
        officeView: "building",
      });
      setIntersecting(true);
      setOfficeCanvasSize(OFFICE_CANVAS);

      expect(
        screen.queryByTestId("comm-graph-office-catching-up-chip"),
      ).toBeNull();
      expect(screen.queryByText(/catching up/i)).toBeNull();
      // ANTI-VACUITY: the office really mounted, so "no chip" is a fact about
      // this tile and not about a render that never got there.
      expect(screen.getByTestId("comm-graph-office-zoom-in")).toBeDefined();

      // And it stays absent through the transition it used to be cleared by.
      caughtUp();
      expect(screen.queryByText(/catching up/i)).toBeNull();
    });
  });

  describe("picking a view", () => {
    it("picking the already-resolved view records the choice without moving the camera", async () => {
      // `handleOfficeViewChange` used to compare `next` against the STORED
      // `officeView`, which is null on a tile still following the Settings
      // default - so picking the view already on screen fell through to the
      // camera reset and threw the person's framing away. It now compares
      // against the RESOLVED view.
      await reachFloor();
      act(() => {
        useEpicCanvasStore
          .getState()
          .updateCommGraphTileCameraInTab(
            AUTO_TAB_ID,
            commGraphTileId(EPIC_ID),
            {
              x: 55,
              y: 66,
              zoom: 3,
            },
          );
      });

      openPicker();
      fireEvent.click(screen.getByTestId("comm-graph-office-view-floor"));

      // The pick is still recorded - that is what pins the tile against a
      // later Settings default change - but the camera survives untouched.
      expect(storedView()?.officeView).toBe("floor");
      expect(storedView()?.x).toBe(55);
      expect(storedView()?.y).toBe(66);
      expect(storedView()?.zoom).toBe(3);
    });

    it("picking a different view records the choice and resets the camera", async () => {
      // The camera under test is the office's own - seeded through
      // `updateCommGraphTileOfficeCameraInTab`, the writer that reaches
      // `officeCamera`, since the graph's writer can no longer touch it.
      await reachFloor();
      act(() => {
        useEpicCanvasStore.getState().updateCommGraphTileOfficeCameraInTab(
          AUTO_TAB_ID,
          commGraphTileId(EPIC_ID),
          {
            x: 55,
            y: 66,
            zoom: 3,
          },
          "floor",
        );
      });

      openPicker();
      fireEvent.click(screen.getByTestId("comm-graph-office-view-building"));

      expect(storedView()?.officeView).toBe("building");
      expect(storedView()?.officeCamera).toBeNull();
    });

    it("adopts every offered view with exactly one canvas, never a stale second one (F7)", async () => {
      installLegendListTestClock();
      const sync = vi.spyOn(OfficeScene.prototype, "sync");
      await reachFloor();
      let beforeId: OfficeViewChoice = "floor";
      for (const id of OFFICE_VIEW_CHOICES) {
        const beforeElement = screen.getByTestId("comm-graph-office-canvas");
        // A gesture in flight on the OLD canvas - a removed key would let its
        // pending write land on the NEW one instead of being torn down with it.
        fireEvent.wheel(beforeElement, { deltaX: 80, deltaY: 90 });

        openPicker();
        fireEvent.click(screen.getByTestId(`comm-graph-office-view-${id}`));

        if (id !== beforeId) {
          // A genuinely different view is a genuinely different canvas
          // instance - never the same DOM node with a new officeView prop.
          expect(screen.getByTestId("comm-graph-office-canvas")).not.toBe(
            beforeElement,
          );
          expect(storedView()).toMatchObject({ x: 0, y: 0, zoom: 1 });
        }

        // The old canvas's debounced wheel-pan, if it survived the remount,
        // would land here - the exact write this case exists to catch.
        await advanceLegendListTime(180);
        expect(storedView()?.officeView).toBe(id);
        if (id !== beforeId) {
          expect(storedView()).toMatchObject({ x: 0, y: 0, zoom: 1 });
        }

        setOfficeCanvasSize(OFFICE_CANVAS);
        setIntersecting(true);
        const scene = sync.mock.contexts.at(-1);
        if (!(scene instanceof OfficeScene)) throw new Error("no actual scene");
        expect(scene.layout()?.view).toBe(id);
        // ONE canvas on screen for this view - not the old one lingering
        // beside a new one that never replaced it.
        expect(
          screen.getAllByRole("img", {
            name: "Office view of the communication graph",
          }),
        ).toHaveLength(1);
        beforeId = id;
      }
    });
  });

  /**
   * ONE VIEW ALIVE PER TILE, driven through the real picker on the real keyed
   * tile: [Performance rule 1](the plan's performance artifact), whose whole
   * mechanism is that a view change is an unmount and a mount rather than a
   * scene swapped underneath a canvas that stays put.
   *
   * WHAT jsdom CAN SEE of that, and what it cannot. There is no 2D context
   * here, so the canvas's frame loop never starts and its static layer is
   * never even constructed - "one static layer" and "a sprite cache within
   * its cap" are not observable from a tile in this environment, and are
   * pinned where they are observable instead (`office-static-layer.test.ts`
   * for the layer's own budget and release, `views/__tests__/
   * office-plan-perf.measure.ts` for the sprite working set). What survives the
   * missing context is the scene: it is built and synced by an effect that
   * needs no context at all, so how many scenes a tile has, and which of them
   * are still live, is exactly answerable - and it is the half of the rule
   * that could actually regress, since the canvas holds its scene in a ref
   * keyed by EPIC id alone and it is the tile's `key` that retires it.
   */
  describe("switching views", () => {
    /** One round of the rule's own cycle. */
    const VIEW_CYCLE: ReadonlyArray<OfficeViewChoice> = [
      "building",
      "campus",
      "floor",
    ];
    const SWITCH_ROUNDS = 10;

    /**
     * Picks a view and hands the canvas that replaces the old one what it
     * needs to be alive: a remount starts with no intersection state and no
     * measured box of its own.
     */

    /** The distinct scene instances a spy has seen sync. */
    function scenesSeen(spy: MockInstance<OfficeScene["sync"]>): number {
      return new Set(spy.mock.contexts).size;
    }

    it("reaches every offered view, and the picker says which one it is on", async () => {
      await reachFloor();

      for (const viewId of OFFICE_VIEW_CHOICES) {
        await pickView(viewId);

        expect(storedView()?.officeView).toBe(viewId);
        // The trigger is the surface's own answer to "which office is this",
        // and a view registered tomorrow has to be reachable through it.
        expect(
          screen.getByTestId("comm-graph-office-view-picker").textContent,
        ).toContain(OFFICE_VIEWS[viewId].label);
        expect(screen.getAllByTestId("comm-graph-office-canvas")).toHaveLength(
          1,
        );
      }
    });

    it("builds one scene per real change and none for a pick that changes nothing", async () => {
      const syncSpy = vi.spyOn(OfficeScene.prototype, "sync");
      await reachFloor();
      expect(scenesSeen(syncSpy)).toBe(1);

      // Floor is already on screen (the app's default); pinning it writes
      // the choice without changing the view, so the canvas's key does not
      // move and the scene in hand is the one that stays.
      await pickView("floor");
      expect(scenesSeen(syncSpy)).toBe(1);

      await pickView("building");

      // A different view is a different office: a new canvas, and with it a
      // new scene, rather than the Floor's scene handed a Building layout.
      expect(scenesSeen(syncSpy)).toBe(2);
    });

    it("leaves exactly one scene alive after ten Floor, Building, Campus rounds", async () => {
      await reachFloor();
      const built = vi.spyOn(OfficeScene.prototype, "sync");
      for (let round = 0; round < SWITCH_ROUNDS; round += 1) {
        for (const viewId of VIEW_CYCLE) {
          await pickView(viewId);
        }
      }

      // Every switch was real, so every switch built its own scene: a tile
      // that reused one canvas across the picks would show ONE here, which is
      // the regression this cycle exists to catch. The Floor's scene from
      // before the spy went in is not among them - the first pick retires it
      // without it ever syncing again, which is itself the rule working.
      expect(scenesSeen(built)).toBe(SWITCH_ROUNDS * VIEW_CYCLE.length);
      expect(screen.getAllByTestId("comm-graph-office-canvas")).toHaveLength(1);
      expect(storedView()?.officeView).toBe("floor");

      // And every one of them but the last is GONE, rather than merely
      // unreferenced by the canvas that replaced it: a scene left behind by a
      // leaked mount would still be listening, and would sync along with the
      // live one the moment the tile came back into view. Cleared rather than
      // re-spied: `vi.spyOn` hands back the spy already on the method, so a
      // second one would carry the first one's thirty contexts with it.
      built.mockClear();
      setIntersecting(false);
      setIntersecting(true);
      await act(async () => {
        await Promise.resolve();
      });

      expect(scenesSeen(built)).toBe(1);
    });
  });

  /**
   * THE DEV BENCH. A thousand agents is the scale every number in the plan is
   * quoted at and the one nobody has an epic for, so the acceptance pass opens
   * `?officeBench=<n>` instead - and what makes those numbers mean anything is
   * that the bench enters through the tile's ORDINARY input path, upstream of
   * the projection, the partition and the plan.
   */
  describe("the dev bench", () => {
    function benchAt(search: string): () => void {
      const original = `${window.location.pathname}${window.location.search}`;
      window.history.replaceState({}, "", search);
      return () => {
        window.history.replaceState({}, "", original);
      };
    }

    it("draws an office for an epic with no agents in it at all", async () => {
      // The whole point of the bench: no epic, no host, no chats - and a floor
      // with a thousand desks on it if you ask for one.
      harness.teardown();
      harness.install(EMPTY_SEED, "owner");
      const restore = benchAt("?officeBench=12");
      try {
        await renderOfficeTile();
        await waitFor(() => {
          expect(screen.getByTestId("comm-graph-office-canvas")).toBeDefined();
        });
        setIntersecting(true);
        setOfficeCanvasSize(OFFICE_CANVAS);
        await act(async () => {
          await Promise.resolve();
        });

        expect(screen.queryByTestId("comm-graph-empty")).toBeNull();
        // The accessible list is one entry per agent the floor is showing, so
        // it is the bench's population as the office actually received it.
        expect(screen.getAllByTestId(/^comm-graph-office-agent-/)).toHaveLength(
          12,
        );
      } finally {
        restore();
      }
    });

    it("dresses a benched office in the fixture's own statuses", async () => {
      // THE MOVING BENCH. Everything the canvas derives a status from is keyed
      // by agents that exist on a host, so a synthetic population reads as a
      // floor of idle agents - and a still office cannot answer a p95 frame
      // time or a long-task profile. Read off the SCENE's input, because that
      // is where the branch has to land: statuses reach nothing else.
      //
      // On the SEEDED epic, which is how a bench is actually opened: a real
      // epic with the parameter added to its address. An empty document never
      // opens a subscription, so its inputs never settle and its office never
      // syncs a scene to read.
      const restore = benchAt("?officeBench=12");
      const synced = vi.spyOn(OfficeScene.prototype, "sync");
      try {
        await reachFloor();
        // Pinning the view already resolved (the app's default) is what puts
        // a scene in hand here: it writes the choice without moving the
        // canvas's key, and the scene syncs on the input that follows. The
        // same step the switch cases above take for the same reason.
        await pickView("floor");

        await waitFor(() => {
          expect(synced.mock.calls.length).toBeGreaterThan(0);
        });
        const fixture = makeTestEpic("triage", 12, OFFICE_BENCH_SEED);
        const input = synced.mock.calls[synced.mock.calls.length - 1][0];
        expect([...input.statusById]).toEqual([...fixture.statusById]);
        // Anti-vacuity: an empty map is what the epic's own derivation gives a
        // population it has never heard of, which is the bug this case is for.
        expect(input.statusById.size).toBeGreaterThan(0);
      } finally {
        synced.mockRestore();
        restore();
      }
    });

    it("advances a scripted bench onto the scene through the timer, not a pinned hook", async () => {
      // GAP B: every bench case consumes maps or step numbers, so
      // `useOfficeBenchScriptStep` stuck at 0 escapes all of them. This
      // reads the map the SCENE received after the real timeout, on the
      // tile that actually draws a benched office.
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      const restore = benchAt("?officeBench=40&officeBenchScript=outbreak");
      const synced = vi.spyOn(OfficeScene.prototype, "sync");
      try {
        await reachFloor();
        await pickView("floor");
        await waitFor(() => {
          expect(synced.mock.calls.length).toBeGreaterThan(0);
        });
        const request = parseOfficeBenchSearch(window.location.search);
        if (request === null) {
          throw new Error("expected a scripted bench in the URL");
        }
        const bench = officeBench(request);
        const crashers: string[] = [];
        for (const [id, status] of bench.steps[1]) {
          if (status === "failure") crashers.push(id);
        }
        expect(crashers.length).toBeGreaterThan(0);
        const crasherHost = bench.agents.find(
          (agent) => agent.id === crashers[0],
        )?.hostId;
        const resting = statusMapOfSync(synced);
        // PRECONDITION, not the red: at triage/40 the fixture happens to
        // put no `failure` on this host, so this loop is green at base.
        // The red is the timer advancing the scene onto step 1 below.
        for (const agent of bench.agents) {
          if (agent.hostId !== crasherHost) continue;
          expect(resting.get(agent.id)).not.toBe("failure");
        }

        await act(async () => {
          vi.advanceTimersByTime(OFFICE_BENCH_SCRIPT_STEP_MS);
          await Promise.resolve();
        });
        await waitFor(() => {
          const after = statusMapOfSync(synced);
          expect(after.get(crashers[0])).toBe("failure");
        });
        const after = statusMapOfSync(synced);
        for (const id of crashers) {
          expect(after.get(id)).toBe("failure");
        }
      } finally {
        vi.useRealTimers();
        synced.mockRestore();
        restore();
      }
    });

    it("leaves the epic's own agents alone when nothing asks for a bench", async () => {
      // The gate is the URL and nothing else: the fixture's four agents are
      // what this tile draws on every other case in this file. Waited for the
      // same way the rest of the suite waits - the epic's agents arrive from
      // the projection a tick after the render, and a tile with none of them
      // yet is the empty graph rather than an office.
      await renderOfficeTile();
      await waitFor(() => {
        expect(
          screen.getByTestId(`comm-graph-office-agent-${CHAT_ID}`),
        ).toBeDefined();
      });
      setIntersecting(true);
      setOfficeCanvasSize(OFFICE_CANVAS);
      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.getAllByTestId(/^comm-graph-office-agent-/)).toHaveLength(
        4,
      );
    });
  });
});

describe("CommGraphTile where nobody has a place", () => {
  /** Every chat of the task is a worker, placed only by a message naming it. */
  const WORKERS_SEED: EpicHarnessSeed = {
    ...SEED,
    chats: SEED.chats.map((chat) => ({ ...chat, chatKind: "agent" })),
  };

  beforeEach(() => {
    // The graph can use the listed relay for a task containing only workers.
    answerDirectory([REACHABLE]);
  });

  /** A message between two agents the task has no record of. */
  const UNNAMING: EpicCommunicationGraphEvent = {
    id: 1,
    timestamp: 10,
    kind: "a2a_message",
    senderAgentId: "stranger-a",
    receiverAgentId: "stranger-b",
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: "hi",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
  };

  const RENDERINGS = [
    { mode: "graph", open: renderTile, canvas: "comm-graph-canvas" },
    {
      mode: "office",
      open: renderOfficeTile,
      canvas: "comm-graph-office-canvas",
    },
  ];

  async function deliver(
    events: ReadonlyArray<EpicCommunicationGraphEvent>,
  ): Promise<void> {
    await waitFor(() => expect(openedByHost.has(HOST_A)).toBe(true));
    act(() => {
      openedByHost.get(HOST_A)?.onSnapshot(events, events.length);
    });
  }

  afterEach(() => {
    cleanup();
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    __resetCommGraphCloudRegistryForTests();
  });

  it.each(RENDERINGS)(
    "keeps the canvas and the bar for workers no message names, in $mode mode",
    async ({ open, canvas }) => {
      harness.teardown();
      harness.install(WORKERS_SEED, "owner");
      await open();
      await waitFor(() => expect(screen.getByTestId(canvas)).toBeDefined());
      expect(screen.queryByTestId("comm-graph-empty")).toBeNull();

      await deliver([UNNAMING]);

      await waitFor(() =>
        expect(screen.getByTestId("comm-graph-transport")).toBeDefined(),
      );
      expect(screen.getByTestId(canvas)).toBeDefined();
      expect(screen.queryByTestId("comm-graph-empty")).toBeNull();
    },
  );

  /** The one message that places a worker of the task. */
  const NAMING: EpicCommunicationGraphEvent = {
    ...UNNAMING,
    senderAgentId: CHAT_ID,
  };
  const UNAVAILABLE_NOTICE = "Messages can't be loaded right now.";
  const LOADING_NOTICE = "Loading messages";

  /** What the directory of computers answers. */
  function answerDirectory(
    computers: ReadonlyArray<HostDirectoryEntry> | null,
  ): void {
    act(() => {
      listedDirectory.rows = computers;
      for (const listener of listedDirectory.listeners) listener();
    });
  }

  const REACHABLE: HostDirectoryEntry = {
    ...personComputer(HOST_A),
    version: "2.0.0",
  };

  async function openWorkersTile(): Promise<void> {
    harness.teardown();
    harness.install(WORKERS_SEED, "owner");
    // The directory has not answered yet.
    answerDirectory(null);
    await renderTile();
    await waitFor(() =>
      expect(screen.getByTestId("comm-graph-canvas")).toBeDefined(),
    );
  }

  async function expectGraphDrawnThrough(hostId: string): Promise<void> {
    await waitFor(() =>
      expect(openRequests.map((request) => request.hostId)).toEqual([hostId]),
    );
    await deliver([NAMING]);
    await waitFor(() =>
      expect(screen.getByTestId(`comm-graph-node-${CHAT_ID}`)).toBeDefined(),
    );
    expect(screen.queryByText(UNAVAILABLE_NOTICE)).toBeNull();
  }

  it("waits for the directory of computers, then reads workers' messages through the one it lists", async () => {
    await openWorkersTile();

    expect(screen.getByText(LOADING_NOTICE)).toBeDefined();
    expect(screen.queryByText(UNAVAILABLE_NOTICE)).toBeNull();
    expect(openRequests).toEqual([]);

    answerDirectory([REACHABLE]);

    await expectGraphDrawnThrough(HOST_A);
  });

  it("says messages can't be loaded while no computer can be reached, until one can", async () => {
    await openWorkersTile();

    answerDirectory([
      {
        ...personComputer("unrelated-host"),
        websocketUrl: null,
        transportDialability: "not-dialable",
      },
    ]);

    await waitFor(() =>
      expect(screen.getByText(UNAVAILABLE_NOTICE)).toBeDefined(),
    );
    expect(openRequests).toEqual([]);

    answerDirectory([REACHABLE]);

    await expectGraphDrawnThrough(HOST_A);
  });

  /** The task's agents are deleted; its messages stay. */
  async function deleteAgents(): Promise<void> {
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the session did not open");
    await act(async () => {
      handle.store.setState((state) => ({
        chats: { ...state.chats, allIds: [], byId: {} },
      }));
      await Promise.resolve();
    });
  }

  it.each(RENDERINGS)(
    "keeps the canvas and the bar for messages of a task without agents, in $mode mode",
    async ({ open, canvas }) => {
      await open();
      await deliver([UNNAMING]);

      await deleteAgents();

      expect(screen.queryByTestId(`comm-graph-node-${CHAT_ID}`)).toBeNull();
      expect(screen.getByTestId(canvas)).toBeDefined();
      expect(screen.getByTestId("comm-graph-transport")).toBeDefined();
      expect(screen.queryByTestId("comm-graph-empty")).toBeNull();
    },
  );

  it("shows a worker in the office at the message naming it, and nobody once live again", async () => {
    harness.teardown();
    harness.install(WORKERS_SEED, "owner");
    const sync = vi.spyOn(OfficeScene.prototype, "sync");
    const inOffice = () => [
      ...(sync.mock.calls.at(-1)?.[0].visibleAgentIds ?? []),
    ];
    await renderOfficeTile();
    setIntersecting(true);
    setOfficeCanvasSize(OFFICE_CANVAS);
    // So many later messages that the live picture starts after the first one.
    const naming = { ...UNNAMING, senderAgentId: CHAT_ID };
    await deliver([
      naming,
      ...Array.from({ length: 2_000 }, (_unused, index) => ({
        ...UNNAMING,
        id: index + 2,
        timestamp: 11 + index,
      })),
    ]);
    const hold = (cursor: CommGraphTimeCursor | null) => {
      act(() => {
        useCommGraphTimelineStore.getState().setCursor(EPIC_ID, cursor);
      });
    };

    hold(
      commGraphCursorForEvent({
        ...naming,
        hostId: HOST_A,
        eventId: `${HOST_A}:${naming.id}`,
      }),
    );
    await waitFor(() => expect(inOffice()).toEqual([CHAT_ID]));

    hold(null);
    await waitFor(() => expect(inOffice()).toEqual([]));
  });
});

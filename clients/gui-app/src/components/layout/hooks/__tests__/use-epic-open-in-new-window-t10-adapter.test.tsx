/**
 * Grouped-move adapter (renderer-only; the move IPC itself is
 * UNCHANGED - `requestOpenEpicInNewWindow` stays exactly as it was). Drives
 * the real `useEpicOpenInNewWindowFlow` hook against real
 * `useTabsStore`/`useEpicCanvasStore` state and a REAL
 * `installDesktopTabsPersistence` controller (not a bare-function proxy),
 * with a controllable ownership bridge, to prove the adapter's race
 * guarantees at the actual production callsite:
 *  - cancel/wait-never-separates
 *  - separate-before-flush-before-move ordering (the move barrier)
 *  - abort-on-ref-change-during-await
 *  - non-moved/failure leaves two valid ordinary tabs
 *  - post-success removal routes through the coordinator
 */
import { useEffect, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useEpicOpenInNewWindowFlow } from "@/components/layout/hooks/use-epic-open-in-new-window";
import type { EpicNewWindowFlow } from "@/components/layout/hooks/use-epic-open-in-new-window";
import { useTabOpenInNewWindowFlow } from "@/components/layout/tabs/use-tab-open-in-new-window";
import type { TabNewWindowFlow } from "@/components/layout/tabs/use-tab-open-in-new-window";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import type {
  DesktopPerWindowStatePatch,
  DesktopOpenEpicInNewWindowResult,
  DesktopPerWindowSnapshot,
  DesktopPerWindowStateUpdateAcknowledgement,
  DesktopWindowsBridge,
} from "@/lib/windows/types";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  clearDesktopTabsPersistence,
  installDesktopTabsPersistence,
  shouldApplyDesktopTabsSnapshot,
  updateDesktopTabsActiveRoute,
} from "@/stores/tabs/desktop-tabs-persistence";
import {
  applyEpicCanvasDesktopProjection,
  setEpicCanvasDesktopProjectionBridge,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  createDesktopPerWindowProjectionBridge,
  setActiveDesktopPerWindowProjectionBridge,
} from "@/lib/windows/per-window-projection-debounce";
import {
  CHAT_A,
  SPEC_A,
  SPEC_B,
  SPEC_C,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { parseEpicCanvasState } from "@/stores/epics/canvas/migrate-canvas";
import {
  projectCanvasByTabIdForDesktop,
  projectTabsForDesktop,
} from "@/stores/epics/canvas/canvas-desktop-projection";
import { chatTileIntent } from "@/lib/canvas/tile-open/intent";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  MANUAL_TILE_OPEN,
  commitWithoutNavigation,
  openTileReportingPlacement,
} from "@/lib/canvas/tile-open/open-tile";
import {
  __resetChatOpenExpectationsForTests,
  chatPlacementAuthority,
  installChatOpenExpectation,
  sealRefusedChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  useAnchoredDraftStore,
  type AnchoredCommentDraft,
} from "@/stores/comments/anchored-draft-store";
import { STILL_BEING_SENT_QUESTION } from "@/components/comments/__tests__/comment-submit-test-support";
import { migrateTabsPersistedState, useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  registerTabStructuralLockPredicate,
  resetTabStructuralLockForTesting,
} from "@/stores/tabs/tab-structural-lock";
import type { TabRef } from "@/stores/tabs/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const CAPABILITIES = {
  schemaVersion: 2,
  features: ["tab-strip-layout-v2", "active-route-v1"],
} as const;

const MOVING: TabRef = { kind: "epic", id: "moving-tab" };
const PARTNER: TabRef = { kind: "epic", id: "partner-tab" };
const MOVING_ROUTE = "/epics/epic-moving/moving-tab";
const PARTNER_ROUTE = "/epics/epic-partner/partner-tab";

function registerDirtySession(epicId: string) {
  const handle = openStoreForTest({
    epicId: epicId,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handle.store.setState({ isDirty: true });
  __getOpenEpicRegistryForTests().acquire(epicId, () => handle);
  return handle;
}

const WORDS = { type: "doc", content: [{ type: "text", text: "half" }] };

/** A comment half written in the moving task, in the artifact in `tileId`. */
function writeComment(
  tileId: string,
  patch: Partial<AnchoredCommentDraft>,
): void {
  useAnchoredDraftStore.getState().setDraft("epic-moving", {
    draftId: "draft-1",
    tileId,
    artifactId: "spec-commented",
    artifactType: "file",
    anchor: { kind: "artifact" },
    quotedText: "",
    rect: { x: 10, y: 10, width: 100, height: 20 },
    selection: null,
    retargeted: false,
    content: WORDS,
    ...patch,
  });
}

function movingTaskDraft(): AnchoredCommentDraft | undefined {
  return useAnchoredDraftStore.getState().byEpicId["epic-moving"];
}

function emptySnapshot(): DesktopPerWindowSnapshot {
  return {
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
    tabStripLayout: null,
    activeRoute: null,
  };
}

interface DeferredWrite {
  readonly layouts: readonly string[];
  readonly resolve: (ack: DesktopPerWindowStateUpdateAcknowledgement) => void;
  readonly reject: (error: Error) => void;
}

/** A controllable persistence bridge. Only the separated layout stays pending
 * until the test explicitly resolves or rejects it, so ordering against the
 * move IPC - and genuine write-failure handling - can be observed directly
 * instead of inferred from timing. */
function installControllableDesktopTabsPersistence(): DeferredWrite {
  const layouts: string[] = [];
  let resolveLatest:
    | ((ack: DesktopPerWindowStateUpdateAcknowledgement) => void)
    | null = null;
  let rejectLatest: ((error: Error) => void) | null = null;
  installDesktopTabsPersistence(
    {
      perWindowState: {
        get: () => Promise.resolve(emptySnapshot()),
        capabilities: () => Promise.resolve(CAPABILITIES),
        update: ({ tabStripLayout }) => {
          const layout =
            migrateTabsPersistedState(tabStripLayout).items[0]?.kind ?? "empty";
          layouts.push(layout);
          // The initial paired layout can finish its debounce before the move.
          if (layout === "split")
            return Promise.resolve({ capabilities: CAPABILITIES, revision: 0 });
          return new Promise<DesktopPerWindowStateUpdateAcknowledgement>(
            (resolve, reject) => {
              resolveLatest = resolve;
              rejectLatest = reject;
            },
          );
        },
        onChange: () => ({ dispose: () => undefined }),
      },
    },
    0,
  );
  // The controller only schedules a write when the active route is
  // coherent with the current layout (`isProjectionCoherent`) - match the
  // harness's route so `separateBeforeMove`'s mutation genuinely engages
  // the debounce/flush machinery instead of the barrier silently
  // no-opping.
  updateDesktopTabsActiveRoute(MOVING_ROUTE);
  return {
    layouts,
    resolve: (ack) => resolveLatest?.(ack),
    reject: (error) => rejectLatest?.(error),
  };
}

interface ControllableWindowsBridge {
  readonly bridge: DesktopWindowsBridge;
  readonly openInNewWindowCalls: Array<{
    readonly epicId: string;
    readonly title: string;
    readonly tabId: string;
  }>;
  resolveOpenInNewWindow(result: DesktopOpenEpicInNewWindowResult): void;
}

function createControllableWindowsBridge(): ControllableWindowsBridge {
  const openInNewWindowCalls: ControllableWindowsBridge["openInNewWindowCalls"] =
    [];
  let resolveLatest:
    | ((result: DesktopOpenEpicInNewWindowResult) => void)
    | null = null;
  const bridge: DesktopWindowsBridge = {
    windowId: "window-a",
    list: () => Promise.resolve([]),
    onChange: () => ({ dispose: () => undefined }),
    requestNew: () => Promise.resolve(),
    requestFocus: () => Promise.resolve(),
    requestClose: () => Promise.resolve(),
    requestOpenEpicInNewWindow: (
      epicId: string,
      title: string,
      tabId: string,
    ) => {
      openInNewWindowCalls.push({ epicId, title, tabId });
      return new Promise<DesktopOpenEpicInNewWindowResult>((resolve) => {
        resolveLatest = resolve;
      });
    },
    ownership: {
      snapshot: () => Promise.resolve([]),
      claim: () => Promise.resolve({ ok: true }),
      release: () => Promise.resolve(),
      onChange: () => ({ dispose: () => undefined }),
    },
    perWindowState: {
      get: () => Promise.resolve(emptySnapshot()),
      update: () => Promise.resolve(),
      onChange: () => ({ dispose: () => undefined }),
    },
    authSession: {
      get: () =>
        Promise.resolve({
          status: "signed-out",
          token: null,
          profile: null,
          credentialVersion: 0,
        }),
      set: () =>
        Promise.resolve({ outcome: "accepted" as const, credentialVersion: 0 }),
      onChange: () => ({ dispose: () => undefined }),
    },
  };
  return {
    bridge,
    openInNewWindowCalls,
    resolveOpenInNewWindow: (result) => resolveLatest?.(result),
  };
}

function seedPairedSplit(): void {
  useEpicCanvasStore.setState({
    tabsById: {
      [MOVING.id]: { tabId: MOVING.id, epicId: "epic-moving", name: "Moving" },
      [PARTNER.id]: {
        tabId: PARTNER.id,
        epicId: "epic-partner",
        name: "Partner",
      },
    },
    openTabOrder: [MOVING.id, PARTNER.id],
    activeTabId: MOVING.id,
  });
  useTabsStore.setState({
    version: 2,
    items: [
      {
        kind: "split",
        id: "split-move",
        left: { kind: "tab", ref: MOVING },
        right: { kind: "tab", ref: PARTNER },
        focusedSide: "left",
        routeBackingSide: "left",
        leftRatio: 0.5,
      },
    ],
    activeItemId: "split-move",
    stripOrder: [MOVING, PARTNER],
    systemTabs: { history: null, settings: null },
  });
}

const MEMBER_CHAT = { chatId: "chat-member", hostId: "host-member" };

interface AdmittedMember {
  readonly instanceId: string;
  readonly refuse: () => void;
}

/**
 * `tab` gains a chat tile that is a genuine admitted member of a fresh
 * expectation, placed by exact authority. `refuse` retires it through the real
 * store action, as a refused open does.
 */
function placeAdmittedMember(tab: TabRef, epicId: string): AdmittedMember {
  const address = { epicId, ...MEMBER_CHAT };
  const expected = { ownerUserId: "owner-1", publicId: "agt-member" };
  const install = installChatOpenExpectation(
    address,
    expected,
    expected.publicId,
  );
  if (install.kind !== "filed") throw new Error("the filing was refused");
  const { placement } = openTileReportingPlacement(
    {
      ...chatTileIntent(
        {
          node: makeOpenableNodeRef({
            id: address.chatId,
            instanceId: "inst-member",
            type: "chat",
            name: "Member",
            hostId: address.hostId,
          }),
          chatOwnerUserId: expected.ownerUserId,
        },
        { tabId: tab.id },
        "explicit",
        "direct_ui",
      ),
      addressAuthority: chatPlacementAuthority({
        address,
        token: install.token,
        ownerUserId: expected.ownerUserId,
        focusOnly: false,
        checkDestination: () => true,
      }),
    },
    commitWithoutNavigation,
    { ...MANUAL_TILE_OPEN, provenance: "user" },
  );
  if (placement.kind !== "created") throw new Error("the open was refused");
  const { instanceId } = placement;
  return {
    instanceId,
    refuse: () => {
      const sealed = sealRefusedChatOpenExpectation(
        address,
        install.token,
        instanceId,
      );
      if (sealed === null) throw new Error("the refusal was not sealed");
      useEpicCanvasStore
        .getState()
        .retireRefusedChatTiles(address.epicId, sealed.members, tab.id);
      sealed.announce();
    },
  };
}

function canvasTileIds(canvas: unknown): string[] {
  return Object.keys(parseEpicCanvasState(canvas)?.tilesByInstanceId ?? {});
}

function expectDestinationLayout(
  tiles: readonly string[] | null,
  extra: boolean,
): void {
  expect(tiles?.toSorted()).toEqual(extra ? ["inst-a", "inst-b"] : ["inst-a"]);
}

function expectPartnerWithout(
  admitted: AdmittedMember,
  published: DesktopPerWindowStatePatch | undefined,
): void {
  const displayed = useEpicCanvasStore.getState().canvasByTabId[PARTNER.id];
  const projected = parseEpicCanvasState(
    published?.canvasByTabId?.[PARTNER.id],
  );
  expect(displayed).toBeDefined();
  expect(projected).not.toBeNull();
  expect(Object.keys(displayed?.tilesByInstanceId ?? {})).not.toContain(
    admitted.instanceId,
  );
  expect(Object.keys(projected?.tilesByInstanceId ?? {})).not.toContain(
    admitted.instanceId,
  );
}

let flowRef: EpicNewWindowFlow | null = null;
let tabRequestOpenRef: TabNewWindowFlow["requestOpen"] | null = null;

function FlowHarness(): ReactNode {
  const flow = useEpicOpenInNewWindowFlow();
  const { requestOpen } = useTabOpenInNewWindowFlow();
  useEffect(() => {
    flowRef = flow;
    tabRequestOpenRef = requestOpen;
  });
  return null;
}

function renderFlow(initialRoute: string) {
  const rootRoute = createRootRoute({ component: FlowHarness });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({
      initialEntries: [initialRoute],
    }),
  });
  render(<RouterProvider router={router} />);
  return router;
}

interface NavigableRouter {
  readonly history: { readonly push: (path: string) => void };
  readonly load: () => Promise<void>;
  readonly state: { readonly location: { readonly pathname: string } };
}

async function navigateTo(
  router: NavigableRouter,
  path: string,
): Promise<void> {
  await act(async () => {
    router.history.push(path);
    await router.load();
  });
  expect(router.state.location.pathname).toBe(path);
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("T10: grouped-move adapter (use-epic-open-in-new-window-flow)", () => {
  beforeEach(() => {
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __getOpenEpicRegistryForTests().disposeAll();
    resetTabStructuralLockForTesting();
    __resetTabNavigationControllerForTesting();
    flowRef = null;
    tabRequestOpenRef = null;
  });

  afterEach(() => {
    cleanup();
    setDesktopEpicOwnershipBridge(null);
    setEpicCanvasDesktopProjectionBridge(null);
    setActiveDesktopPerWindowProjectionBridge(null);
    clearDesktopTabsPersistence();
    __getOpenEpicRegistryForTests().disposeAll();
    resetTabStructuralLockForTesting();
    useAnchoredDraftStore.getState().clearDrafts();
    vi.restoreAllMocks();
  });

  it("asks before moving a half-written comment's task to a new window, and moves nothing on Cancel", async () => {
    seedPairedSplit();
    useEpicCanvasStore.getState().openTileInTab(MOVING.id, SPEC_A);
    writeComment(SPEC_A.instanceId, {});
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const windows = createControllableWindowsBridge();
    setDesktopEpicOwnershipBridge(windows.bridge);
    renderFlow(MOVING_ROUTE);
    await flush();
    const request = () =>
      act(() => {
        flowRef?.requestOpenInNewWindow({
          epicId: "epic-moving",
          tabId: MOVING.id,
          title: "Moving",
        });
      });

    request();
    await flush();

    expect(confirm).toHaveBeenCalledOnce();
    expect(windows.openInNewWindowCalls).toEqual([]);

    confirm.mockReturnValue(true);
    request();
    await flush();

    expect(windows.openInNewWindowCalls).toHaveLength(1);
  });

  /** The moving task's tab, paired in a split, showing one artifact. */
  async function renderMovingTask() {
    seedPairedSplit();
    useEpicCanvasStore.getState().openTileInTab(MOVING.id, SPEC_A);
    const windows = createControllableWindowsBridge();
    setDesktopEpicOwnershipBridge(windows.bridge);
    renderFlow(MOVING_ROUTE);
    await flush();
    const press = (): void => {
      act(() => {
        flowRef?.requestOpenInNewWindow({
          epicId: "epic-moving",
          tabId: MOVING.id,
          title: "Moving",
        });
      });
    };
    return { windows, press };
  }

  it.each([
    { answer: "Cancel", discard: false, moves: 0 },
    { answer: "OK", discard: true, moves: 1 },
  ])(
    "asks about words typed while the move waited for the sync, and on $answer makes $moves moves",
    async ({ discard, moves }) => {
      const session = registerDirtySession("epic-moving");
      const { windows, press } = await renderMovingTask();
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(discard);
      press();
      act(() => flowRef?.waitForSync());
      await flush();
      writeComment(SPEC_A.instanceId, {});

      act(() => session.store.setState({ isDirty: false }));
      await flush();

      expect(confirm).toHaveBeenCalledOnce();
      expect(windows.openInNewWindowCalls).toHaveLength(moves);
      // A refused move leaves the tab in its split, with what was written.
      expect(useTabsStore.getState().items[0].kind).toBe(
        discard ? "tab" : "split",
      );
      expect(movingTaskDraft()?.content).toEqual(discard ? undefined : WORDS);

      act(() => session.store.setState({ isDirty: true }));
      act(() => session.store.setState({ isDirty: false }));
      await flush();

      expect(confirm).toHaveBeenCalledOnce();
    },
  );

  it("asks about words typed during the flush, and on Cancel never calls the move IPC", async () => {
    const persistence = installControllableDesktopTabsPersistence();
    const { windows, press } = await renderMovingTask();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    press();
    await flush();
    writeComment(SPEC_A.instanceId, {});

    act(() => persistence.resolve({ capabilities: CAPABILITIES, revision: 1 }));
    await flush();

    expect(confirm).toHaveBeenCalledOnce();
    expect(windows.openInNewWindowCalls).toEqual([]);
    expect(movingTaskDraft()?.content).toEqual(WORDS);
  });

  it("asks once for a move that goes ahead, and closes the box before the new window answers", async () => {
    const persistence = installControllableDesktopTabsPersistence();
    const { windows, press } = await renderMovingTask();
    writeComment(SPEC_A.instanceId, {});
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    press();
    await flush();
    act(() => persistence.resolve({ capabilities: CAPABILITIES, revision: 1 }));
    await flush();

    expect(windows.openInNewWindowCalls).toHaveLength(1);
    expect(confirm).toHaveBeenCalledOnce();
    expect(movingTaskDraft()).toBeUndefined();
  });

  it("moves without asking with a box with nothing typed, and closes it", async () => {
    const { windows, press } = await renderMovingTask();
    writeComment(SPEC_A.instanceId, { content: undefined });
    const confirm = vi.spyOn(window, "confirm");

    press();
    await flush();

    expect(confirm).not.toHaveBeenCalled();
    expect(windows.openInNewWindowCalls).toHaveLength(1);
    expect(movingTaskDraft()).toBeUndefined();
  });

  it.each([
    { answer: "Cancel", discard: false, moves: 0 },
    { answer: "OK", discard: true, moves: 1 },
  ])(
    "asks once about a comment being sent, and on $answer makes $moves moves",
    async ({ discard, moves }) => {
      const { windows, press } = await renderMovingTask();
      writeComment(SPEC_A.instanceId, { submitting: true });
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(discard);

      press();
      await flush();

      expect(confirm).toHaveBeenCalledExactlyOnceWith(
        STILL_BEING_SENT_QUESTION,
      );
      expect(windows.openInNewWindowCalls).toHaveLength(moves);
      expect(movingTaskDraft()?.submitting).toBe(discard ? undefined : true);
    },
  );

  it("leaves a comment half written in another tab of the task alone", async () => {
    const { windows, press } = await renderMovingTask();
    useEpicCanvasStore.setState((state) => ({
      tabsById: {
        ...state.tabsById,
        "other-tab": {
          tabId: "other-tab",
          epicId: "epic-moving",
          name: "Moving",
        },
      },
      openTabOrder: [...state.openTabOrder, "other-tab"],
    }));
    useEpicCanvasStore.getState().openTileInTab("other-tab", SPEC_B);
    writeComment(SPEC_B.instanceId, {});
    const confirm = vi.spyOn(window, "confirm");

    press();
    await flush();

    expect(confirm).not.toHaveBeenCalled();
    expect(windows.openInNewWindowCalls).toHaveLength(1);
    expect(movingTaskDraft()?.content).toEqual(WORDS);
  });

  it("keeps the unsynced edits when the question about the words is cancelled after Discard and move", async () => {
    const session = registerDirtySession("epic-moving");
    const { windows, press } = await renderMovingTask();
    writeComment(SPEC_A.instanceId, {});
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    press();

    act(() => flowRef?.discardAndMove());
    await flush();

    expect(confirm).toHaveBeenCalledOnce();
    expect(session.store.getState().isDirty).toBe(true);
    expect(windows.openInNewWindowCalls).toEqual([]);
    expect(movingTaskDraft()?.content).toEqual(WORDS);
  });

  it("never separates a tab that is only pending or queued behind the unsynced-edit gate", async () => {
    seedPairedSplit();
    registerDirtySession("epic-moving");
    const windows = createControllableWindowsBridge();
    setDesktopEpicOwnershipBridge(windows.bridge);
    installControllableDesktopTabsPersistence();
    const separateSpy = vi.spyOn(tabCommandCoordinator, "separateBeforeMove");
    renderFlow(MOVING_ROUTE);
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({
        epicId: "epic-moving",
        tabId: MOVING.id,
        title: "Moving",
      });
    });
    expect(flowRef?.pendingMove).toEqual({
      epicId: "epic-moving",
      tabId: MOVING.id,
      title: "Moving",
    });
    expect(separateSpy).not.toHaveBeenCalled();

    act(() => {
      flowRef?.waitForSync();
    });
    // Still dirty - queued, not executed.
    await flush();
    expect(separateSpy).not.toHaveBeenCalled();
    expect(windows.openInNewWindowCalls).toEqual([]);

    act(() => {
      flowRef?.cancelMove();
    });
    await flush();
    expect(separateSpy).not.toHaveBeenCalled();
  });

  it("separates synchronously and awaits the flush acknowledgement BEFORE the move IPC fires", async () => {
    seedPairedSplit();
    const windows = createControllableWindowsBridge();
    setDesktopEpicOwnershipBridge(windows.bridge);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let persistence: DeferredWrite;
    try {
      persistence = installControllableDesktopTabsPersistence();
      await vi.advanceTimersByTimeAsync(101);
      expect(persistence.layouts).toEqual(["split"]);
    } finally {
      vi.useRealTimers();
    }

    renderFlow(MOVING_ROUTE);
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({
        epicId: "epic-moving",
        tabId: MOVING.id,
        title: "Moving",
      });
    });

    // Step 2 (separate) is synchronous - the split is gone from the layout
    // immediately, before any await resolves.
    expect(useTabsStore.getState().items).toEqual([
      { kind: "tab", id: "tab:epic:moving-tab", ref: MOVING },
      { kind: "tab", id: "tab:epic:partner-tab", ref: PARTNER },
    ]);

    // Give the adapter's microtasks a few turns - it must still be waiting
    // on the (unresolved) flush, so the move IPC has NOT fired yet.
    await flush();
    expect(windows.openInNewWindowCalls).toEqual([]);

    expect(persistence.layouts).toEqual(["split", "tab"]);
    // Acknowledge the flush - only now should the move IPC fire.
    act(() => {
      persistence.resolve({ capabilities: CAPABILITIES, revision: 1 });
    });
    await flush();
    expect(windows.openInNewWindowCalls).toEqual([
      { epicId: "epic-moving", title: "Moving", tabId: MOVING.id },
    ]);
  });

  it("flushes a just-mutated canvas projection before the move IPC", async () => {
    seedPairedSplit();
    const windows = createControllableWindowsBridge();
    setDesktopEpicOwnershipBridge(windows.bridge);
    const persistence = installControllableDesktopTabsPersistence();
    const projectionWrite: { resolve: (() => void) | null } = {
      resolve: null,
    };
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => {
        expect(patch.canvasByTabId?.[MOVING.id]).toBeDefined();
        return new Promise<{ readonly revision: number }>((resolve) => {
          projectionWrite.resolve = () => resolve({ revision: 1 });
        });
      },
    });
    setActiveDesktopPerWindowProjectionBridge(projection);
    setEpicCanvasDesktopProjectionBridge(projection);
    useEpicCanvasStore.getState().openTileInTab(MOVING.id, SPEC_A);

    renderFlow(MOVING_ROUTE);
    await flush();
    act(() => {
      flowRef?.requestOpenInNewWindow({
        epicId: "epic-moving",
        tabId: MOVING.id,
        title: "Moving",
      });
    });
    await flush();
    expect(windows.openInNewWindowCalls).toEqual([]);

    act(() => {
      persistence.resolve({ capabilities: CAPABILITIES, revision: 1 });
    });
    await flush();
    expect(windows.openInNewWindowCalls).toEqual([]);
    act(() => {
      if (projectionWrite.resolve === null) {
        throw new Error("Expected a pending canvas projection write");
      }
      projectionWrite.resolve();
    });
    await flush();
    expect(windows.openInNewWindowCalls).toEqual([
      { epicId: "epic-moving", title: "Moving", tabId: MOVING.id },
    ]);
  });

  it("moves the later edit sent while an unrelated projection is still in flight", async () => {
    seedPairedSplit();
    const windows = createControllableWindowsBridge();
    const moved = Promise.withResolvers<void>();
    const detached = Promise.withResolvers<void>();
    const unrelatedStarted = Promise.withResolvers<void>();
    const savedAtMove: { tiles: string[] | null } = { tiles: null };
    const saved: Record<string, unknown> = {};
    const unrelatedWrite = Promise.withResolvers<void>();
    const laterStarted = Promise.withResolvers<void>();
    const laterDurable = Promise.withResolvers<void>();
    let updates = 0;
    const savedTiles = (tabId: string): string[] =>
      Object.keys(parseEpicCanvasState(saved[tabId])?.tilesByInstanceId ?? {});
    setDesktopEpicOwnershipBridge({
      ...windows.bridge,
      requestOpenEpicInNewWindow: (epicId, title, tabId) => {
        savedAtMove.tiles = savedTiles(MOVING.id);
        moved.resolve();
        return windows.bridge.requestOpenEpicInNewWindow(epicId, title, tabId);
      },
    });
    const persistence = installControllableDesktopTabsPersistence();
    const projection = createDesktopPerWindowProjectionBridge({
      update: async (patch) => {
        const revision = ++updates;
        Object.assign(saved, patch.canvasByTabId);
        if (revision === 1) {
          unrelatedStarted.resolve();
          await unrelatedWrite.promise;
        }
        const patchedCanvas = parseEpicCanvasState(
          patch.canvasByTabId?.[MOVING.id],
        );
        if (patchedCanvas?.tilesByInstanceId["inst-b"] !== undefined) {
          laterStarted.resolve();
          await laterDurable.promise;
        }
        return { revision };
      },
    });
    onTestFinished(() => {
      projection.dispose();
    });
    // Signal when the move has started its real projection flush.
    setActiveDesktopPerWindowProjectionBridge({
      ...projection,
      flush: () => {
        const result = projection.flush();
        detached.resolve();
        return result;
      },
    });
    setEpicCanvasDesktopProjectionBridge(projection);
    const store = useEpicCanvasStore.getState();
    // An unrelated write goes in flight and stays there.
    store.openTileInTab(PARTNER.id, CHAT_A);
    void projection.flush();
    await unrelatedStarted.promise;
    expect(updates).toBe(1);
    // The moving tab's canvas is [A, C] when the move is requested.
    store.openTileInTab(MOVING.id, SPEC_A);
    store.openTileInTab(MOVING.id, SPEC_C);

    renderFlow(MOVING_ROUTE);
    await flush();
    act(() => {
      flowRef?.requestOpenInNewWindow({
        epicId: "epic-moving",
        tabId: MOVING.id,
        title: "Moving",
      });
    });
    await flush();
    // The hook waits for tabs persistence first; the canvas barrier follows.
    act(() => {
      persistence.resolve({ capabilities: CAPABILITIES, revision: 1 });
    });
    await act(async () => {
      await detached.promise;
    });
    expect(savedAtMove.tiles).toBeNull();
    // The later edit sends at the end of this task while the earlier flush
    // still waits for the unrelated acknowledgement.
    useEpicCanvasStore.getState().openTileInTab(MOVING.id, SPEC_B);

    try {
      await act(async () => {
        await laterStarted.promise;
        unrelatedWrite.resolve();
      });
      expect(windows.openInNewWindowCalls).toEqual([]);
    } finally {
      laterDurable.resolve();
    }
    await act(async () => {
      await moved.promise;
    });

    expect(savedAtMove.tiles?.sort()).toEqual(["inst-a", "inst-b", "inst-c"]);
    expect(windows.openInNewWindowCalls).toEqual([
      { epicId: "epic-moving", title: "Moving", tabId: MOVING.id },
    ]);
  });

  describe.each([
    {
      name: "a member refused in the moving tab, lagged inbound [A,B]",
      memberIn: "moving",
      extra: false,
    },
    {
      name: "a member refused in the moving tab, inbound [A,B] plus an unrelated D",
      memberIn: "moving",
      extra: true,
    },
    {
      name: "a member refused in the other open tab, filtered in the same apply, inbound [A]",
      memberIn: "partner",
      extra: false,
    },
    {
      name: "no member anywhere, clean inbound [A,D] with nothing filtered",
      memberIn: null,
      extra: true,
    },
  ] as const)("the moving tab with $name", ({ memberIn, extra }) => {
    it("hands the destination the displayed canvas at the original move: the queued C is absent, B stays out, D survives, and the incoming apply itself is silent", async () => {
      seedPairedSplit();
      const windows = createControllableWindowsBridge();
      const moved = Promise.withResolvers<void>();
      const saved: Record<string, unknown> = {};
      const savedAtMove: { tiles: string[] | null } = { tiles: null };
      const published: DesktopPerWindowStatePatch[] = [];
      setDesktopEpicOwnershipBridge({
        ...windows.bridge,
        requestOpenEpicInNewWindow: (epicId, title, tabId) => {
          savedAtMove.tiles = canvasTileIds(saved[MOVING.id]);
          moved.resolve();
          return windows.bridge.requestOpenEpicInNewWindow(
            epicId,
            title,
            tabId,
          );
        },
      });
      const persistence = installControllableDesktopTabsPersistence();
      const projection = createDesktopPerWindowProjectionBridge({
        update: (patch) => {
          for (const [id, canvas] of Object.entries(
            patch.canvasByTabId ?? {},
          )) {
            if (canvas === null) delete saved[id];
            else saved[id] = canvas;
          }
          return Promise.resolve({ revision: 1 });
        },
      });
      onTestFinished(() => {
        projection.dispose();
        __resetChatOpenExpectationsForTests();
      });
      setActiveDesktopPerWindowProjectionBridge(projection);
      // What the store publishes is recorded on its way into the real bridge.
      setEpicCanvasDesktopProjectionBridge({
        ...projection,
        update: (patch) => {
          published.push(patch);
          return projection.update(patch);
        },
      });
      const store = useEpicCanvasStore.getState();
      const echo = (): DesktopPerWindowSnapshot => {
        const state = useEpicCanvasStore.getState();
        const epicTabs = projectTabsForDesktop(state);
        const canvasByTabId = projectCanvasByTabIdForDesktop(state);
        if (epicTabs === undefined || canvasByTabId === undefined) {
          throw new Error("expected a whole desktop projection");
        }
        return {
          ...emptySnapshot(),
          epicTabs,
          activeTabId: state.activeTabId,
          canvasByTabId,
        };
      };

      // Persisted: the moving tab holds A; a member B sits in the moving tab or the other open tab.
      store.openTileInTab(MOVING.id, SPEC_A);
      let admitted: AdmittedMember | null = null;
      if (memberIn === "moving") {
        admitted = placeAdmittedMember(MOVING, "epic-moving");
      } else if (memberIn === "partner") {
        admitted = placeAdmittedMember(PARTNER, "epic-partner");
      }
      let inbound = echo();
      if (extra) {
        store.openTileInTab(MOVING.id, SPEC_B);
        inbound = echo();
        const canvas = useEpicCanvasStore.getState().canvasByTabId[MOVING.id];
        const pane = canvas
          ? collectPanes(canvas.root).find((candidate) =>
              candidate.tabInstanceIds.includes("inst-b"),
            )
          : undefined;
        if (pane === undefined) throw new Error("D is not open");
        store.closeCanvasTab(MOVING.id, pane.id, "inst-b");
      }
      await projection.flush();
      expect(canvasTileIds(saved[MOVING.id])).toContain("inst-a");

      // Locally: C is queued, B (if any) is refused, leaving [A, C] queued.
      store.openTileInTab(MOVING.id, SPEC_C);
      admitted?.refuse();
      // The desktop's own lagged layout arrives; applying it publishes nothing.
      Object.assign(saved, inbound.canvasByTabId);
      const publishedBefore = published.length;
      applyEpicCanvasDesktopProjection({ ...inbound, revision: 16 });
      expect(published).toHaveLength(publishedBefore);
      useEpicCanvasStore.getState().renameTab(MOVING.id, "Renamed");

      const renamed = published.slice(publishedBefore);
      const displayed = Object.keys(
        useEpicCanvasStore.getState().canvasByTabId[MOVING.id]
          ?.tilesByInstanceId ?? {},
      );

      renderFlow(MOVING_ROUTE);
      await flush();
      act(() => {
        flowRef?.requestOpenInNewWindow({
          epicId: "epic-moving",
          tabId: MOVING.id,
          title: "Moving",
        });
      });
      await flush();
      act(() => {
        persistence.resolve({ capabilities: CAPABILITIES, revision: 1 });
      });
      await act(async () => {
        await moved.promise;
      });

      expectDestinationLayout(savedAtMove.tiles, extra);
      expect(savedAtMove.tiles).toEqual(displayed);

      // The ordinary rename published every displayed open canvas.
      expect(renamed).toHaveLength(1);
      expect(Object.keys(renamed[0]?.canvasByTabId ?? {}).sort()).toEqual(
        [MOVING.id, PARTNER.id].sort(),
      );
      expect(canvasTileIds(renamed[0]?.canvasByTabId?.[MOVING.id])).toEqual(
        displayed,
      );
      if (memberIn === "partner" && admitted !== null) {
        expectPartnerWithout(admitted, renamed[0]);
      }
    });
  });

  it("aborts cleanly and never calls the move IPC if the tab is closed while the flush is in flight", async () => {
    seedPairedSplit();
    const windows = createControllableWindowsBridge();
    setDesktopEpicOwnershipBridge(windows.bridge);
    const persistence = installControllableDesktopTabsPersistence();

    renderFlow(MOVING_ROUTE);
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({
        epicId: "epic-moving",
        tabId: MOVING.id,
        title: "Moving",
      });
    });
    await flush();
    expect(windows.openInNewWindowCalls).toEqual([]);

    // Something else closes the tab while the flush is still pending.
    act(() => {
      useEpicCanvasStore.getState().closeTab(MOVING.id);
    });

    act(() => {
      persistence.resolve({ capabilities: CAPABILITIES, revision: 1 });
    });
    await flush();

    // The revalidation must catch the closed ref and abort before spending
    // the move IPC round-trip.
    expect(windows.openInNewWindowCalls).toEqual([]);
  });

  it("aborts cleanly and never calls the move IPC if the tab becomes structurally locked while the flush is in flight", async () => {
    seedPairedSplit();
    const windows = createControllableWindowsBridge();
    setDesktopEpicOwnershipBridge(windows.bridge);
    const persistence = installControllableDesktopTabsPersistence();

    renderFlow(MOVING_ROUTE);
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({
        epicId: "epic-moving",
        tabId: MOVING.id,
        title: "Moving",
      });
    });
    await flush();

    const unregister = registerTabStructuralLockPredicate(
      (ref) => ref.kind === MOVING.kind && ref.id === MOVING.id,
    );
    act(() => {
      persistence.resolve({ capabilities: CAPABILITIES, revision: 1 });
    });
    await flush();

    expect(windows.openInNewWindowCalls).toEqual([]);
    unregister();
  });

  it("a non-'moved' result leaves both tabs open and ordinary, and never removes anything", async () => {
    seedPairedSplit();
    const windows = createControllableWindowsBridge();
    setDesktopEpicOwnershipBridge(windows.bridge);
    const persistence = installControllableDesktopTabsPersistence();
    const removeMovedRefSpy = vi.spyOn(tabCommandCoordinator, "removeMovedRef");

    renderFlow(MOVING_ROUTE);
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({
        epicId: "epic-moving",
        tabId: MOVING.id,
        title: "Moving",
      });
    });
    await flush();

    act(() => {
      persistence.resolve({ capabilities: CAPABILITIES, revision: 1 });
    });
    await flush();
    // The move IPC really was reached this time - not a vacuous pass.
    expect(windows.openInNewWindowCalls).toEqual([
      { epicId: "epic-moving", title: "Moving", tabId: MOVING.id },
    ]);

    act(() => {
      windows.resolveOpenInNewWindow({
        result: "focused",
        windowId: "window-existing",
      });
    });
    await flush();

    expect(removeMovedRefSpy).not.toHaveBeenCalled();
    expect(useEpicCanvasStore.getState().tabsById[MOVING.id]).toBeDefined();
    expect(useEpicCanvasStore.getState().tabsById[PARTNER.id]).toBeDefined();
    // Two valid ordinary (separated) tabs - not restored to the original
    // pairing, not removed.
    expect(useTabsStore.getState().items).toEqual([
      { kind: "tab", id: "tab:epic:moving-tab", ref: MOVING },
      { kind: "tab", id: "tab:epic:partner-tab", ref: PARTNER },
    ]);
  });

  it("a 'moved' result routes post-move removal through tabCommandCoordinator.removeMovedRef", async () => {
    seedPairedSplit();
    const windows = createControllableWindowsBridge();
    setDesktopEpicOwnershipBridge(windows.bridge);
    const persistence = installControllableDesktopTabsPersistence();
    const removeMovedRefSpy = vi.spyOn(tabCommandCoordinator, "removeMovedRef");

    renderFlow(MOVING_ROUTE);
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({
        epicId: "epic-moving",
        tabId: MOVING.id,
        title: "Moving",
      });
    });
    await flush();

    act(() => {
      persistence.resolve({ capabilities: CAPABILITIES, revision: 1 });
    });
    await flush();

    act(() => {
      windows.resolveOpenInNewWindow({
        result: "moved",
        windowId: "window-b",
      });
    });
    await flush();

    expect(removeMovedRefSpy).toHaveBeenCalledWith(MOVING);
    expect(useEpicCanvasStore.getState().tabsById[MOVING.id]).toBeUndefined();
    expect(useTabsStore.getState().items).toEqual([
      { kind: "tab", id: "tab:epic:partner-tab", ref: PARTNER },
    ]);
  });

  it("aborts the move on a genuine flush failure, leaves two ordinary separated tabs, and blocks a later snapshot echo from restoring the pre-separation group", async () => {
    seedPairedSplit();
    const windows = createControllableWindowsBridge();
    setDesktopEpicOwnershipBridge(windows.bridge);
    const persistence = installControllableDesktopTabsPersistence();

    renderFlow(MOVING_ROUTE);
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({
        epicId: "epic-moving",
        tabId: MOVING.id,
        title: "Moving",
      });
    });
    await flush();
    expect(windows.openInNewWindowCalls).toEqual([]);

    // The separation write genuinely fails (e.g. main rejected the IPC).
    act(() => {
      persistence.reject(new Error("perWindowState.update rejected"));
    });
    await flush();

    // The move never proceeds - no IPC call spent on an unconfirmed
    // separation.
    expect(windows.openInNewWindowCalls).toEqual([]);
    // The in-memory separation itself is NOT reverted - both tabs remain
    // open, ordinary, and un-regrouped.
    expect(useTabsStore.getState().items).toEqual([
      { kind: "tab", id: "tab:epic:moving-tab", ref: MOVING },
      { kind: "tab", id: "tab:epic:partner-tab", ref: PARTNER },
    ]);

    // A later main-pushed snapshot - even one carrying a revision far
    // beyond anything ever acknowledged - must never be eligible for
    // application. The controller permanently desyncs its sequence
    // counters after a failed write, which is exactly what stops a stale
    // snapshot from echoing the pre-separation pairing back through
    // `windows-bridge-provider.tsx`'s `shouldApplyDesktopTabsSnapshot`
    // gate.
    const staleSnapshot: DesktopPerWindowSnapshot = {
      ...emptySnapshot(),
      revision: 999,
    };
    expect(shouldApplyDesktopTabsSnapshot(staleSnapshot)).toBe(false);
  });

  it("proceeds with the move when no persistence controller is installed at all (protected-test parity)", async () => {
    seedPairedSplit();
    const windows = createControllableWindowsBridge();
    setDesktopEpicOwnershipBridge(windows.bridge);
    // Deliberately do NOT install a persistence controller - mirrors
    // `desktop-dialog-host.test.tsx`'s fixture, which never installs one.

    renderFlow(MOVING_ROUTE);
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({
        epicId: "epic-moving",
        tabId: MOVING.id,
        title: "Moving",
      });
    });
    await flush();

    // No controller to wait on - the move IPC fires without ever blocking
    // on a flush.
    expect(windows.openInNewWindowCalls).toEqual([
      { epicId: "epic-moving", title: "Moving", tabId: MOVING.id },
    ]);
  });

  it("aborts cleanly and never calls the move IPC if the tab is re-paired into a new split while the flush is in flight", async () => {
    seedPairedSplit();
    const windows = createControllableWindowsBridge();
    setDesktopEpicOwnershipBridge(windows.bridge);
    const persistence = installControllableDesktopTabsPersistence();

    renderFlow(MOVING_ROUTE);
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({
        epicId: "epic-moving",
        tabId: MOVING.id,
        title: "Moving",
      });
    });
    await flush();
    expect(windows.openInNewWindowCalls).toEqual([]);

    // Step 2 separated MOVING into a bare tab item. Something else re-pairs
    // it into a brand-new split with a third tab while the flush await is
    // still in flight.
    const THIRD: TabRef = { kind: "epic", id: "third-tab" };
    act(() => {
      useEpicCanvasStore.setState({
        tabsById: {
          [MOVING.id]: {
            tabId: MOVING.id,
            epicId: "epic-moving",
            name: "Moving",
          },
          [PARTNER.id]: {
            tabId: PARTNER.id,
            epicId: "epic-partner",
            name: "Partner",
          },
          [THIRD.id]: {
            tabId: THIRD.id,
            epicId: "epic-third",
            name: "Third",
          },
        },
        openTabOrder: [MOVING.id, PARTNER.id, THIRD.id],
      });
      useTabsStore.setState({
        items: [
          {
            kind: "split",
            id: "split-repaired",
            left: { kind: "tab", ref: MOVING },
            right: { kind: "tab", ref: THIRD },
            focusedSide: "left",
            routeBackingSide: "left",
            leftRatio: 0.5,
          },
          { kind: "tab", id: "tab:epic:partner-tab", ref: PARTNER },
        ],
        activeItemId: "split-repaired",
      });
    });

    act(() => {
      persistence.resolve({ capabilities: CAPABILITIES, revision: 1 });
    });
    await flush();

    // The revalidation must catch the re-pair and abort before spending
    // the move IPC round-trip.
    expect(windows.openInNewWindowCalls).toEqual([]);
  });

  it("aborts cleanly before the flush barrier if separateBeforeMove refuses because the split partner is structurally locked", async () => {
    seedPairedSplit();
    const windows = createControllableWindowsBridge();
    setDesktopEpicOwnershipBridge(windows.bridge);
    // Deliberately no persistence controller here: `separateBeforeMove`
    // refuses without mutating `useTabsStore`, so there is nothing this
    // test needs flushed - installing a controllable one (whose deferred
    // write is never resolved) would make the adapter hang on the flush
    // await instead, which would make this test pass vacuously rather than
    // by actually exercising step 4's grouped-ref check.
    const unregister = registerTabStructuralLockPredicate(
      (ref) => ref.kind === PARTNER.kind && ref.id === PARTNER.id,
    );

    renderFlow(MOVING_ROUTE);
    await flush();

    act(() => {
      flowRef?.requestOpenInNewWindow({
        epicId: "epic-moving",
        tabId: MOVING.id,
        title: "Moving",
      });
    });
    await flush();

    // `separateBeforeMove` refused (the locked partner blocks it) - the
    // split is still intact, and the move never reaches the flush barrier
    // or the move IPC.
    expect(useTabsStore.getState().items).toEqual([
      {
        kind: "split",
        id: "split-move",
        left: { kind: "tab", ref: MOVING },
        right: { kind: "tab", ref: PARTNER },
        focusedSide: "left",
        routeBackingSide: "left",
        leftRatio: 0.5,
      },
    ]);
    expect(windows.openInNewWindowCalls).toEqual([]);

    unregister();
  });

  it("keeps both open-in-new-window callbacks across a navigation", async () => {
    seedPairedSplit();
    const router = renderFlow(MOVING_ROUTE);
    await act(() => router.load());
    const requestOpenInNewWindow = flowRef?.requestOpenInNewWindow;
    const requestOpen = tabRequestOpenRef;
    expect(requestOpenInNewWindow).toBeDefined();
    expect(requestOpen).not.toBeNull();

    await navigateTo(router, PARTNER_ROUTE);

    expect(flowRef?.requestOpenInNewWindow).toBe(requestOpenInNewWindow);
    expect(tabRequestOpenRef).toBe(requestOpen);
  });

  it.each([
    {
      name: "navigates to the fallback tab when the moved tab became active",
      from: "/epics",
      to: MOVING_ROUTE,
      landsOn: PARTNER_ROUTE,
    },
    {
      name: "stays put when the moved tab is no longer active",
      from: MOVING_ROUTE,
      to: "/epics",
      landsOn: "/epics",
    },
  ])(
    "reads the route when the move is requested: $name",
    async ({ from, to, landsOn }) => {
      seedPairedSplit();
      const windows = createControllableWindowsBridge();
      const requested = Promise.withResolvers<void>();
      setDesktopEpicOwnershipBridge({
        ...windows.bridge,
        requestOpenEpicInNewWindow: (epicId, title, tabId) => {
          requested.resolve();
          return windows.bridge.requestOpenEpicInNewWindow(
            epicId,
            title,
            tabId,
          );
        },
      });
      const removed = Promise.withResolvers<void>();
      onTestFinished(
        useEpicCanvasStore.subscribe((state) => {
          if (state.tabsById[MOVING.id] === undefined) removed.resolve();
        }),
      );
      const router = renderFlow(from);
      await act(() => router.load());
      // Held from before the navigation, as a memoized tab holds it.
      const requestOpenInNewWindow = flowRef?.requestOpenInNewWindow;
      await navigateTo(router, to);

      act(() => {
        requestOpenInNewWindow?.({
          epicId: "epic-moving",
          tabId: MOVING.id,
          title: "Moving",
        });
      });
      await act(() => requested.promise);
      await act(() => {
        windows.resolveOpenInNewWindow({
          result: "moved",
          windowId: "window-b",
        });
        return removed.promise;
      });
      // The move navigates, if at all, in the same turn as the removal, so
      // this load settles on wherever it went.
      await act(() => router.load());

      expect(router.state.location.pathname).toBe(landsOn);
    },
  );
});

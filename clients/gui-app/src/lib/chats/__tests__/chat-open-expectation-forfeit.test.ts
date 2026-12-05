/**
 * An open expectation and a tile at its address tagged with another owner are
 * never open together in a task. Real canvas, tab and recovery stores, the
 * real expectation module, the real desktop projection and persist merge: a
 * canvas write that brings such a tile forfeits the entry and closes the
 * tiles under it in that same write.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { toast } from "sonner";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { isTileInstanceUnrestorable } from "@/lib/canvas/unrestorable-tile-instances";
import { AGENT_NOT_CHECKED_NOTICE } from "@/lib/chats/address-open-notices";
import {
  __resetChatOpenExpectationsForTests,
  CHAT_OPEN_EXPECTATION_REFUSED,
  discardUnplacedChatOpenExpectation,
  installChatOpenExpectation,
  placeChatOpenTile,
  markChatOpenExpectationChecked,
  readChatOpenExpectation,
  reissueCheckedChatOpenExpectation,
  sealRefusedChatOpenExpectation,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";
import { getCurrentNestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { TILE_NOT_PLACED } from "@/stores/epics/canvas/actions";
import { createDebouncedDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import { appLogger } from "@/lib/logger";
import { desktopWith } from "./placement-fixtures";
import { epicCanvasKey } from "@/lib/persist";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
import type {
  DesktopPerWindowSnapshot,
  DesktopPerWindowStatePatch,
} from "@/lib/windows/types";
import {
  projectCanvasByTabIdForDesktop,
  projectTabsForDesktop,
} from "@/stores/epics/canvas/canvas-desktop-projection";
import {
  applyEpicCanvasDesktopProjection,
  resolveTabEpicIdentity,
  setEpicCanvasDesktopProjectionBridge,
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasState,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

/**
 * The evidence seam: B's mounted surface shows the answered owner, as the body
 * of a tile the open placed does, so the install scan establishes it as a
 * member. Every other instance has published nothing.
 */
const mountedSurfaceOwners = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/chats/chat-tile-surface-owner", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/chats/chat-tile-surface-owner")
  >()),
  readChatTileSurfaceOwner: (tile: { readonly instanceId: string }) =>
    mountedSurfaceOwners.get(tile.instanceId) ?? null,
}));

const ADDRESS: ChatOpenAddress = {
  epicId: "task-1",
  chatId: "chat-1",
  hostId: "host-1",
};
const SECOND_ADDRESS: ChatOpenAddress = { ...ADDRESS, chatId: "chat-2" };
const EXPECTED = { ownerUserId: "owner-1", publicId: "agt-public-1" };
const OWNER_A = "owner-a";
const TAB = "tab-1";
const OTHER_TAB = "tab-2";
const OTHER_TASK = "task-2";
const OTHER_TASK_TAB = "tab-3";
const B = "inst-held";
const A = "inst-foreign";

/**
 * Registered before the expectation module first files, as the desktop
 * projection subscriber is: it is notified of a write before the module's own
 * watcher is, and so sees what a reader of the first notification sees.
 */
interface Observation {
  readonly chatInstances: readonly string[];
  readonly expectationHeld: boolean;
  readonly bUnrestorable: boolean;
  readonly tabClosed: number;
}

const observer: {
  active: boolean;
  seen: Observation[];
  onNotification: ((state: EpicCanvasStore) => void) | null;
} = { active: false, seen: [], onNotification: null };

useEpicCanvasStore.subscribe((state) => {
  if (!observer.active) return;
  observer.seen.push({
    chatInstances: chatInstances(state),
    expectationHeld: readChatOpenExpectation(ADDRESS) !== null,
    bUnrestorable: isTileInstanceUnrestorable(B),
    tabClosed: closedCount(),
  });
  const hook = observer.onNotification;
  observer.onNotification = null;
  hook?.(state);
});

let toastError!: MockInstance<typeof toast.error>;
let track!: MockInstance<Analytics["track"]>;
const bridgeUpdates: DesktopPerWindowStatePatch[] = [];

function closedCount(): number {
  return track.mock.calls.filter(
    ([event]) => event === AnalyticsEvent.TabClosed,
  ).length;
}

beforeEach(() => {
  mountedSurfaceOwners.clear();
  mountedSurfaceOwners.set(B, EXPECTED.ownerUserId);
  window.localStorage.clear();
  useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(null) });
  toastError = vi.spyOn(toast, "error").mockImplementation(() => "toast");
  track = vi.spyOn(Analytics.getInstance(), "track");
  bridgeUpdates.length = 0;
  observer.active = false;
  observer.seen = [];
  observer.onNotification = null;
  useTabRecoveryHistory.setState({ entries: [], ready: true });
  resetBaseline();
});

afterEach(() => {
  setEpicCanvasDesktopProjectionBridge(null);
  vi.restoreAllMocks();
  window.localStorage.clear();
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

/** Three tabs: two of the task and one of another; the first holds a bystander. */
function resetBaseline(): void {
  __resetChatOpenExpectationsForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  const store = useEpicCanvasStore.getState();
  store.openEpicTabWithId(TAB, ADDRESS.epicId, "Task");
  store.openEpicTabWithId(OTHER_TAB, ADDRESS.epicId, "Task");
  store.openEpicTabWithId(OTHER_TASK_TAB, OTHER_TASK, "Other");
  store.openTileInTab(TAB, bystander());
}

function bystander(): EpicCanvasTileRef {
  return makeOpenableNodeRef({
    id: "spec-bystander",
    instanceId: "inst-bystander",
    type: "spec",
    name: "Bystander",
    hostId: ADDRESS.hostId,
  });
}

function chatTile(instanceId: string, owner: string | null): EpicCanvasTileRef {
  return chatTileOf(instanceId, owner, ADDRESS.chatId);
}

function chatTileOf(
  instanceId: string,
  owner: string | null,
  chatId: string,
): EpicCanvasTileRef {
  const node = makeOpenableNodeRef({
    id: chatId,
    instanceId,
    type: "chat",
    name: "Fix the build",
    hostId: ADDRESS.hostId,
  });
  return owner === null ? node : { ...node, ownerUserId: owner };
}

function chatInstances(state: EpicCanvasStore): string[] {
  return Object.values(state.canvasByTabId)
    .flatMap((canvas) => Object.values(canvas?.tilesByInstanceId ?? {}))
    .flatMap((tile) => (tile?.type === "chat" ? [tile.instanceId] : []))
    .sort();
}

function openChatInstances(): string[] {
  return chatInstances(useEpicCanvasStore.getState());
}

function openB(): void {
  useEpicCanvasStore.getState().openTileInTab(TAB, chatTile(B, null));
}

/** An open's filing at `address` whose placing call has returned having placed nothing. */
function file(address: ChatOpenAddress): void {
  const install = installChatOpenExpectation(address, EXPECTED, "agt-public-1");
  placeChatOpenTile(install, () => ({ placement: TILE_NOT_PLACED }));
}

/** Files B's expectation as an open by reference does, and returns its token. */
function fileB(checked: boolean): string {
  file(ADDRESS);
  const token = tokenOf();
  if (checked) markChatOpenExpectationChecked(ADDRESS, token);
  return token;
}

function tokenOf(): string {
  const entry = readChatOpenExpectation(ADDRESS);
  if (entry === null) throw new Error("no expectation is held");
  return entry.token;
}

function closeTile(tabId: string, instanceId: string): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const pane =
    canvas === undefined
      ? undefined
      : collectPanes(canvas.root).find((candidate) =>
          candidate.tabInstanceIds.includes(instanceId),
        );
  if (pane === undefined) throw new Error(`no open tile ${instanceId}`);
  useEpicCanvasStore.getState().closeCanvasTab(tabId, pane.id, instanceId);
}

function payloadOf(tabId: string, instanceId: string) {
  return useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
    instanceId
  ];
}

function focusOf(canvas: EpicCanvasState | undefined) {
  return canvas === undefined ? null : getCurrentNestedFocusTarget(canvas);
}

function refusalNotices(token: string): unknown[][] {
  return toastError.mock.calls.filter(
    ([message, options]) =>
      message === AGENT_NOT_CHECKED_NOTICE &&
      options?.id === `address-open-refused:${token}`,
  );
}

function useBridge(): void {
  setEpicCanvasDesktopProjectionBridge({
    update: (patch) => {
      bridgeUpdates.push(patch);
      return Promise.resolve();
    },
    readPendingLocalCanvases: () => new Map(),
    reconcileCanvases: (_incoming, correction) => {
      if (Object.keys(correction).length === 0) return;
      bridgeUpdates.push({ canvasByTabId: correction });
    },
    flush: () => Promise.resolve(),
    dispose: () => undefined,
  });
}

function echoSnapshot(): DesktopPerWindowSnapshot {
  const state = useEpicCanvasStore.getState();
  return snapshotOf({
    epicTabs: projectTabsForDesktop(state),
    activeTabId: state.activeTabId,
    canvasByTabId: projectCanvasByTabIdForDesktop(state),
  });
}

function snapshotOf(
  patch: DesktopPerWindowStatePatch,
): DesktopPerWindowSnapshot {
  const { epicTabs, activeTabId, canvasByTabId } = patch;
  if (
    epicTabs === undefined ||
    activeTabId === undefined ||
    canvasByTabId === undefined
  ) {
    throw new Error("expected a whole desktop projection");
  }
  return {
    epicTabs,
    activeTabId,
    canvasByTabId,
    landingDrafts: [],
    activeLandingDraftId: null,
  };
}

function lastUpdate(): DesktopPerWindowStatePatch {
  const last = bridgeUpdates.at(-1);
  if (last === undefined) throw new Error("the bridge was sent nothing");
  return last;
}

function ownerSerialized(patch: DesktopPerWindowStatePatch): string {
  return JSON.stringify(patch.canvasByTabId);
}

interface Arrival {
  readonly name: string;
  /** Needs the desktop bridge (and so no local persistence). */
  readonly bridge: boolean;
  /** Builds what the arrival brings, then leaves the store at the baseline with B open. */
  readonly prepare: () => void;
  readonly arrive: () => Promise<void> | void;
  /** The tab that holds A once the arrival is done. */
  readonly aTab: string;
  /** The active header tab the write left. */
  readonly activeTab: () => string | null;
}

/** Everything the store holds for A's arrival beside B, built by real actions, then taken back to the baseline. */
function withAElsewhere(capture: () => void): void {
  useEpicCanvasStore.getState().openTileInTab(TAB, chatTile(B, null));
  useEpicCanvasStore.getState().openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
  capture();
  resetBaseline();
  openB();
}

function arrivals(): Arrival[] {
  let blob = "";
  let snapshot: DesktopPerWindowSnapshot | null = null;
  let reopened: EpicCanvasState | undefined;
  let activeAtCapture: string | null = null;
  return [
    {
      name: "an ordinary open in another tab",
      bridge: false,
      prepare: () => openB(),
      arrive: () => {
        useEpicCanvasStore
          .getState()
          .openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
      },
      aTab: OTHER_TAB,
      activeTab: () => OTHER_TASK_TAB,
    },
    {
      name: "a tab holding A being resolved to the task",
      bridge: false,
      prepare: () => {
        openB();
        useEpicCanvasStore
          .getState()
          .openTileInTab(OTHER_TASK_TAB, chatTile(A, OWNER_A));
      },
      arrive: () => {
        resolveTabEpicIdentity(OTHER_TASK_TAB, OTHER_TASK, ADDRESS.epicId);
      },
      aTab: OTHER_TASK_TAB,
      activeTab: () => OTHER_TASK_TAB,
    },
    {
      name: "a closed task holding A being reopened",
      bridge: false,
      prepare: () => {
        useEpicCanvasStore
          .getState()
          .openTileInTab(OTHER_TASK_TAB, chatTile(A, OWNER_A));
        reopened = useEpicCanvasStore.getState().canvasByTabId[OTHER_TASK_TAB];
        resetBaseline();
        openB();
      },
      arrive: () => {
        if (reopened === undefined) throw new Error("no canvas to reopen");
        useEpicCanvasStore
          .getState()
          .restoreTabForRecovery(
            { tabId: "tab-reopened", epicId: ADDRESS.epicId, name: "Task" },
            reopened,
          );
      },
      aTab: "tab-reopened",
      activeTab: () => OTHER_TASK_TAB,
    },
    {
      name: "a persisted layout holding A being merged",
      bridge: false,
      prepare: () =>
        withAElsewhere(() => {
          blob = window.localStorage.getItem(epicCanvasKey(null)) ?? "";
          activeAtCapture = useEpicCanvasStore.getState().activeTabId;
        }),
      arrive: async () => {
        window.localStorage.setItem(epicCanvasKey(null), blob);
        await useEpicCanvasStore.persist.rehydrate();
      },
      aTab: OTHER_TAB,
      activeTab: () => activeAtCapture,
    },
    {
      name: "a desktop snapshot holding A being applied",
      bridge: true,
      prepare: () =>
        withAElsewhere(() => {
          snapshot = echoSnapshot();
          activeAtCapture = useEpicCanvasStore.getState().activeTabId;
        }),
      arrive: () => {
        if (snapshot === null) throw new Error("no snapshot was captured");
        applyEpicCanvasDesktopProjection(snapshot);
      },
      aTab: OTHER_TAB,
      activeTab: () => activeAtCapture,
    },
  ];
}

const PATHS = arrivals().map((arrival) => arrival.name);

describe("a tile tagged with another owner arriving at the address of a held open expectation", () => {
  describe.each([false, true])("with the entry checked: %s", (checked) => {
    it.each(PATHS)(
      "%s forfeits the entry and retires its tiles in the same published write, with one notice, A placed and focused as the write left them",
      async (name) => {
        const path = arrivals().find((arrival) => arrival.name === name);
        if (path === undefined) throw new Error(`no arrival ${name}`);
        // A fresh arrival object per test: its closures hold what it captured.
        if (path.bridge) useBridge();
        path.prepare();
        const token = fileB(checked);
        expect(openChatInstances()).toContain(B);
        const bridgeCalls = bridgeUpdates.length;
        observer.active = true;

        await path.arrive();

        observer.active = false;
        const first = observer.seen[0];
        expect(first).toEqual({
          chatInstances: [A],
          expectationHeld: false,
          bUnrestorable: true,
          tabClosed: 0,
        });
        expect(readChatOpenExpectation(ADDRESS)).toBeNull();
        expect(openChatInstances()).toEqual([A]);
        expect(isTileInstanceUnrestorable(B)).toBe(false);
        expect(payloadOf(TAB, B)).toBeUndefined();
        expect(refusalNotices(token)).toHaveLength(1);
        expect(toastError).toHaveBeenCalledTimes(1);
        expect(closedCount()).toBe(1);
        const state = useEpicCanvasStore.getState();
        expect(focusOf(state.canvasByTabId[path.aTab])?.tileInstanceId).toBe(A);
        expect(state.activeTabId).toBe(path.activeTab());
        if (path.bridge) {
          expect(bridgeUpdates.length).toBeGreaterThan(bridgeCalls);
          const update = lastUpdate();
          if (
            path.aTab === OTHER_TAB &&
            name === "a desktop snapshot holding A being applied"
          ) {
            expect(Object.keys(update.canvasByTabId ?? {})).toEqual([TAB]);
          } else {
            expect(ownerSerialized(update)).toContain(A);
          }
          expect(ownerSerialized(update)).not.toContain(B);
        }
      },
    );
  });
});

describe("the write that brings A", () => {
  it("is already ruled when an earlier subscriber, the desktop projection's, is first told of it, and what the desktop sends back never restores B", () => {
    useBridge();
    openB();
    fileB(false);
    const bridgeCalls = bridgeUpdates.length;
    observer.active = true;

    useEpicCanvasStore
      .getState()
      .openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));

    observer.active = false;
    expect(observer.seen[0]).toEqual({
      chatInstances: [A],
      expectationHeld: false,
      bUnrestorable: true,
      tabClosed: 0,
    });
    const first = bridgeUpdates.at(bridgeCalls);
    if (first === undefined) throw new Error("the bridge was sent nothing");
    expect(ownerSerialized(first)).toContain(A);
    expect(ownerSerialized(first)).not.toContain(B);

    applyEpicCanvasDesktopProjection(snapshotOf(lastUpdate()));
    applyEpicCanvasDesktopProjection(snapshotOf(lastUpdate()));

    expect(openChatInstances()).toEqual([A]);
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});

describe("an incoming layout that still holds a retired tile", () => {
  it.each(["forfeit", "refusal", "unchecked close"])(
    "does not publish B from a newer desktop snapshot after %s",
    async (retirement) => {
      vi.useFakeTimers();
      const update = vi.fn<
        (patch: DesktopPerWindowStatePatch) => Promise<void>
      >(() => Promise.resolve());
      const bridge = createDebouncedDesktopPerWindowProjectionBridge(
        { update },
        100,
      );
      try {
        openB();
        const token = fileB(false);
        const before = echoSnapshot();
        const staleCanvas = before.canvasByTabId[TAB];
        setEpicCanvasDesktopProjectionBridge(bridge);
        applyEpicCanvasDesktopProjection({ ...before, revision: 15 });

        if (retirement === "forfeit") {
          useEpicCanvasStore
            .getState()
            .openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
        } else if (retirement === "refusal") {
          const sealed = sealRefusedChatOpenExpectation(ADDRESS, token, B);
          if (sealed === null) throw new Error("the refusal was not sealed");
          useEpicCanvasStore
            .getState()
            .retireRefusedChatTiles(ADDRESS.epicId, sealed.members, TAB);
          sealed.announce();
        } else {
          closeTile(TAB, B);
        }
        expect(readChatOpenExpectation(ADDRESS)).toBeNull();
        expect(openChatInstances()).not.toContain(B);
        expect(update).not.toHaveBeenCalled();

        observer.active = true;
        const latest = retirement === "forfeit" ? echoSnapshot() : before;
        applyEpicCanvasDesktopProjection({
          ...latest,
          revision: 16,
          activeTabId: OTHER_TAB,
          canvasByTabId: { ...latest.canvasByTabId, [TAB]: staleCanvas },
        });

        expect(observer.seen.length).toBeGreaterThan(0);
        expect(
          observer.seen.every(
            ({ chatInstances }) => !chatInstances.includes(B),
          ),
        ).toBe(true);
        expect(openChatInstances()).toEqual(
          retirement === "forfeit" ? [A] : [],
        );
        expect(useEpicCanvasStore.getState().activeTabId).toBe(OTHER_TAB);
        expect(update).not.toHaveBeenCalled();
        await bridge.flush();
        expect(update).toHaveBeenCalledTimes(1);
        expect(
          JSON.stringify(update.mock.calls[0]?.[0].canvasByTabId),
        ).not.toContain(B);
      } finally {
        bridge.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("filters B from persisted hydration while applying an unrelated tab change", async () => {
    openB();
    const token = fileB(false);
    useEpicCanvasStore.getState().setActiveTab(OTHER_TAB);
    const stale = window.localStorage.getItem(epicCanvasKey(null));
    if (stale === null) throw new Error("no persisted canvas");
    const sealed = sealRefusedChatOpenExpectation(ADDRESS, token, B);
    if (sealed === null) throw new Error("the refusal was not sealed");
    useEpicCanvasStore
      .getState()
      .retireRefusedChatTiles(ADDRESS.epicId, sealed.members, TAB);
    sealed.announce();
    useEpicCanvasStore.getState().setActiveTab(TAB);

    observer.active = true;
    window.localStorage.setItem(epicCanvasKey(null), stale);
    await useEpicCanvasStore.persist.rehydrate();

    expect(observer.seen.length).toBeGreaterThan(0);
    expect(
      observer.seen.every(({ chatInstances }) => !chatInstances.includes(B)),
    ).toBe(true);
    expect(openChatInstances()).toEqual([]);
    expect(useEpicCanvasStore.getState().activeTabId).toBe(OTHER_TAB);
  });

  it("applies a canvas snapshot with no retirements without scanning tabs for retired ids", () => {
    openB();
    fileB(false);
    const snapshot = echoSnapshot();
    const entries = vi.spyOn(Object, "entries");
    try {
      applyEpicCanvasDesktopProjection({
        ...snapshot,
        revision: 16,
        activeTabId: TAB,
      });
      const state = useEpicCanvasStore.getState();
      expect(state.activeTabId).toBe(TAB);
      expect(projectCanvasByTabIdForDesktop(state)).toEqual(
        snapshot.canvasByTabId,
      );
      expect(
        entries.mock.calls.some(([value]) => value === state.tabsById),
      ).toBe(false);
    } finally {
      entries.mockRestore();
    }
  });
});

describe("retirement corrections in the desktop write queue", () => {
  function refuseB(token: string): void {
    const sealed = sealRefusedChatOpenExpectation(ADDRESS, token, B);
    if (sealed === null) throw new Error("the refusal was not sealed");
    useEpicCanvasStore
      .getState()
      .retireRefusedChatTiles(ADDRESS.epicId, sealed.members, TAB);
    sealed.announce();
  }

  it.each(["debounced", "in flight", "behind a held write"])(
    "keeps a local tile %s when a newer draft-move snapshot replays B",
    async (where) => {
      vi.useFakeTimers();
      openB();
      const token = fileB(false);
      const before = {
        ...echoSnapshot(),
        revision: 15,
        activeLandingDraftId: "moved-draft",
        landingDrafts: [
          {
            id: "moved-draft",
            content: { type: "doc", content: [] },
            selection: null,
            lastTouchedAt: 1,
            settings: null,
            workspace: null,
            closed: false,
          },
        ],
      };
      const desktop = desktopWith(before);
      try {
        refuseB(token);
        const held = desktop.holdNextWrite();
        try {
          if (where === "behind a held write") {
            void desktop.bridge.flush();
            await held.started;
          }
          useEpicCanvasStore
            .getState()
            .openTileInTab(
              TAB,
              chatTileOf("inst-ordinary", null, "chat-ordinary"),
            );
          if (where !== "debounced") void desktop.bridge.flush();
          if (where === "in flight") await held.started;
          if (where === "debounced")
            expect(desktop.update).not.toHaveBeenCalled();
          desktop.receive({
            ...before,
            revision: 16,
            activeLandingDraftId: null,
            landingDrafts: [],
          });
        } finally {
          held.release();
        }
        await desktop.bridge.flush();

        expect(desktop.savedInstances(TAB)).toContain("inst-ordinary");
        expect(desktop.savedInstances(TAB)).not.toContain(B);
        expect(desktop.saved().landingDrafts).toEqual([]);
        expect(desktop.saved().activeLandingDraftId).toBeNull();
      } finally {
        desktop.bridge.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("scrubs B from a pending edit when the incoming snapshot itself forfeits B", async () => {
    vi.useFakeTimers();
    let incoming = echoSnapshot();
    withAElsewhere(() => {
      incoming = echoSnapshot();
    });
    fileB(false);
    const desktop = desktopWith(echoSnapshot());
    try {
      useEpicCanvasStore
        .getState()
        .openTileInTab(TAB, chatTileOf("inst-ordinary", null, "chat-ordinary"));
      expect(desktop.update).not.toHaveBeenCalled();
      desktop.receive({ ...incoming, revision: 16 });
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      await desktop.bridge.flush();

      expect({
        ordinary: desktop.savedInstances(TAB).includes("inst-ordinary"),
        retired: desktop.savedInstances(TAB).includes(B),
      }).toEqual({ ordinary: true, retired: false });
    } finally {
      desktop.bridge.dispose();
      vi.useRealTimers();
    }
  });

  it("scrubs a pending B absent from the received snapshot: foreign tile", async () => {
    vi.useFakeTimers();
    useEpicCanvasStore
      .getState()
      .openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
    const before = echoSnapshot();
    resetBaseline();
    const desktop = desktopWith(before);
    try {
      openB();
      fileB(false);
      expect(desktop.update).not.toHaveBeenCalled();
      desktop.receive({ ...before, revision: 16 });
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      await desktop.bridge.flush();

      setEpicCanvasDesktopProjectionBridge(null);
      resetBaseline();
      applyEpicCanvasDesktopProjection(desktop.saved());
      expect(openChatInstances()).not.toContain(B);
    } finally {
      desktop.bridge.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps an unfinished local create under a lagged pre-create snapshot, retires it when the desktop's own later snapshot removes it, and keeps it retired on replay", async () => {
    vi.useFakeTimers();
    const lagged = echoSnapshot();
    const desktop = desktopWith(lagged);
    try {
      openB();
      fileB(false);
      const withB = echoSnapshot();
      expect(desktop.update).not.toHaveBeenCalled();

      desktop.receive({ ...lagged, revision: 16 });
      expect(readChatOpenExpectation(ADDRESS)).not.toBeNull();
      expect(openChatInstances()).toContain(B);
      await desktop.bridge.flush();
      expect(desktop.savedInstances(TAB)).toContain(B);

      desktop.receive({ ...lagged, revision: 17 });
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(openChatInstances()).not.toContain(B);
      await desktop.bridge.flush();
      expect(desktop.savedInstances(TAB)).not.toContain(B);

      desktop.receive({ ...withB, revision: 18 });
      await desktop.bridge.flush();
      expect(openChatInstances()).not.toContain(B);
      expect(desktop.savedInstances(TAB)).not.toContain(B);
    } finally {
      desktop.bridge.dispose();
      vi.useRealTimers();
    }
  });

  it("corrects a tab with no pending local edit and suppresses an ordinary echo", async () => {
    vi.useFakeTimers();
    openB();
    const token = fileB(false);
    const stale = echoSnapshot();
    refuseB(token);
    const desktop = desktopWith(stale);
    try {
      desktop.receive({ ...echoSnapshot(), revision: 16 });
      await desktop.bridge.flush();
      expect(desktop.update).not.toHaveBeenCalled();

      desktop.receive({ ...stale, revision: 17 });
      await desktop.bridge.flush();
      expect(desktop.update).toHaveBeenCalledTimes(1);
      expect(desktop.savedInstances(TAB)).not.toContain(B);
    } finally {
      desktop.bridge.dispose();
      vi.useRealTimers();
    }
  });

  it("drops a queued repair when a clean remote layout with an unrelated tile supersedes it before the flush", async () => {
    vi.useFakeTimers();
    openB();
    const token = fileB(false);
    const stale = echoSnapshot();
    refuseB(token);
    useEpicCanvasStore
      .getState()
      .openTileInTab(OTHER_TAB, chatTileOf("inst-x", null, "chat-x"));
    const clean = echoSnapshot();
    closeTile(OTHER_TAB, "inst-x");
    const desktop = desktopWith(stale);
    try {
      desktop.receive({ ...stale, revision: 17 });
      desktop.receive({ ...clean, revision: 18 });
      await desktop.bridge.flush();

      expect(desktop.update).not.toHaveBeenCalled();
      expect(desktop.savedInstances(OTHER_TAB)).toContain("inst-x");
      expect(desktop.savedInstances(TAB)).not.toContain(B);
      expect(openChatInstances()).toContain("inst-x");
    } finally {
      desktop.bridge.dispose();
      vi.useRealTimers();
    }
  });
});

it("reports a placed tile that survives retirement in the same canvas", () => {
  openB();
  fileB(false);

  const placement = useEpicCanvasStore
    .getState()
    .openTileInTab(TAB, chatTile(A, OWNER_A));

  expect(placement).toEqual({ kind: "created", instanceId: A });
  expect(openChatInstances()).toEqual([A]);
  expect(readChatOpenExpectation(ADDRESS)).toBeNull();
});

it("keeps the oldest Back/Forward payload when the incoming preview both closes and forfeits B", () => {
  const store = useEpicCanvasStore.getState();
  for (let index = 0; index < 20; index += 1) {
    const id = `previous-${index}`;
    store.openTileInTab(TAB, chatTileOf(id, null, id));
    closeTile(TAB, id);
  }
  expect(
    Object.keys(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[TAB] ?? {},
    ),
  ).toHaveLength(20);
  store.openTilePreviewInTab(TAB, chatTile(B, null));
  fileB(false);

  const placement = store.openTilePreviewInTab(TAB, chatTile(A, OWNER_A));

  expect(placement).toEqual({ kind: "created", instanceId: A });
  expect(openChatInstances()).toEqual([A]);
  expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  expect(payloadOf(TAB, B)).toBeUndefined();
  const oldest = payloadOf(TAB, "previous-0");
  if (oldest === undefined)
    throw new Error("the unrelated oldest payload was evicted");
  store.restoreClosedTilePreview(TAB, null, oldest.node);
  expect(openChatInstances()).toContain("previous-0");
});

it("discards an unplaced filing when the only tile at the address is foreign", () => {
  useEpicCanvasStore.getState().openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
  const foreignOnly = useEpicCanvasStore.getState();
  resetBaseline();
  const install = installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1");
  expect(install.kind).toBe("filed");
  // Isolate the discard decision from the canvas rule, which would already
  // forfeit the filing if this foreign canvas were published.
  const read = vi
    .spyOn(useEpicCanvasStore, "getState")
    .mockReturnValueOnce(foreignOnly);
  try {
    discardUnplacedChatOpenExpectation(install, TILE_NOT_PLACED);
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
  } finally {
    read.mockRestore();
  }
});

describe("filing an open beside a tile tagged with another owner", () => {
  it.each([OTHER_TAB, TAB])(
    "is refused when A is open in tab %s of the task, and files nothing",
    (tabId) => {
      useEpicCanvasStore.getState().openTileInTab(tabId, chatTile(A, OWNER_A));

      expect(
        installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1"),
      ).toBe(CHAT_OPEN_EXPECTATION_REFUSED);

      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    },
  );

  it("is not refused by a tile tagged with another owner in another task", () => {
    useEpicCanvasStore
      .getState()
      .openTileInTab(OTHER_TASK_TAB, chatTile(A, OWNER_A));

    expect(
      installChatOpenExpectation(ADDRESS, EXPECTED, "agt-public-1").kind,
    ).toBe("filed");
  });
});

describe("the instances an unchecked entry was held for, when A arrives", () => {
  it("includes one closed earlier: it is unrestorable and its closed payload is gone", () => {
    mountedSurfaceOwners.set("inst-held-2", EXPECTED.ownerUserId);
    openB();
    useEpicCanvasStore
      .getState()
      .openTileInTab(OTHER_TAB, chatTile("inst-held-2", null));
    fileB(false);
    closeTile(TAB, B);
    expect(payloadOf(TAB, B)?.node.instanceId).toBe(B);
    const closedBefore = closedCount();
    observer.active = true;

    useEpicCanvasStore.getState().openTileInTab(TAB, chatTile(A, OWNER_A));

    observer.active = false;
    expect(observer.seen[0]).toEqual({
      chatInstances: [A],
      expectationHeld: false,
      bUnrestorable: true,
      tabClosed: closedBefore,
    });
    expect(payloadOf(TAB, B)).toBeUndefined();
    expect(closedCount()).toBe(closedBefore + 1);
  });

  it("includes one closed in the very write that brings A when the entry's watcher has not yet been told it was open", () => {
    useEpicCanvasStore
      .getState()
      .openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
    const canvasWithA = useEpicCanvasStore.getState().canvasByTabId[OTHER_TAB];
    resetBaseline();
    const canvasWithoutB = useEpicCanvasStore.getState().canvasByTabId[TAB];
    if (canvasWithA === undefined || canvasWithoutB === undefined) {
      throw new Error("expected both canvases");
    }
    // Filed before B is open, so nothing seeds it; an earlier subscriber
    // answers the write that opens B with the one that closes it and brings A.
    const token = fileB(false);
    observer.active = true;
    observer.onNotification = () => {
      useEpicCanvasStore.setState((state) => ({
        canvasByTabId: {
          ...state.canvasByTabId,
          [TAB]: canvasWithoutB,
          [OTHER_TAB]: canvasWithA,
        },
      }));
    };

    openB();

    observer.active = false;
    expect(observer.seen.map(({ chatInstances: seen }) => seen)).toEqual([
      [B],
      [A],
    ]);
    expect(observer.seen[1]).toEqual({
      chatInstances: [A],
      expectationHeld: false,
      bUnrestorable: true,
      tabClosed: 0,
    });
    expect(refusalNotices(token)).toHaveLength(1);
  });
});

describe("a write the store rejects", () => {
  it("seals nothing: the entry, its tile and its readers are as they were", async () => {
    // A persisted layout that brings A and also repoints B's live instance to another chat.
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTileOf(B, null, "chat-other"));
    store.openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
    const rejected = window.localStorage.getItem(epicCanvasKey(null)) ?? "";
    resetBaseline();
    openB();
    const token = fileB(false);
    const diagnostic = vi
      .spyOn(appLogger, "error")
      .mockImplementation(() => {});
    window.localStorage.setItem(epicCanvasKey(null), rejected);
    observer.active = true;

    await useEpicCanvasStore.persist.rehydrate();

    observer.active = false;
    expect(diagnostic).toHaveBeenCalledTimes(1);
    expect(readChatOpenExpectation(ADDRESS)?.token).toBe(token);
    expect(openChatInstances()).toEqual([B]);
    expect(isTileInstanceUnrestorable(B)).toBe(false);
    expect(observer.seen.every((seen) => seen.expectationHeld)).toBe(true);
    expect(toastError).not.toHaveBeenCalled();
    expect(closedCount()).toBe(0);
  });
});

describe("one write bringing tiles tagged with another owner to two addresses", () => {
  it("forfeits both entries, retires both chats' tiles, and counts each closed tile once", () => {
    useBridge();
    const second = "inst-held-2";
    mountedSurfaceOwners.set(second, EXPECTED.ownerUserId);
    const store = useEpicCanvasStore.getState();
    store.openTileInTab(TAB, chatTile(B, null));
    store.openTileInTab(TAB, chatTileOf(second, null, SECOND_ADDRESS.chatId));
    store.openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
    store.openTileInTab(
      OTHER_TAB,
      chatTileOf("inst-foreign-2", OWNER_A, SECOND_ADDRESS.chatId),
    );
    const snapshot = echoSnapshot();
    resetBaseline();
    openB();
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTileOf(second, null, SECOND_ADDRESS.chatId));
    const first = fileB(false);
    file(SECOND_ADDRESS);
    const secondEntry = readChatOpenExpectation(SECOND_ADDRESS);
    if (secondEntry === null) throw new Error("the second open was not filed");

    applyEpicCanvasDesktopProjection(snapshot);

    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    expect(readChatOpenExpectation(SECOND_ADDRESS)).toBeNull();
    expect(openChatInstances()).toEqual(["inst-foreign", "inst-foreign-2"]);
    expect(refusalNotices(first)).toHaveLength(1);
    expect(refusalNotices(secondEntry.token)).toHaveLength(1);
    expect(toastError).toHaveBeenCalledTimes(2);
    expect(closedCount()).toBe(2);
  });
});

describe("a late arrival at the address of a forfeited entry", () => {
  it("touches nothing: not the entry, the canvas or a notice, and not a later filing's entry", () => {
    mountedSurfaceOwners.set("inst-later", EXPECTED.ownerUserId);
    openB();
    const token = fileB(false);
    useEpicCanvasStore
      .getState()
      .openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();
    closeTile(OTHER_TAB, A);
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-later", null));
    file(ADDRESS);
    const later = tokenOf();
    const canvases = useEpicCanvasStore.getState().canvasByTabId;
    const notices = toastError.mock.calls.length;

    markChatOpenExpectationChecked(ADDRESS, token);
    reissueCheckedChatOpenExpectation(ADDRESS, token);
    const sealed = sealRefusedChatOpenExpectation(ADDRESS, token, "inst-later");

    expect(sealed).toBeNull();
    expect(readChatOpenExpectation(ADDRESS)).toMatchObject({
      token: later,
      checked: false,
    });
    expect(useEpicCanvasStore.getState().canvasByTabId).toBe(canvases);
    expect(toastError).toHaveBeenCalledTimes(notices);
  });
});

describe("the token a filing holds while its open places the tile", () => {
  const PLACED = { placement: { kind: "created", instanceId: B } } as const;

  it("is gone once the placing call throws, so a tile opened later is not retired", () => {
    const install = installChatOpenExpectation(
      ADDRESS,
      EXPECTED,
      "agt-public-1",
    );
    expect(() =>
      placeChatOpenTile(install, () => {
        throw new Error("the open failed");
      }),
    ).toThrow("the open failed");
    useEpicCanvasStore
      .getState()
      .openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
    expect(readChatOpenExpectation(ADDRESS)).toBeNull();

    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB, chatTile("inst-later", null));

    expect(openChatInstances()).toEqual([A, "inst-later"].sort());
  });

  it("survives a forfeit inside the placing call without a receipt: the tile placed after it is an ordinary arrival, kept, with no second notice", () => {
    const install = installChatOpenExpectation(
      ADDRESS,
      EXPECTED,
      "agt-public-1",
    );
    const token = tokenOf();

    const placed = placeChatOpenTile(install, () => {
      useEpicCanvasStore
        .getState()
        .openTileInTab(OTHER_TAB, chatTile(A, OWNER_A));
      expect(readChatOpenExpectation(ADDRESS)).toBeNull();
      expect(refusalNotices(token)).toHaveLength(1);
      observer.active = true;
      openB();
      observer.active = false;
      return PLACED;
    });

    expect(placed).toBe(PLACED);
    expect(observer.seen[0]?.chatInstances).toEqual([A, B].sort());
    expect(openChatInstances()).toEqual([A, B].sort());
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});

describe("a canvas write while no entry is held and no filing is placing", () => {
  /** Whether the expectation module read an open tab's canvas out of the record the write carried. */
  function walkedByTheModule(): boolean {
    const walks: string[] = [];
    const watched = new Proxy(
      { ...useEpicCanvasStore.getState().canvasByTabId },
      {
        get: (target, key, receiver) => {
          if (key === TAB) walks.push(new Error("read").stack ?? "");
          const value: unknown = Reflect.get(target, key, receiver);
          return value;
        },
      },
    );
    useEpicCanvasStore.setState({ canvasByTabId: watched });
    return walks.some((stack) => stack.includes("chat-open-expectations"));
  }

  it("is not scanned for tiles at an address, and is once an entry is held", () => {
    fileB(false);
    __resetChatOpenExpectationsForTests();
    expect(walkedByTheModule()).toBe(false);

    fileB(false);

    expect(walkedByTheModule()).toBe(true);
  });
});

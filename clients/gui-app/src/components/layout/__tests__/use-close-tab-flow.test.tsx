import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import {
  useCloseTabFlow,
  useCloseTabsAfter,
} from "@/components/layout/dialogs/use-close-tab-flow";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import {
  applyLandingHostDocument,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  browserLandingDraftKey,
  installBrowserDraftOwner,
} from "@/stores/home/__tests__/browser-draft-storage.fixture";
import { bindLandingAdoptionHost } from "@/lib/drafts/draft-mirror-coordinator";
import {
  landingDocument,
  OWNER_HOST_ID,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { useTabsStore } from "@/stores/tabs/store";
import { useTabVisualOrderStore } from "@/stores/tabs/tab-visual-order-store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { tabItemId, tabRefKey } from "@/stores/tabs/layout";
import { tabResolveIntent } from "@/stores/tabs/registry";
import {
  registerTabCloseLockPredicate,
  resetTabStructuralLockForTesting,
} from "@/stores/tabs/tab-structural-lock";
import { executeTabSplitCommand } from "@/stores/tabs/tab-split-commands";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
import * as TabNav from "@/lib/tab-navigation";
import * as TabRegistry from "@/stores/tabs/registry";
import type { HeaderTab } from "@/stores/tabs/types";

installTabSyncCoordinator({ readyPromise: Promise.resolve() });

const routerState = vi.hoisted(() => ({ pathname: "/" }));
const mockUnsynced = vi.hoisted(() => ({
  epicIds: new Set<string>(),
}));
const navigateSpy = vi.hoisted(() => vi.fn());
const requestCloseWindowSpy = vi.hoisted(() =>
  vi.fn((_windowId: string) => Promise.resolve()),
);
const windowsBridgeState = vi.hoisted(() => ({
  bridge: null as {
    readonly windowId: string;
    readonly requestClose: typeof requestCloseWindowSpy;
  } | null,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateSpy,
  useRouter: () => ({
    state: {
      location: {
        get pathname() {
          return routerState.pathname;
        },
      },
    },
  }),
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string } }) => unknown;
  }) => select({ location: { pathname: routerState.pathname } }),
}));

vi.mock("@/providers/windows-bridge-context", () => ({
  useWindowsBridge: () => windowsBridgeState.bridge,
}));

// `peek` / `getEpicSessionHandleHostId` are here because the epic tab's
// `build()` now PROJECTS the serving host off this registry. A partial mock of
// this module therefore reaches the tab projection, and every close flow in
// this file runs through `getHeaderTabs()`. `peek: () => null` is the honest
// answer for a harness with no live session: the tab gets `hostId: null` and
// its consumers fall back to the app-wide client.
vi.mock("@/lib/registries/epic-session-registry", () => ({
  epicHasUnsyncedEdits: (epicId: string) => mockUnsynced.epicIds.has(epicId),
  releaseOpenEpicSessionIfUnused: () => undefined,
  getOpenEpicRegistry: () => ({
    subscribe: () => () => undefined,
    peek: () => null,
  }),
  getEpicSessionHandleHostId: () => null,
  getEpicSessionHostId: () => null,
}));

function resetStores(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  bindLandingAdoptionHost(null);
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useTabRecoveryHistory.setState({ entries: [], ready: true });
  useTabVisualOrderStore.setState({ keys: null });
  useAnchoredDraftStore.getState().clearDrafts();
  mockUnsynced.epicIds.clear();
}

function epicHeaderTab(epicId: string, tabId: string, name: string): HeaderTab {
  return {
    kind: "epic",
    id: tabId,
    epicId,
    hostId: null,
    name,
    route: `/epics/${epicId}/${tabId}`,
    icon: null,
    canClose: true,
    canDuplicate: true,
    canOpenInNewWindow: true,
    appearance: null,
  };
}

function seedThreeTabs() {
  const a = useEpicCanvasStore.getState().openEpicTab("epic-a", "Alpha");
  const b = useEpicCanvasStore.getState().openEpicTab("epic-b", "Beta");
  const c = useEpicCanvasStore.getState().openEpicTab("epic-c", "Gamma");
  const refA = { kind: "epic" as const, id: a };
  const refB = { kind: "epic" as const, id: b };
  const refC = { kind: "epic" as const, id: c };
  const refs = [refA, refB, refC];
  useTabsStore.setState({
    version: 2,
    items: refs.map((ref) => ({
      kind: "tab" as const,
      id: tabItemId(ref),
      ref,
    })),
    activeItemId: tabItemId(refA),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
  routerState.pathname = `/epics/epic-a/${a}`;
  return { a, b, c, refA, refB, refC };
}

/** A comment half written in an artifact the task's tab `tabId` shows. */
function writeCommentIn(tabId: string, epicId: string): void {
  useEpicCanvasStore.getState().openTileInTab(tabId, {
    id: "spec-commented",
    instanceId: "inst-commented",
    type: "spec",
    name: "Spec",
    hostId: "host-A",
  });
  useAnchoredDraftStore.getState().setDraft(epicId, {
    draftId: "draft-1",
    tileId: "inst-commented",
    artifactId: "spec-commented",
    artifactType: "file",
    anchor: { kind: "artifact" },
    quotedText: "",
    rect: { x: 10, y: 10, width: 100, height: 20 },
    selection: null,
    retargeted: false,
    content: { type: "doc", content: [{ type: "text", text: "half" }] },
  });
}

function CloseTabHarness(props: { readonly tab: HeaderTab }) {
  const flow = useCloseTabFlow();
  return (
    <button
      type="button"
      data-testid="close-tab"
      onClick={() => flow.requestCloseTab(props.tab)}
    >
      close tab
    </button>
  );
}

function draftHeaderTab(draftId: string): HeaderTab {
  return {
    kind: "draft",
    id: draftId,
    route: `/draft/${draftId}`,
    name: "Start Page",
    icon: null,
    canDuplicate: false,
    canOpenInNewWindow: false,
    appearance: null,
  };
}

describe("useCloseTabFlow", () => {
  beforeEach(() => {
    routerState.pathname = "/";
    navigateSpy.mockReset();
    requestCloseWindowSpy.mockClear();
    windowsBridgeState.bridge = null;
    mockUnsynced.epicIds.clear();
    resetStores();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    resetTabStructuralLockForTesting();
    resetStores();
  });

  it("closing the active tab focuses the picked neighbor via navigateToTabIntent", () => {
    const a = useEpicCanvasStore.getState().openEpicTab("epic-a", "Alpha");
    const b = useEpicCanvasStore.getState().openEpicTab("epic-b", "Beta");
    routerState.pathname = `/epics/epic-b/${b}`;
    const spy = vi.spyOn(TabNav, "navigateToTabIntent").mockReturnValue();

    const { result } = renderHook(() => useCloseTabFlow());
    act(() => {
      result.current.closeActiveTab();
    });

    // The closed tab is gone from the canvas.
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(b);
    // Focus moves to the previous-ordered tab through the seam.
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toMatchObject({
      kind: "epic",
      tabId: a,
      epicId: "epic-a",
    });
  });

  it("closes the desktop window instead of removing its only blank Start Page", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    routerState.pathname = `/draft/${draftId}`;
    windowsBridgeState.bridge = {
      windowId: "window-b",
      requestClose: requestCloseWindowSpy,
    };

    const { result } = renderHook(() => useCloseTabFlow());
    act(() => {
      result.current.requestCloseTab(draftHeaderTab(draftId));
    });

    expect(requestCloseWindowSpy).toHaveBeenCalledExactlyOnceWith("window-b");
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it("keeps the recreate-Start-Page flow for a lone non-empty draft", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftContent(
      draftId,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Keep me" }] },
        ],
      },
      null,
    );
    routerState.pathname = `/draft/${draftId}`;
    windowsBridgeState.bridge = {
      windowId: "window-b",
      requestClose: requestCloseWindowSpy,
    };

    const { result } = renderHook(() => useCloseTabFlow());
    act(() => {
      result.current.requestCloseTab(draftHeaderTab(draftId));
    });

    expect(requestCloseWindowSpy).not.toHaveBeenCalled();
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(useLandingDraftStore.getState().drafts[0].closed).toBe(true);
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/" });
  });

  it("does not mistake an image-only draft for a blank Start Page", () => {
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftContent(
      draftId,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "imageAttachment",
                attrs: {
                  id: "image-1",
                  fileName: "reference.png",
                  hash: "image-hash",
                  mimeType: "image/png",
                  size: 42,
                },
              },
            ],
          },
        ],
      },
      null,
    );
    routerState.pathname = `/draft/${draftId}`;
    windowsBridgeState.bridge = {
      windowId: "window-b",
      requestClose: requestCloseWindowSpy,
    };

    const { result } = renderHook(() => useCloseTabFlow());
    act(() => {
      result.current.requestCloseTab(draftHeaderTab(draftId));
    });

    expect(requestCloseWindowSpy).not.toHaveBeenCalled();
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(useLandingDraftStore.getState().drafts[0].closed).toBe(true);
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/" });
  });

  it("closes a recreated blank Start Page on the next close gesture", () => {
    const epicId = useEpicCanvasStore
      .getState()
      .openEpicTab("epic-only", "Only task");
    routerState.pathname = `/epics/epic-only/${epicId}`;
    windowsBridgeState.bridge = {
      windowId: "window-b",
      requestClose: requestCloseWindowSpy,
    };
    const { result, rerender } = renderHook(() => useCloseTabFlow());

    act(() => {
      result.current.closeActiveTab();
    });
    expect(requestCloseWindowSpy).not.toHaveBeenCalled();
    expect(navigateSpy).toHaveBeenCalledWith({ to: "/" });

    const recreatedDraftId = useLandingDraftStore.getState().createDraft(null);
    routerState.pathname = `/draft/${recreatedDraftId}`;
    rerender();
    act(() => {
      result.current.closeActiveTab();
    });

    expect(requestCloseWindowSpy).toHaveBeenCalledExactlyOnceWith("window-b");
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
  });

  it("closes the route-backed tab when a split focuses its fillable half", () => {
    // "Add tab to new split view" lands focus on the EMPTY half, so the split
    // keeps `focusedSide: "right"` with `routeBackingSide: "left"` - the one
    // state where the two diverge, because a side that holds no tab can never
    // back the route. `selectHostFocusedRef` reads null there, so gating the
    // close on it made Cmd+W silently do nothing right after the split command.
    const a = useEpicCanvasStore.getState().openEpicTab("epic-a", "Alpha");
    routerState.pathname = `/epics/epic-a/${a}`;

    expect(executeTabSplitCommand("add", { kind: "epic", id: a })).toBe(true);
    const split = useTabsStore.getState().items[0];
    expect(split).toMatchObject({
      kind: "split",
      left: { kind: "tab", ref: { kind: "epic", id: a } },
      right: { kind: "empty" },
      focusedSide: "right",
      routeBackingSide: "left",
    });
    expect(selectHostFocusedRef(useTabsStore.getState())).toBeNull();

    const { result } = renderHook(() => useCloseTabFlow());
    act(() => {
      result.current.closeActiveTab();
    });

    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(a);
  });

  it("does not call navigateToTabIntent when closing a non-active tab", () => {
    const a = useEpicCanvasStore.getState().openEpicTab("epic-a", "Alpha");
    const b = useEpicCanvasStore.getState().openEpicTab("epic-b", "Beta");
    routerState.pathname = `/epics/epic-a/${a}`;
    const spy = vi.spyOn(TabNav, "navigateToTabIntent").mockReturnValue();

    const { result } = renderHook(() => useCloseTabFlow());
    act(() => {
      result.current.requestCloseTab({
        kind: "epic",
        id: b,
        epicId: "epic-b",
        hostId: null,
        name: "Beta",
        route: `/epics/epic-b/${b}`,
        icon: null,
        canClose: true,
        canDuplicate: true,
        canOpenInNewWindow: true,
        appearance: null,
      });
    });

    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(b);
    expect(spy).not.toHaveBeenCalled();
  });

  it("keeps every member of the invoked split when closing other strip items", () => {
    const a = useEpicCanvasStore.getState().openEpicTab("epic-a", "Alpha");
    const b = useEpicCanvasStore.getState().openEpicTab("epic-b", "Beta");
    const c = useEpicCanvasStore.getState().openEpicTab("epic-c", "Gamma");
    useTabsStore.setState({
      version: 2,
      items: [
        {
          kind: "split",
          id: "split-ab",
          left: { kind: "tab", ref: { kind: "epic", id: a } },
          right: { kind: "tab", ref: { kind: "epic", id: b } },
          focusedSide: "left",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
        { kind: "tab", id: `tab:epic:${c}`, ref: { kind: "epic", id: c } },
      ],
      activeItemId: "split-ab",
      stripOrder: [
        { kind: "epic", id: a },
        { kind: "epic", id: b },
        { kind: "epic", id: c },
      ],
      systemTabs: { history: null, settings: null },
    });
    const spy = vi.spyOn(TabNav, "navigateToTabIntent").mockReturnValue();
    const { result } = renderHook(() => useCloseTabFlow());

    act(() => {
      result.current.closeOtherTabs({
        kind: "epic",
        id: a,
        epicId: "epic-a",
        hostId: null,
        name: "Alpha",
        route: `/epics/epic-a/${a}`,
        icon: null,
        canClose: true,
        canDuplicate: true,
        canOpenInNewWindow: true,
        appearance: null,
      });
    });

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([a, b]);
    expect(useTabsStore.getState().items).toEqual([
      expect.objectContaining({ id: "split-ab", kind: "split" }),
    ]);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it.each([OWNER_HOST_ID, "placement-host"])(
    "keeps a pending draft closed from Close Other Tabs through reload and placement on %s",
    async (placement) => {
      installBrowserDraftOwner(crypto.randomUUID());
      const kept = useEpicCanvasStore
        .getState()
        .openEpicTab("kept-epic", "Kept");
      const other = useEpicCanvasStore
        .getState()
        .openEpicTab("other-epic", "Other");
      const document = landingDocument(
        "pending-draft",
        1,
        "Pending draft text",
      );
      const ref = { kind: "draft" as const, id: document.draftId };
      useLandingDraftStore.setState({
        omittedDrafts: new Map([
          [
            ref.id,
            {
              id: ref.id,
              adoptionHostId: OWNER_HOST_ID,
              closed: false,
              closedOnThisDevice: false,
            },
          ],
        ]),
      });
      const refs = [
        { kind: "epic" as const, id: kept },
        { kind: "epic" as const, id: other },
        ref,
      ];
      useTabsStore.setState({
        items: refs.map((entry) => ({
          kind: "tab",
          id: tabItemId(entry),
          ref: entry,
        })),
        stripOrder: refs,
        activeItemId: tabItemId(refs[0]),
      });
      const { result } = renderHook(() => useCloseTabFlow());
      act(() =>
        result.current.closeOtherTabs(epicHeaderTab("kept-epic", kept, "Kept")),
      );
      expect(useTabsStore.getState().stripOrder).toEqual([refs[0]]);
      expect(
        useLandingDraftStore.getState().omittedDrafts.get(ref.id)?.closed,
      ).toBe("requested");

      const saved = window.localStorage.getItem(browserLandingDraftKey());
      if (saved === null) throw new Error("the pending close was not saved");
      useLandingDraftStore.setState(
        useLandingDraftStore.getInitialState(),
        true,
      );
      window.localStorage.setItem(browserLandingDraftKey(), saved);
      await useLandingDraftStore.persist.rehydrate();
      expect(
        useLandingDraftStore.getState().omittedDrafts.get(ref.id)?.closed,
      ).toBe("requested");

      applyLandingHostDocument(document, document.portable.content);
      expect(useTabsStore.getState().stripOrder).toEqual([refs[0]]);
      bindLandingAdoptionHost(placement);
      const row = useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === ref.id);
      expect(row).toMatchObject({
        closed: true,
        content: document.portable.content,
      });
      expect(row?.pendingView).toBeUndefined();
      expect(row?.generation).toBe(placement === OWNER_HOST_ID ? 1 : 0);
      expect(useTabsStore.getState().stripOrder).toEqual([refs[0]]);
    },
  );

  it("closes only the tabs after the target and keeps its split partner and the tabs before it", () => {
    const epics = useEpicCanvasStore.getState();
    const before = epics.openEpicTab("epic-x", "Xray");
    const a = epics.openEpicTab("epic-a", "Alpha");
    const b = epics.openEpicTab("epic-b", "Beta");
    const c = epics.openEpicTab("epic-c", "Gamma");
    const d = epics.openEpicTab("epic-d", "Delta");
    useTabsStore.setState({
      version: 2,
      items: [
        {
          kind: "tab",
          id: `tab:epic:${before}`,
          ref: { kind: "epic", id: before },
        },
        {
          kind: "split",
          id: "split-ab",
          left: { kind: "tab", ref: { kind: "epic", id: a } },
          right: { kind: "tab", ref: { kind: "epic", id: b } },
          focusedSide: "left",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
        { kind: "tab", id: `tab:epic:${c}`, ref: { kind: "epic", id: c } },
        { kind: "tab", id: `tab:epic:${d}`, ref: { kind: "epic", id: d } },
      ],
      activeItemId: `tab:epic:${before}`,
      stripOrder: [before, a, b, c, d].map((id) => ({ kind: "epic", id })),
      systemTabs: { history: null, settings: null },
    });
    const navigate = vi.spyOn(TabNav, "navigateToTabIntent").mockReturnValue();
    const { result } = renderHook(() => useCloseTabsAfter());

    act(() => {
      result.current(epicHeaderTab("epic-a", a, "Alpha"));
    });

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([before, a, b]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("navigates once to the target when the active tab was after it", () => {
    const epics = useEpicCanvasStore.getState();
    const target = epics.openEpicTab("epic-a", "Alpha");
    const active = epics.openEpicTab("epic-b", "Beta");
    const refs = [target, active].map((id) => ({
      kind: "epic" as const,
      id,
    }));
    useTabsStore.setState({
      version: 2,
      items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
      activeItemId: tabItemId(refs[1]),
      stripOrder: refs,
      systemTabs: { history: null, settings: null },
    });
    const navigate = vi.spyOn(TabNav, "navigateToTabIntent").mockReturnValue();
    const targetTab = epicHeaderTab("epic-a", target, "Alpha");
    const { result } = renderHook(() => useCloseTabsAfter());

    act(() => {
      result.current(targetTab);
    });

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([target]);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate.mock.calls[0][1]).toEqual(tabResolveIntent(targetTab));
  });

  it("leaves a close-locked active tab after the target open and in view", () => {
    const epics = useEpicCanvasStore.getState();
    const target = epics.openEpicTab("epic-a", "Alpha");
    const locked = epics.openEpicTab("epic-b", "Beta");
    const closable = epics.openEpicTab("epic-c", "Gamma");
    const refs = [target, locked, closable].map((id) => ({
      kind: "epic" as const,
      id,
    }));
    useTabsStore.setState({
      version: 2,
      items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
      activeItemId: tabItemId(refs[1]),
      stripOrder: refs,
      systemTabs: { history: null, settings: null },
    });
    const navigate = vi.spyOn(TabNav, "navigateToTabIntent").mockReturnValue();
    registerTabCloseLockPredicate((ref) => ref.id === locked);
    const { result } = renderHook(() => useCloseTabsAfter());

    act(() => {
      result.current(epicHeaderTab("epic-a", target, "Alpha"));
    });

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([
      target,
      locked,
    ]);
    // The locked tab is still the one on screen, so nothing moves the view.
    expect(navigate).not.toHaveBeenCalled();
  });

  it("follows the order the strip draws when the Activity view reorders it", () => {
    const epics = useEpicCanvasStore.getState();
    const first = epics.openEpicTab("epic-a", "Alpha");
    const second = epics.openEpicTab("epic-b", "Beta");
    const third = epics.openEpicTab("epic-c", "Gamma");
    const refs = [first, second, third].map((id) => ({
      kind: "epic" as const,
      id,
    }));
    useTabsStore.setState({
      version: 2,
      items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
      activeItemId: tabItemId(refs[0]),
      stripOrder: refs,
      systemTabs: { history: null, settings: null },
    });
    // Drawn third, first, second: only the second is after the first.
    useTabVisualOrderStore.setState({
      keys: [third, first, second].map((id) => tabRefKey({ kind: "epic", id })),
    });
    vi.spyOn(TabNav, "navigateToTabIntent").mockReturnValue();
    const { result } = renderHook(() => useCloseTabsAfter());

    act(() => {
      result.current(epicHeaderTab("epic-a", first, "Alpha"));
    });

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([first, third]);
  });

  it("keeps a Settings split with an empty side when closing tabs below a task", () => {
    const taskId = useEpicCanvasStore.getState().openEpicTab("epic-a", "Alpha");
    const taskRef = { kind: "epic" as const, id: taskId };
    useTabsStore.setState({
      version: 2,
      items: [{ kind: "tab", id: tabItemId(taskRef), ref: taskRef }],
      activeItemId: tabItemId(taskRef),
      stripOrder: [taskRef],
      systemTabs: { history: null, settings: null },
    });
    useTabsStore.getState().openSystemTab({
      kind: "settings",
      name: "Settings",
      lastPath: "/settings/general",
    });
    useTabsStore.setState((state) => ({
      ...state,
      systemTabs: {
        ...state.systemTabs,
        settings: {
          id: "settings",
          kind: "settings",
          name: "Settings",
          lastPath: "/settings/general",
          openedAsTab: true,
        },
      },
    }));
    const settingsRef = { kind: "settings" as const, id: "settings" };
    useTabsStore.getState().createEmptySplit({
      ref: settingsRef,
      splitId: "split-settings-empty",
      populatedSide: "left",
      focusedSide: "left",
      leftRatio: 0.5,
    });

    const { result } = renderHook(() => useCloseTabsAfter());
    act(() => {
      result.current(epicHeaderTab("epic-a", taskId, "Alpha"));
    });

    expect(useTabsStore.getState().items).toContainEqual(
      expect.objectContaining({
        id: "split-settings-empty",
        kind: "split",
        left: { kind: "tab", ref: settingsRef },
        right: { kind: "empty" },
      }),
    );
    expect(useTabsStore.getState().systemTabs.settings).toMatchObject({
      openedAsTab: true,
    });
  });

  it("records closing the other tabs as one recovery entry", () => {
    const { a, b, c, refA } = seedThreeTabs();

    const { result } = renderHook(() => useCloseTabFlow());
    act(() => {
      result.current.closeOtherTabs(epicHeaderTab("epic-a", a, "Alpha"));
    });

    expect(useTabRecoveryHistory.getState().entries).toHaveLength(1);
    const recovery = useTabRecoveryHistory.getState().entries.at(0);
    if (recovery === undefined) {
      throw new Error("expected one bulk header recovery entry");
    }
    expect(recovery.bulk).toBe(true);
    expect(
      new Set(
        recovery.items.flatMap((item) =>
          item.kind === "epic" ? [item.tab.tabId] : [],
        ),
      ),
    ).toEqual(new Set([b, c]));
    expect(useTabsStore.getState().stripOrder).toEqual([refA]);
  });

  it("closes a tab with unsynced edits silently when closing the other tabs", () => {
    const { a, refA } = seedThreeTabs();
    mockUnsynced.epicIds.add("epic-b");
    const warn = vi.spyOn(toast, "warning").mockReturnValue("toast-id");

    const { result } = renderHook(() => useCloseTabFlow());
    act(() => {
      result.current.closeOtherTabs(epicHeaderTab("epic-a", a, "Alpha"));
    });

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([a]);
    expect(useTabsStore.getState().stripOrder).toEqual([refA]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("closes the tabs after the target silently, unsynced ones included, but never a close-locked one", () => {
    const { a, c, refA, refC } = seedThreeTabs();
    mockUnsynced.epicIds.add("epic-b");
    mockUnsynced.epicIds.add("epic-c");
    registerTabCloseLockPredicate((ref) => ref.id === c);
    const warn = vi.spyOn(toast, "warning").mockReturnValue("toast-id");
    vi.spyOn(TabNav, "navigateToTabIntent").mockReturnValue();

    const { result } = renderHook(() => useCloseTabsAfter());
    act(() => {
      result.current(epicHeaderTab("epic-a", a, "Alpha"));
    });

    // Beta held unsynced edits and closed; the structurally locked Gamma stays.
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([a, c]);
    expect(useTabsStore.getState().stripOrder).toEqual([refA, refC]);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    {
      control: "closing it",
      close: () => {
        const { result } = renderHook(() => useCloseTabFlow());
        return (b: string) =>
          result.current.requestCloseTab(epicHeaderTab("epic-b", b, "Beta"));
      },
      left: ["a", "c"],
    },
    {
      control: "closing the other tabs",
      close: () => {
        const { result } = renderHook(() => useCloseTabFlow());
        return (_b: string, a: string) =>
          result.current.closeOtherTabs(epicHeaderTab("epic-a", a, "Alpha"));
      },
      left: ["a"],
    },
    {
      control: "closing the tabs after one",
      close: () => {
        const { result } = renderHook(() => useCloseTabsAfter());
        return (_b: string, a: string) =>
          result.current(epicHeaderTab("epic-a", a, "Alpha"));
      },
      left: ["a"],
    },
  ])(
    "asks before $control drops a half-written comment, and closes no tab on Cancel",
    ({ close, left }) => {
      const tabs = seedThreeTabs();
      writeCommentIn(tabs.b, "epic-b");
      vi.spyOn(TabNav, "navigateToTabIntent").mockReturnValue();
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      const press = close();
      const openTabs = () => useEpicCanvasStore.getState().openTabOrder;

      act(() => press(tabs.b, tabs.a));

      expect(confirm).toHaveBeenCalledOnce();
      expect(openTabs()).toEqual([tabs.a, tabs.b, tabs.c]);

      confirm.mockReturnValue(true);
      act(() => press(tabs.b, tabs.a));

      expect(openTabs()).toEqual(
        left.map((name) => (name === "a" ? tabs.a : tabs.c)),
      );
    },
  );

  it("blurs a focused canvas note before closing its tab, without a dialog", () => {
    const { a, b, c } = seedThreeTabs();
    let openAtBlur: ReadonlyArray<string> = [];
    render(
      <>
        <CloseTabHarness tab={epicHeaderTab("epic-a", a, "Alpha")} />
        <textarea
          data-canvas-note-text=""
          onBlur={() => {
            openAtBlur = useEpicCanvasStore.getState().openTabOrder;
            mockUnsynced.epicIds.add("epic-a");
          }}
        />
      </>,
    );
    act(() => screen.getByRole("textbox").focus());
    fireEvent.click(screen.getByTestId("close-tab"));

    expect(openAtBlur).toEqual([a, b, c]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([b, c]);
  });

  it("closes the active tab with unsynced edits at once: no dialog, no toast, no device-copy discard", () => {
    const { a, b, c, refB, refC } = seedThreeTabs();
    mockUnsynced.epicIds.add("epic-a");
    const warn = vi.spyOn(toast, "warning").mockReturnValue("toast-id");

    render(<CloseTabHarness tab={epicHeaderTab("epic-a", a, "Alpha")} />);
    fireEvent.click(screen.getByTestId("close-tab"));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([b, c]);
    expect(useTabsStore.getState().stripOrder).toEqual([refB, refC]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("neither closes, captures a neighbor nor navigates on a single close of the close-locked active tab", () => {
    const { a, b, c } = seedThreeTabs();
    registerTabCloseLockPredicate((ref) => ref.id === a);
    const navigate = vi.spyOn(TabNav, "navigateToTabIntent").mockReturnValue();
    // The neighbor capture is what asks whether the closing tab is on screen.
    const capture = vi.spyOn(TabRegistry, "tabMatchesPath");
    const { result } = renderHook(() => useCloseTabFlow());

    act(() => {
      result.current.requestCloseTab(epicHeaderTab("epic-a", a, "Alpha"));
    });

    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([a, b, c]);
    expect(capture).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it("keeps a close-locked tab with unsynced edits when closing the other tabs, and closes the rest", () => {
    const { a, b, refA, refB } = seedThreeTabs();
    mockUnsynced.epicIds.add("epic-a");
    registerTabCloseLockPredicate((ref) => ref.id === a);
    const warn = vi.spyOn(toast, "warning").mockReturnValue("toast-id");

    const { result } = renderHook(() => useCloseTabFlow());
    act(() => {
      result.current.closeOtherTabs(epicHeaderTab("epic-b", b, "Beta"));
    });

    expect(useTabsStore.getState().stripOrder).toEqual([refA, refB]);
    expect(warn).not.toHaveBeenCalled();
  });
});

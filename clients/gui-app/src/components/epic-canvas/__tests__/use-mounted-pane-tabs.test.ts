import { afterEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  MOUNTED_PANE_HTML_CAP,
  MOUNTED_PANE_TAB_LRU_CAP,
  useMountedPaneTabs,
  type UseMountedPaneTabsInput,
} from "@/components/epic-canvas/canvas/use-mounted-pane-tabs";
import {
  setTileVideoFloating,
  useFloatingVideoTilesStore,
} from "@/stores/epics/canvas/floating-video-tiles-store";
import { RETAINED_PANE_CHAT_CAP } from "@/stores/epics/canvas/retained-pane-chats";
import type { EpicCanvasTileRef, TilePane } from "@/stores/epics/canvas/types";

/** A generic LRU-eligible (non-terminal, non-chat) tab kind. */
function specTab(n: number): EpicCanvasTileRef {
  return {
    id: `spec-${n}`,
    instanceId: `inst-spec-${n}`,
    type: "spec",
    name: `Spec ${n}`,
    hostId: "host-A",
  };
}

/** A tab whose body runs page script: an html artifact or a canvas board. */
function scriptedTab(kind: "html" | "canvas", n: number): EpicCanvasTileRef {
  return {
    id: `${kind}-${n}`,
    instanceId: `inst-${kind}-${n}`,
    type: kind,
    name: `${kind} ${n}`,
    hostId: "host-A",
  };
}

/** A file tab: a video file's body is what floats in picture-in-picture. */
function fileTab(n: number): EpicCanvasTileRef {
  return {
    id: `file-${n}`,
    instanceId: `inst-file-${n}`,
    type: "file",
    name: `File ${n}`,
    hostId: "host-A",
  };
}

function chatTab(n: number): EpicCanvasTileRef {
  return {
    id: `chat-${n}`,
    instanceId: `inst-chat-${n}`,
    type: "chat",
    name: `Chat ${n}`,
    hostId: "host-A",
  };
}

const TERMINAL: EpicCanvasTileRef = {
  id: "term-1",
  instanceId: "inst-term-1",
  type: "terminal",
  name: "Terminal",
  titleSource: "manual",
  hostId: "host-A",
  cwd: "/work/repo",
};

interface HookProps {
  readonly activeTabId: string | null;
  readonly tabs: ReadonlyArray<EpicCanvasTileRef>;
  readonly paneVisible: boolean;
}

/**
 * The pane's `activationHistory` is real store state, so the driver below
 * maintains it exactly as the store does rather than letting each test
 * hand-author one: `recordPaneActivation` unshifts the newly activated tab
 * (dropping its earlier entry), and `reconcileCanvasInvariants` prunes
 * anything no longer open. Chat retention reads that history, so a test that
 * faked it would be asserting against a shape production never produces.
 */
function renderMounted(initial: HookProps) {
  let activationHistory: ReadonlyArray<string> = [];

  const build = (props: HookProps): UseMountedPaneTabsInput => {
    const live = new Set(props.tabs.map((tab) => tab.instanceId));
    const activated =
      props.activeTabId === null
        ? activationHistory
        : [
            props.activeTabId,
            ...activationHistory.filter((id) => id !== props.activeTabId),
          ];
    activationHistory = activated.filter((id) => live.has(id));
    const pane: TilePane = {
      kind: "pane",
      id: "pane-1",
      tabInstanceIds: props.tabs.map((tab) => tab.instanceId),
      activeTabId: props.activeTabId,
      previewTabId: null,
      activationHistory,
    };
    return {
      activeTabId: props.activeTabId,
      pane,
      tabs: props.tabs,
      paneVisible: props.paneVisible,
    };
  };

  const hook = renderHook(
    (props: UseMountedPaneTabsInput) => useMountedPaneTabs(props),
    { initialProps: build(initial) },
  );
  return {
    result: hook.result,
    rerender: (props: HookProps): void => {
      hook.rerender(build(props));
    },
  };
}

afterEach(() => {
  useFloatingVideoTilesStore.setState({ instanceIds: new Set() });
});

describe("useMountedPaneTabs", () => {
  it("mounts a newly active tab in the same render and keeps recent tabs up to the cap", () => {
    const tabs = [specTab(1), specTab(2), specTab(3), specTab(4)];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-spec-1",
      tabs,
      paneVisible: true,
    });
    expect([...result.current]).toEqual(["inst-spec-1"]);

    rerender({ activeTabId: "inst-spec-2", tabs, paneVisible: true });
    expect([...result.current]).toEqual(["inst-spec-2", "inst-spec-1"]);

    rerender({ activeTabId: "inst-spec-3", tabs, paneVisible: true });
    expect([...result.current]).toEqual([
      "inst-spec-3",
      "inst-spec-2",
      "inst-spec-1",
    ]);

    // Fourth visit evicts the least recently active tab - cap holds.
    rerender({ activeTabId: "inst-spec-4", tabs, paneVisible: true });
    expect(result.current.size).toBe(MOUNTED_PANE_TAB_LRU_CAP);
    expect([...result.current]).toEqual([
      "inst-spec-4",
      "inst-spec-3",
      "inst-spec-2",
    ]);
  });

  it("re-activating a kept-alive tab promotes it without growing the set", () => {
    const tabs = [specTab(1), specTab(2), specTab(3)];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-spec-1",
      tabs,
      paneVisible: true,
    });
    rerender({ activeTabId: "inst-spec-2", tabs, paneVisible: true });
    rerender({ activeTabId: "inst-spec-1", tabs, paneVisible: true });
    expect([...result.current]).toEqual(["inst-spec-1", "inst-spec-2"]);
  });

  it("pins terminal surfaces: always mounted, never evicted, never costing an LRU slot", () => {
    const tabs = [TERMINAL, specTab(1), specTab(2), specTab(3), specTab(4)];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-spec-1",
      tabs,
      paneVisible: true,
    });
    // Terminals are mounted even though they were never active.
    expect(result.current.has("inst-term-1")).toBe(true);

    // Churn through every spec - the cap applies to specs only and the
    // terminal survives the whole cycle.
    for (const active of [
      "inst-spec-2",
      "inst-spec-3",
      "inst-spec-4",
      "inst-term-1",
      "inst-spec-1",
    ]) {
      rerender({ activeTabId: active, tabs, paneVisible: true });
      expect(result.current.has("inst-term-1")).toBe(true);
    }
    const mountedSpecs = [...result.current].filter((id) =>
      id.startsWith("inst-spec-"),
    );
    expect(mountedSpecs.length).toBe(MOUNTED_PANE_TAB_LRU_CAP);
  });

  it("activating a terminal keeps the recent non-terminal tabs mounted", () => {
    const tabs = [TERMINAL, specTab(1), specTab(2)];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-spec-1",
      tabs,
      paneVisible: true,
    });
    rerender({ activeTabId: "inst-spec-2", tabs, paneVisible: true });
    rerender({ activeTabId: "inst-term-1", tabs, paneVisible: true });
    expect(result.current.has("inst-term-1")).toBe(true);
    expect(result.current.has("inst-spec-2")).toBe(true);
    expect(result.current.has("inst-spec-1")).toBe(true);
  });

  it("drops closed tabs from the mounted set", () => {
    const tabs = [specTab(1), specTab(2)];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-spec-1",
      tabs,
      paneVisible: true,
    });
    rerender({ activeTabId: "inst-spec-2", tabs, paneVisible: true });
    expect(result.current.has("inst-spec-1")).toBe(true);

    rerender({
      activeTabId: "inst-spec-2",
      tabs: [specTab(2)],
      paneVisible: true,
    });
    expect(result.current.has("inst-spec-1")).toBe(false);
    expect([...result.current]).toEqual(["inst-spec-2"]);
  });

  it("collapses a hidden pane to the active tab (+terminals) and rebuilds on visible", () => {
    const tabs = [TERMINAL, specTab(1), specTab(2), specTab(3)];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-spec-1",
      tabs,
      paneVisible: true,
    });
    rerender({ activeTabId: "inst-spec-2", tabs, paneVisible: true });
    rerender({ activeTabId: "inst-spec-3", tabs, paneVisible: true });
    expect(result.current.size).toBe(4); // 3 specs + pinned terminal

    // Pane goes to the background: only the active spec + terminal remain.
    rerender({ activeTabId: "inst-spec-3", tabs, paneVisible: false });
    expect([...result.current]).toEqual(["inst-spec-3", "inst-term-1"]);

    // Back to visible: history was dropped, the set rebuilds from revisits.
    rerender({ activeTabId: "inst-spec-3", tabs, paneVisible: true });
    expect([...result.current]).toEqual(["inst-spec-3", "inst-term-1"]);
    rerender({ activeTabId: "inst-spec-1", tabs, paneVisible: true });
    expect([...result.current]).toEqual([
      "inst-spec-1",
      "inst-spec-3",
      "inst-term-1",
    ]);
  });

  it("a hidden pane whose active tab is a terminal mounts terminals only", () => {
    const tabs = [TERMINAL, specTab(1)];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-spec-1",
      tabs,
      paneVisible: true,
    });
    rerender({ activeTabId: "inst-term-1", tabs, paneVisible: false });
    expect([...result.current]).toEqual(["inst-term-1"]);
  });

  it("returns an empty set for an empty pane", () => {
    const { result } = renderMounted({
      activeTabId: null,
      tabs: [],
      paneVisible: true,
    });
    expect(result.current.size).toBe(0);
  });

  it("retains a chat across a switch to another tab kind, without costing an LRU slot", () => {
    const tabs = [chatTab(1), specTab(1), specTab(2), specTab(3), specTab(4)];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-chat-1",
      tabs,
      paneVisible: true,
    });
    expect([...result.current]).toEqual(["inst-chat-1"]);

    // The reported churn: something else takes the foreground and the chat
    // stays mounted, so returning to it is a visibility toggle.
    rerender({ activeTabId: "inst-spec-1", tabs, paneVisible: true });
    expect(result.current.has("inst-chat-1")).toBe(true);

    // It never competes with the spec LRU: four specs still evict to the cap
    // with the chat mounted alongside them.
    for (const active of ["inst-spec-2", "inst-spec-3", "inst-spec-4"]) {
      rerender({ activeTabId: active, tabs, paneVisible: true });
    }
    const mountedSpecs = [...result.current].filter((id) =>
      id.startsWith("inst-spec-"),
    );
    expect(mountedSpecs.length).toBe(MOUNTED_PANE_TAB_LRU_CAP);
    expect(result.current.has("inst-chat-1")).toBe(true);
  });

  it("retains the chat underneath when the tab covering it closes", () => {
    // The filmed regression: chat is open, a second tab is opened over it in
    // the same pane, then closed. The chat must never have unmounted.
    const tabs = [chatTab(1), specTab(1)];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-chat-1",
      tabs,
      paneVisible: true,
    });
    rerender({ activeTabId: "inst-spec-1", tabs, paneVisible: true });
    expect(result.current.has("inst-chat-1")).toBe(true);

    rerender({
      activeTabId: "inst-chat-1",
      tabs: [chatTab(1)],
      paneVisible: true,
    });
    expect([...result.current]).toEqual(["inst-chat-1"]);
  });

  it("retains chats up to the cap, evicting least-recently-active first", () => {
    const tabs = [chatTab(1), chatTab(2), chatTab(3)];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-chat-1",
      tabs,
      paneVisible: true,
    });
    rerender({ activeTabId: "inst-chat-2", tabs, paneVisible: true });
    expect(result.current.size).toBe(RETAINED_PANE_CHAT_CAP);
    expect(result.current.has("inst-chat-1")).toBe(true);

    // A third chat pushes the oldest past the cap - that one, and only that
    // one, pays a real remount on the way back.
    rerender({ activeTabId: "inst-chat-3", tabs, paneVisible: true });
    expect([...result.current]).toEqual(["inst-chat-3", "inst-chat-2"]);
  });

  it("drops a closed chat from the retained set", () => {
    const tabs = [chatTab(1), chatTab(2)];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-chat-1",
      tabs,
      paneVisible: true,
    });
    rerender({ activeTabId: "inst-chat-2", tabs, paneVisible: true });
    expect(result.current.has("inst-chat-1")).toBe(true);

    rerender({
      activeTabId: "inst-chat-2",
      tabs: [chatTab(2)],
      paneVisible: true,
    });
    expect([...result.current]).toEqual(["inst-chat-2"]);
  });

  it("keeps retained chats in a hidden pane, where the spec LRU collapses", () => {
    // Retention deliberately does NOT collapse with pane visibility. This is a
    // TRADEOFF, not a constraint - membership COULD observe pane visibility
    // (`computeRetainedTopLevelRefKeys` already derives the same active-ref set
    // `TopLevelTabHost` turns into `usePaneVisible()`). Collapsing is refused
    // because the retained chat would be dropped while hidden and have to
    // rebuild on the way back. Moving BOTH layers together would remount it
    // hidden on top-level return, so it can often converge before it is ever
    // selected - the exposure is a quick first switch, not every return. Still
    // a reintroduced churn risk for no benefit here. If you are here to revisit
    // that call (the module doc prices it in unreclaimable `chat.subscribe`
    // sockets), this is the test that pins it, and membership must move with it.
    const tabs = [chatTab(1), chatTab(2), specTab(1), specTab(2)];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-spec-1",
      tabs,
      paneVisible: true,
    });
    rerender({ activeTabId: "inst-chat-1", tabs, paneVisible: true });
    rerender({ activeTabId: "inst-chat-2", tabs, paneVisible: true });
    rerender({ activeTabId: "inst-spec-2", tabs, paneVisible: false });

    expect(result.current.has("inst-chat-1")).toBe(true);
    expect(result.current.has("inst-chat-2")).toBe(true);
    // The LRU half still collapses to the active tab alone.
    expect(result.current.has("inst-spec-1")).toBe(false);
    expect(result.current.has("inst-spec-2")).toBe(true);
  });

  it("keeps an active chat tab mounted alongside pinned terminals in a hidden pane", () => {
    const tabs = [TERMINAL, chatTab(1)];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-chat-1",
      tabs,
      paneVisible: true,
    });
    rerender({ activeTabId: "inst-chat-1", tabs, paneVisible: false });
    expect([...result.current]).toEqual(["inst-term-1", "inst-chat-1"]);
  });

  it("retains html and canvas tabs up to their own cap, evicting only the oldest of them", () => {
    const tabs = [
      specTab(1),
      specTab(2),
      scriptedTab("html", 1),
      scriptedTab("canvas", 1),
      scriptedTab("html", 2),
      scriptedTab("html", 3),
    ];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-spec-1",
      tabs,
      paneVisible: true,
    });
    for (const active of [
      "inst-spec-2",
      "inst-html-1",
      "inst-canvas-1",
      "inst-html-2",
      "inst-html-3",
    ]) {
      rerender({ activeTabId: active, tabs, paneVisible: true });
    }

    // Four scripted tabs were visited: the oldest lost its script state, the
    // other three kept it.
    const mountedScripted = [...result.current].filter(
      (id) => id.startsWith("inst-html-") || id.startsWith("inst-canvas-"),
    );
    expect(mountedScripted.length).toBe(MOUNTED_PANE_HTML_CAP);
    expect(result.current.has("inst-html-1")).toBe(false);
    // They were not charged to the ordinary LRU, which still holds the specs
    // it had before the scripted tabs took the foreground.
    expect(result.current.has("inst-spec-1")).toBe(true);
    expect(result.current.has("inst-spec-2")).toBe(true);
  });

  it("keeps a scripted tab mounted while ordinary tabs churn past the LRU cap", () => {
    const tabs = [
      scriptedTab("html", 1),
      specTab(1),
      specTab(2),
      specTab(3),
      specTab(4),
    ];
    const { result, rerender } = renderMounted({
      activeTabId: "inst-html-1",
      tabs,
      paneVisible: true,
    });
    for (const active of [
      "inst-spec-1",
      "inst-spec-2",
      "inst-spec-3",
      "inst-spec-4",
    ]) {
      rerender({ activeTabId: active, tabs, paneVisible: true });
    }

    expect(result.current.has("inst-html-1")).toBe(true);
    const mountedSpecs = [...result.current].filter((id) =>
      id.startsWith("inst-spec-"),
    );
    expect(mountedSpecs.length).toBe(MOUNTED_PANE_TAB_LRU_CAP);
  });

  // A body that unmounts under a floating video leaves the detached video
  // playing in its window with nothing to stop it.
  it("keeps a floating file tab mounted while it is not active and the pane is hidden, until it stops floating", () => {
    const tabs = [specTab(1), fileTab(1)];
    const { result } = renderMounted({
      activeTabId: "inst-spec-1",
      tabs,
      paneVisible: false,
    });
    expect([...result.current]).toEqual(["inst-spec-1"]);

    act(() => setTileVideoFloating("inst-file-1", true));
    expect(new Set(result.current)).toEqual(
      new Set(["inst-spec-1", "inst-file-1"]),
    );

    act(() => setTileVideoFloating("inst-file-1", false));
    expect([...result.current]).toEqual(["inst-spec-1"]);
  });

  it("mounts nothing for a floating tile that is not one of the pane's tabs", () => {
    const { result } = renderMounted({
      activeTabId: "inst-spec-1",
      tabs: [specTab(1), fileTab(1)],
      paneVisible: false,
    });

    act(() => setTileVideoFloating("inst-file-in-another-pane", true));

    expect([...result.current]).toEqual(["inst-spec-1"]);
  });
});

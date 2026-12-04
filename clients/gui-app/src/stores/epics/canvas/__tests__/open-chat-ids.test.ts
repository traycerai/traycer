import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  selectOpenChatDraftKeys,
  useOpenChatDraftKeys,
} from "@/stores/epics/canvas/canvas-selectors";
import {
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { group, pane } from "./canvas-test-fixtures";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

const HOST = "host-a";

function chatRef(id: string): EpicCanvasTileRef {
  return {
    id,
    instanceId: `inst-${id}`,
    type: "chat",
    name: id,
    hostId: HOST,
  };
}

function specRef(id: string): EpicCanvasTileRef {
  return {
    id,
    instanceId: `inst-${id}`,
    type: "spec",
    name: id,
    hostId: HOST,
  };
}

function canvasOf(
  refs: ReadonlyArray<EpicCanvasTileRef>,
  root: EpicCanvasState["root"],
): EpicCanvasState {
  return {
    root,
    activePaneId: null,
    tilesByInstanceId: Object.fromEntries(
      refs.map((ref) => [ref.instanceId, ref]),
    ),
    sizesByGroupId: {},
  };
}

function keyOf(chatId: string): string {
  return chatDraftKey(epic1Chat(chatId));
}

/** Every view tab in `tabIds` belongs to the task `epic-1`. */
function tabsOf(tabIds: ReadonlyArray<string>): EpicCanvasStore["tabsById"] {
  return Object.fromEntries(
    tabIds.map((tabId) => [tabId, { tabId, epicId: "epic-1", name: tabId }]),
  );
}

// Every tab in the map is in the header strip unless a test overrides
// `openTabOrder` on the result: that order, not the canvas map, is what makes
// a tab visible, and it is what the selector walks.
function stateWith(
  canvasByTabId: Readonly<Record<string, EpicCanvasState | undefined>>,
): EpicCanvasStore {
  return {
    ...useEpicCanvasStore.getState(),
    canvasByTabId,
    tabsById: tabsOf(Object.keys(canvasByTabId)),
    openTabOrder: Object.keys(canvasByTabId),
  };
}

describe("selectOpenChatDraftKeys", () => {
  it("finds chat refs nested in split trees, across every view tab", () => {
    // tab-1: a 2-deep split - one chat in the outer pane, one in a nested
    // group's pane, plus a spec that must not be collected.
    const chatA = chatRef("chat-a");
    const chatB = chatRef("chat-b");
    const spec = specRef("spec-a");
    const tab1 = canvasOf(
      [chatA, chatB, spec],
      group("g-1", "horizontal", [
        pane("p-1", [chatA.instanceId, spec.instanceId]),
        group("g-2", "vertical", [pane("p-2", [chatB.instanceId])]),
      ]),
    );
    // tab-2 is a bare pane in a different view tab entirely.
    const chatC = chatRef("chat-c");
    const tab2 = canvasOf([chatC], pane("p-3", [chatC.instanceId]));

    const ids = selectOpenChatDraftKeys(
      stateWith({ "tab-1": tab1, "tab-2": tab2 }),
    );

    expect([...ids].sort()).toEqual(["chat-a", "chat-b", "chat-c"].map(keyOf));
  });

  it("collapses the same chat open in two tiles to one key, and ignores a tab with no canvas", () => {
    const first = chatRef("chat-dup");
    const second: EpicCanvasTileRef = {
      ...first,
      instanceId: "inst-chat-dup-2",
    };
    const canvas = canvasOf(
      [first, second],
      pane("p-1", [first.instanceId, second.instanceId]),
    );

    const ids = selectOpenChatDraftKeys(
      stateWith({ "tab-1": canvas, "tab-2": undefined }),
    );

    expect([...ids]).toEqual([keyOf("chat-dup")]);
  });

  it("is empty when nothing is open", () => {
    expect(selectOpenChatDraftKeys(stateWith({})).size).toBe(0);
  });

  it("leaves out a chat whose tab was closed - the canvas outlives the strip", () => {
    const visible = chatRef("chat-visible");
    const hidden = chatRef("chat-hidden");
    const base = stateWith({
      "tab-1": canvasOf([visible], pane("p-1", [visible.instanceId])),
      "tab-2": canvasOf([hidden], pane("p-2", [hidden.instanceId])),
    });

    // Exactly what `closeTab` leaves behind: the tab is gone from
    // `openTabOrder` and `canvasByTabId["tab-2"]` is deliberately KEPT so
    // reopening restores it. Walking the map badged that chat `Open`.
    const ids = selectOpenChatDraftKeys({ ...base, openTabOrder: ["tab-1"] });

    expect([...ids]).toEqual([keyOf("chat-visible")]);
  });

  it("answers in a stable order regardless of where the walk met each tile", () => {
    const chatA = chatRef("chat-a");
    const chatB = chatRef("chat-b");
    const refs = [chatA, chatB];
    const forward = canvasOf(
      refs,
      pane("p-1", [chatA.instanceId, chatB.instanceId]),
    );
    const reversed = canvasOf(
      refs,
      pane("p-1", [chatB.instanceId, chatA.instanceId]),
    );

    expect([
      ...selectOpenChatDraftKeys(stateWith({ "tab-1": forward })),
    ]).toEqual([...selectOpenChatDraftKeys(stateWith({ "tab-1": reversed }))]);
  });
});

describe("useOpenChatDraftKeys", () => {
  afterEach(() => {
    useEpicCanvasStore.setState({
      canvasByTabId: {},
      tabsById: {},
      openTabOrder: [],
    });
  });

  it("keeps the same Set across a pane reorder that changes no membership", () => {
    const chatA = chatRef("chat-a");
    const chatB = chatRef("chat-b");
    const refs = [chatA, chatB];
    useEpicCanvasStore.setState({
      canvasByTabId: {
        "tab-1": canvasOf(
          refs,
          pane("p-1", [chatA.instanceId, chatB.instanceId]),
        ),
      },
      tabsById: tabsOf(["tab-1"]),
      openTabOrder: ["tab-1"],
    });

    const { result } = renderHook(() => useOpenChatDraftKeys());
    const before = result.current;
    expect([...before]).toEqual(["chat-a", "chat-b"].map(keyOf));

    // Dragging a tab within its pane: same chats open, different traversal
    // order. Without the sort this handed `useShallow` a permuted array and
    // minted a new Set, re-rendering every drafts row on a change the `Open`
    // badge does not depend on.
    act(() => {
      useEpicCanvasStore.setState({
        canvasByTabId: {
          "tab-1": canvasOf(
            refs,
            pane("p-1", [chatB.instanceId, chatA.instanceId]),
          ),
        },
        openTabOrder: ["tab-1"],
      });
    });

    expect(result.current).toBe(before);
  });

  it("does produce a new Set when a chat actually opens", () => {
    const chatA = chatRef("chat-a");
    useEpicCanvasStore.setState({
      canvasByTabId: {
        "tab-1": canvasOf([chatA], pane("p-1", [chatA.instanceId])),
      },
      tabsById: tabsOf(["tab-1"]),
      openTabOrder: ["tab-1"],
    });

    const { result } = renderHook(() => useOpenChatDraftKeys());
    const before = result.current;

    const chatB = chatRef("chat-b");
    act(() => {
      useEpicCanvasStore.setState({
        canvasByTabId: {
          "tab-1": canvasOf(
            [chatA, chatB],
            pane("p-1", [chatA.instanceId, chatB.instanceId]),
          ),
        },
        openTabOrder: ["tab-1"],
      });
    });

    expect(result.current).not.toBe(before);
    expect([...result.current]).toEqual(["chat-a", "chat-b"].map(keyOf));
  });
});

// Check layout immediately alongside source state. Later reconciliation
// could hide a bypass of the coordinator's survivor promotion and active
// tab preservation.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requestTabClose } from "@/components/layout/tabs/use-tab-close-command";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";
import { useTabsStore } from "@/stores/tabs/store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import type { EpicCanvasState, EpicViewTab } from "@/stores/epics/canvas/types";
import type { TabRef } from "@/stores/tabs/types";

const NOOP_CANVAS: EpicCanvasState = createEmptyCanvas();

function seedEpicTabs(
  tabs: ReadonlyArray<{ tabId: string; epicId: string; name: string }>,
  activeTabId: string,
): void {
  const tabsById: Record<string, EpicViewTab> = {};
  const canvasByTabId: Record<string, EpicCanvasState> = {};
  for (const tab of tabs) {
    tabsById[tab.tabId] = {
      tabId: tab.tabId,
      epicId: tab.epicId,
      name: tab.name,
    };
    canvasByTabId[tab.tabId] = NOOP_CANVAS;
  }
  useEpicCanvasStore.setState({
    tabsById,
    canvasByTabId,
    openTabOrder: tabs.map((tab) => tab.tabId),
    activeTabId,
  });
}

beforeEach(() => {
  resetLandingDraftRetirementsForTests();
});

afterEach(() => {
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
});

describe("T10 Area 1: requestClose routes through the coordinator", () => {
  it("active-member close activates the survivor at the group's position", () => {
    seedEpicTabs(
      [
        { tabId: "tab-a", epicId: "epic-a", name: "A" },
        { tabId: "tab-b", epicId: "epic-b", name: "B" },
      ],
      "tab-a",
    );
    const a: TabRef = { kind: "epic", id: "tab-a" };
    const b: TabRef = { kind: "epic", id: "tab-b" };
    useTabsStore.setState({
      version: 2,
      items: [
        {
          kind: "split",
          id: "split-1",
          left: { kind: "tab", ref: a },
          right: { kind: "tab", ref: b },
          focusedSide: "left",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
      ],
      activeItemId: "split-1",
      stripOrder: [a, b],
      systemTabs: { history: null, settings: null },
    });

    const tabA = getHeaderTabs().find((tab) => tab.id === "tab-a");
    if (tabA === undefined) throw new Error("expected tab-a");
    requestTabClose(tabA);

    expect(useTabsStore.getState().items).toEqual([
      { kind: "tab", id: "tab:epic:tab-b", ref: b },
    ]);
    expect(useTabsStore.getState().activeItemId).toBe("tab:epic:tab-b");
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual(["tab-b"]);
  });

  it("background close leaves activeItemId unchanged", () => {
    seedEpicTabs(
      [
        { tabId: "tab-a", epicId: "epic-a", name: "A" },
        { tabId: "tab-b", epicId: "epic-b", name: "B" },
      ],
      "tab-a",
    );
    const a: TabRef = { kind: "epic", id: "tab-a" };
    const b: TabRef = { kind: "epic", id: "tab-b" };
    useTabsStore.setState({
      version: 2,
      items: [
        { kind: "tab", id: "tab:epic:tab-a", ref: a },
        { kind: "tab", id: "tab:epic:tab-b", ref: b },
      ],
      activeItemId: "tab:epic:tab-a",
      stripOrder: [a, b],
      systemTabs: { history: null, settings: null },
    });

    const tabB = getHeaderTabs().find((tab) => tab.id === "tab-b");
    if (tabB === undefined) throw new Error("expected tab-b");
    requestTabClose(tabB);

    expect(useTabsStore.getState().items).toEqual([
      { kind: "tab", id: "tab:epic:tab-a", ref: a },
    ]);
    expect(useTabsStore.getState().activeItemId).toBe("tab:epic:tab-a");
  });

  it("route-backing close beside a fillable (empty) side removes the whole group with neighbor fallback", () => {
    seedEpicTabs(
      [
        { tabId: "tab-a", epicId: "epic-a", name: "A" },
        { tabId: "tab-c", epicId: "epic-c", name: "C" },
      ],
      "tab-a",
    );
    const a: TabRef = { kind: "epic", id: "tab-a" };
    const c: TabRef = { kind: "epic", id: "tab-c" };
    useTabsStore.setState({
      version: 2,
      items: [
        {
          kind: "split",
          id: "split-1",
          left: { kind: "tab", ref: a },
          right: { kind: "empty" },
          focusedSide: "left",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
        { kind: "tab", id: "tab:epic:tab-c", ref: c },
      ],
      activeItemId: "split-1",
      stripOrder: [a, c],
      systemTabs: { history: null, settings: null },
    });

    const tabA = getHeaderTabs().find((tab) => tab.id === "tab-a");
    if (tabA === undefined) throw new Error("expected tab-a");
    requestTabClose(tabA);

    expect(useTabsStore.getState().items).toEqual([
      { kind: "tab", id: "tab:epic:tab-c", ref: c },
    ]);
    expect(useTabsStore.getState().activeItemId).toBe("tab:epic:tab-c");
  });

  it("closes a draft tab through the coordinator, removing it from both the source store and the layout", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    const draftRef: TabRef = { kind: "draft", id: "draft-a" };
    useTabsStore.setState({
      version: 2,
      items: [{ kind: "tab", id: "tab:draft:draft-a", ref: draftRef }],
      activeItemId: "tab:draft:draft-a",
      stripOrder: [draftRef],
      systemTabs: { history: null, settings: null },
    });

    const draftTab = getHeaderTabs().find((tab) => tab.id === "draft-a");
    if (draftTab === undefined) throw new Error("expected draft-a");
    requestTabClose(draftTab);

    expect(useTabsStore.getState().items).toEqual([]);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("closes a non-empty draft tab from the layout but retains it in the store", () => {
    useLandingDraftStore.getState().createDraftWithId("draft-a", null);
    useLandingDraftStore.getState().setDraftContent(
      "draft-a",
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "keep" }] },
        ],
      },
      null,
    );
    const draftRef: TabRef = { kind: "draft", id: "draft-a" };
    useTabsStore.setState({
      version: 2,
      items: [{ kind: "tab", id: "tab:draft:draft-a", ref: draftRef }],
      activeItemId: "tab:draft:draft-a",
      stripOrder: [draftRef],
      systemTabs: { history: null, settings: null },
    });

    const draftTab = getHeaderTabs().find((tab) => tab.id === "draft-a");
    if (draftTab === undefined) throw new Error("expected draft-a");
    requestTabClose(draftTab);

    expect(useTabsStore.getState().items).toEqual([]);
    expect(getHeaderTabs()).toEqual([]);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(useLandingDraftStore.getState().drafts[0].id).toBe("draft-a");
    expect(useLandingDraftStore.getState().drafts[0].closed).toBe(true);
  });

  it("closes the history system tab through the coordinator", () => {
    const historyRef: TabRef = { kind: "history", id: "history" };
    useTabsStore.setState({
      version: 2,
      items: [{ kind: "tab", id: "tab:history:history", ref: historyRef }],
      activeItemId: "tab:history:history",
      stripOrder: [historyRef],
      systemTabs: {
        history: {
          id: "history",
          kind: "history",
          name: "History",
          lastPath: null,
        },
        settings: null,
      },
    });

    const historyTab = getHeaderTabs().find((tab) => tab.kind === "history");
    if (historyTab === undefined) throw new Error("expected history tab");
    requestTabClose(historyTab);

    expect(useTabsStore.getState().items).toEqual([]);
    expect(useTabsStore.getState().systemTabs.history).toBeNull();
  });
});

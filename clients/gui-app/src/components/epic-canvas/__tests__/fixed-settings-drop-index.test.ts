import { afterEach, describe, expect, it } from "vitest";
import { resolveHeaderStripDropIndex } from "@/components/layout/tabs/header-tab-dnd";
import { HORIZONTAL_STRIP_AXIS } from "@/components/epic-canvas/dnd/strip-axis";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { flattenLayoutRefs, tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";

describe("canvas drops after a fixed Settings split", () => {
  afterEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });

  it("places a tear-off at the full layout's trailing index", () => {
    const [alphaId, betaId, gammaId] = [
      useEpicCanvasStore.getState().openEpicTab("epic-alpha", "Alpha"),
      useEpicCanvasStore.getState().openEpicTab("epic-beta", "Beta"),
      useEpicCanvasStore.getState().openEpicTab("epic-gamma", "Gamma"),
    ];
    const alpha = { kind: "epic" as const, id: alphaId };
    const beta = { kind: "epic" as const, id: betaId };
    const gamma = { kind: "epic" as const, id: gammaId };
    const settings = { kind: "settings" as const, id: "settings" };
    useTabsStore.setState({
      version: 2,
      items: [
        { kind: "tab", id: tabItemId(alpha), ref: alpha },
        { kind: "tab", id: tabItemId(settings), ref: settings },
        { kind: "tab", id: tabItemId(beta), ref: beta },
        { kind: "tab", id: tabItemId(gamma), ref: gamma },
      ],
      activeItemId: tabItemId(alpha),
      stripOrder: [alpha, settings, beta, gamma],
      systemTabs: {
        history: null,
        settings: {
          id: "settings",
          kind: "settings",
          name: "Settings",
          lastPath: "/settings/general",
          openedAsTab: true,
        },
      },
    });
    useTabsStore.getState().createEmptySplit({
      ref: settings,
      splitId: "split-settings-empty",
      populatedSide: "left",
      focusedSide: "left",
      leftRatio: 0.5,
    });
    const layout = useTabsStore.getState();
    const trailingIndex = resolveHeaderStripDropIndex({
      slot: {
        kind: "header-tab-slot",
        index: layout.items.length,
        isTrailing: true,
      },
      pointer: 1000,
      slotRect: null,
      axis: HORIZONTAL_STRIP_AXIS,
      sourceIndex: null,
    });
    expect(trailingIndex).toBe(layout.items.length);
    if (trailingIndex === null)
      throw new Error("expected a trailing drop index");

    const placed = tabCommandCoordinator.createSourceRefAtStripIndex(
      trailingIndex,
      () => {
        const id = useEpicCanvasStore
          .getState()
          .openEpicTab("epic-delta", "Delta");
        return { kind: "epic", id };
      },
    );

    expect(placed).toMatchObject({ kind: "epic" });
    expect(flattenLayoutRefs(useTabsStore.getState()).at(-1)).toEqual(placed);
    expect(useTabsStore.getState().items.at(-1)?.id).toBe(
      placed === null ? null : tabItemId(placed),
    );
    expect(useEpicCanvasStore.getState().openTabOrder.at(-1)).toBe(placed?.id);
  });
});

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { MobilePanePreferenceOwner } from "../mobile-pane-preference";
import { useMobilePaneFocus } from "../use-mobile-pane-focus";
import type { MobileTileReading } from "../use-mobile-tile-level2-form";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const TAB_ID = "tablet-tab";
const primary = {
  type: "blank" as const,
  id: "primary-content",
  instanceId: "primary-instance",
  name: "Primary",
  hostId: "host-a",
};
const secondary = {
  type: "blank" as const,
  id: "secondary-content",
  instanceId: "secondary-instance",
  name: "Secondary",
  hostId: "host-a",
};

function reading(tiles: 1 | 2): MobileTileReading {
  return {
    form: "pane",
    tiles,
    splitFits: true,
    primary: { paneId: "pane-a", ref: primary },
    secondary: { paneId: "pane-a", ref: secondary },
  };
}

function seedCanvas(): void {
  useEpicCanvasStore.setState({
    canvasByTabId: {
      [TAB_ID]: {
        root: {
          kind: "pane",
          id: "pane-a",
          tabInstanceIds: [primary.instanceId, secondary.instanceId],
          activeTabId: primary.instanceId,
          previewTabId: null,
          activationHistory: [primary.instanceId],
        },
        activePaneId: "pane-a",
        tilesByInstanceId: {
          [primary.instanceId]: primary,
          [secondary.instanceId]: secondary,
        },
        sizesByGroupId: {},
      },
    },
    mobileSecondaryTileByTabId: {
      [TAB_ID]: { instanceId: secondary.instanceId, transient: false },
    },
  });
}

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("mobile pane focus preference", () => {
  it("restores the preferred second pane after 2→1→2 and clears it on explicit primary focus", () => {
    seedCanvas();
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <MobilePanePreferenceOwner tabId={TAB_ID}>
        {children}
      </MobilePanePreferenceOwner>
    );
    const hook = renderHook(
      ({ tiles }: { readonly tiles: 1 | 2 }) =>
        useMobilePaneFocus(reading(tiles)),
      { initialProps: { tiles: 2 }, wrapper },
    );

    expect(hook.result.current.engagedSlot).toBe("primary");
    act(() => hook.result.current.engage("secondary"));
    expect(hook.result.current.engagedSlot).toBe("secondary");

    hook.rerender({ tiles: 1 });
    expect(hook.result.current.engagedSlot).toBe("primary");
    hook.rerender({ tiles: 2 });
    expect(hook.result.current.engagedSlot).toBe("secondary");

    act(() => hook.result.current.engage("primary"));
    expect(hook.result.current.engagedSlot).toBe("primary");
    hook.rerender({ tiles: 1 });
    hook.rerender({ tiles: 2 });
    expect(hook.result.current.engagedSlot).toBe("primary");
  });
});

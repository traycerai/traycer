/**
 * `useLiveAgentsInStrip` and `useSectionedStrip` over the REAL placement and
 * collapsed stores: an expanded vertical strip has room for agents, and a
 * vertical strip is sectioned whether or not it is collapsed.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_ARRANGEMENT,
  type TabStripPlacement,
} from "@/lib/layout/layout-arrangement";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useLiveAgentsInStrip, useSectionedStrip } from "../strip-agents-mode";

function resetStores(): void {
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  useSideTabStripStore.setState({ collapsed: false });
}

beforeEach(resetStores);
afterEach(() => {
  cleanup();
  resetStores();
});

describe("the strip's agents and sections", () => {
  it.each<{
    readonly placement: TabStripPlacement;
    readonly collapsed: boolean;
    readonly agents: boolean;
    readonly sectioned: boolean;
  }>([
    { placement: "top", collapsed: false, agents: false, sectioned: false },
    { placement: "left", collapsed: false, agents: true, sectioned: true },
    { placement: "left", collapsed: true, agents: false, sectioned: true },
    { placement: "right", collapsed: false, agents: true, sectioned: true },
  ])(
    "follows a live move to $placement, collapsed: $collapsed",
    ({ placement, collapsed, agents, sectioned }) => {
      const { result } = renderHook(() => ({
        agents: useLiveAgentsInStrip(),
        sectioned: useSectionedStrip(),
      }));
      act(() => {
        useLayoutStore.setState({
          arrangement: { ...DEFAULT_ARRANGEMENT, tabStripPlacement: placement },
        });
        useSideTabStripStore.setState({ collapsed });
      });
      expect(result.current).toEqual({ agents, sectioned });
    },
  );
});

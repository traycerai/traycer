import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useCallback, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  mountPoolServingRuntimeWorld,
  type PoolServingRuntimeWorld,
} from "@/lib/host/test-support/pool-serving-runtime-world";
import { ArtifactSearchBox } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-search";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";

// The Epic session's client is the app's own, so the search reaches the real
// dispatch; only the Epic projection around the box is faked.
vi.mock("@/hooks/epic/use-epic-session-host-client", async () => {
  const { useHostClient } = await import("@/lib/host");
  return { useEpicSessionHostClient: useHostClient };
});
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => null,
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => ({ store: { getState: () => ({}) } }),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: vi.fn() }),
}));
vi.mock("@/lib/epic-selectors", () => ({
  epicNodeRefForNodeId: () => null,
  useEpicPermissionRole: () => "editor",
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: (selector: (s: unknown) => unknown) =>
    selector({ artifacts: { byId: {}, allIds: ["art-1"] } }),
  // The Type results read the task's records only while a kind is chosen.
  useMaybeEpicStore: (_selector: unknown, fallback: unknown) => fallback,
}));

const TAB_ID = "tab-1";
const ARTIFACTS_PANEL_ID = "artifacts" as const;

function HeaderSearchSlot() {
  const registerSearchSlot = usePanelHeaderSearchStore(
    (state) => state.registerSearchSlot,
  );
  const slotRef = useRef<HTMLDivElement | null>(null);
  const setSlotRef = useCallback(
    (element: HTMLDivElement | null) => {
      slotRef.current = element;
      if (element !== null)
        registerSearchSlot(TAB_ID, ARTIFACTS_PANEL_ID, element);
    },
    [registerSearchSlot],
  );
  return <div ref={setSlotRef} />;
}

describe("the sidebar artifact search while Traycer cloud serves and no computer is connected", () => {
  let world: PoolServingRuntimeWorld;

  beforeEach(async () => {
    mountTestSelectionAuthority({ hosts: [] });
    world = await mountPoolServingRuntimeWorld({});
  });

  afterEach(() => {
    cleanup();
    world.dispose();
    usePanelHeaderSearchStore.setState({
      openBySurfaceKey: {},
      queryBySurfaceKey: {},
      slotBySurfaceKey: {},
    });
  });

  it("offers a computer, not a line about the host", async () => {
    render(
      <world.Wrapper>
        <HeaderSearchSlot />
        <ArtifactSearchBox
          epicId="epic-1"
          tabId={TAB_ID}
          searchQuery="auth"
          debouncedQuery="auth"
        />
      </world.Wrapper>,
    );

    const state = await screen.findByTestId(
      "epic-artifact-search-computer-needed",
    );
    expect(state.textContent).toBe("Connect a computer");
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toBe(
        "Connect a computer.",
      );
    });
    expect(screen.queryByText(/isn.t available on this host/i)).toBeNull();
    expect(world.messenger.calls).toEqual([]);
  });
});

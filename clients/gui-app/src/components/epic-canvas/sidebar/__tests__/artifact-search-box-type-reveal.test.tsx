/**
 * Revealing a Type-filtered hit in the artifact tree, through the real
 * `ArtifactSearchBox`, the real left-panel type filter, the real panel
 * header search store and the real sidebar reveal store, on a task read
 * through the index lane. The serving computer is the fake
 * `epic.index.searchTitles` host.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { useCallback, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import {
  panelHeaderSearchSurfaceKey,
  usePanelHeaderSearchStore,
} from "@/stores/epics/panel-header-search-store";
import {
  useArtifactTypeFilter,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  clearArtifactTypeFilters,
  toggleArtifactKindInAct,
} from "../test-support/artifact-type-filter-fixture";
import { useSidebarNodeRevealStore } from "@/stores/epics/sidebar-node-reveal-store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { ArtifactSearchBox } from "../epic-sidebar-artifact-search";

const EPIC_ID = "epic-type-reveal";
const TAB_ID = "tab-type-reveal";

const state = vi.hoisted(() => ({
  intents: [] as TileOpenIntent[],
}));
const hostClientFor = vi.hoisted(() => ({
  current: null as
    | import("@traycer-clients/shared/host-client/host-client").HostClient<
        import("@/lib/host").HostRpcRegistry
      >
    | null,
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: (intent: TileOpenIntent) => {
      state.intents.push(intent);
      return null;
    },
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => hostClientFor.current,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
// The fake requester is addressed to the shared local entry; the session's
// serving host must be that same id, as the app checks.
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});

let rig: IndexLaneRig;
/** Store subscriptions a test opened; released after it, pass or fail. */
const subscriptions: Array<() => void> = [];

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function SearchSlot(): ReactNode {
  const register = usePanelHeaderSearchStore((s) => s.registerSearchSlot);
  const unregister = usePanelHeaderSearchStore((s) => s.unregisterSearchSlot);
  const setRef = useCallback(
    (element: HTMLDivElement | null) => {
      if (element === null) return undefined;
      register(TAB_ID, "artifacts", element);
      return () => unregister(TAB_ID, "artifacts", element);
    },
    [register, unregister],
  );
  return <div ref={setRef} />;
}

function mountBox() {
  return render(
    <rig.Wrapper>
      <WhenSessionOpen>
        <SearchSlot />
        <ArtifactSearchBox
          epicId={EPIC_ID}
          tabId={TAB_ID}
          searchQuery=""
          debouncedQuery=""
        />
      </WhenSessionOpen>
    </rig.Wrapper>,
  );
}

function searchSurface() {
  const key = panelHeaderSearchSurfaceKey(TAB_ID, "artifacts");
  const { openBySurfaceKey, queryBySurfaceKey } =
    usePanelHeaderSearchStore.getState();
  return {
    open: openBySurfaceKey[key] === true,
    query: queryBySurfaceKey[key] ?? "",
  };
}

function typeFilter() {
  return renderHook(() => useArtifactTypeFilter(EPIC_ID)).result.current;
}

describe("revealing a Type-filtered hit in the tree", () => {
  beforeEach(() => {
    state.intents = [];
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    hostClientFor.current = rig.questions.hostClient;
    useSidebarNodeRevealStore.setState({
      requestsByViewTabId: {},
      visibleByViewTabId: {},
    });
    usePanelHeaderSearchStore.setState({
      openBySurfaceKey: {},
      queryBySurfaceKey: {},
      slotBySurfaceKey: {},
    });
    clearArtifactTypeFilters([EPIC_ID]);
    rig.questions.answer("searchTitles", {
      kind: "answer",
      hits: [
        {
          artifact: entryOf("alpha", { kind: "spec", title: "Alpha" }).artifact,
          ancestors: [],
        },
        {
          artifact: entryOf("blank", { kind: "spec", title: "" }).artifact,
          ancestors: [],
        },
      ],
      nextCursor: null,
    });
    toggleArtifactKindInAct(EPIC_ID, "spec");
    act(() => {
      usePanelHeaderSearchStore.getState().openSearch(TAB_ID, "artifacts", "");
      usePanelHeaderSearchStore
        .getState()
        .setSearchQuery(TAB_ID, "artifacts", "left over");
    });
  });

  afterEach(() => {
    for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
    cleanup();
    clearArtifactTypeFilters([EPIC_ID]);
    usePanelHeaderSearchStore.setState({
      openBySurfaceKey: {},
      queryBySurfaceKey: {},
      slotBySurfaceKey: {},
    });
    useSidebarNodeRevealStore.setState({
      requestsByViewTabId: {},
      visibleByViewTabId: {},
    });
    disposeIndexLaneRig();
    hostClientFor.current = null;
  });

  it("names each hit's action by its display title", async () => {
    mountBox();

    expect(
      await screen.findByRole("button", { name: "Reveal Alpha in tree" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Reveal Untitled spec in tree" }),
    ).toBeTruthy();
  });

  it("clears the Type filter and the search before it asks the tree to reveal the hit, and opens no tile", async () => {
    mountBox();
    const reveal = await screen.findByRole("button", {
      name: "Reveal Alpha in tree",
    });
    // Watched only from here, so the mount's own writes (the header slot, the
    // seeded search) cannot stand in for what the click does.
    const events: string[] = [];
    subscriptions.push(
      useLeftPanelStore.subscribe(() => events.push("filter")),
      usePanelHeaderSearchStore.subscribe(() => events.push("search")),
      useSidebarNodeRevealStore.subscribe(() => events.push("reveal")),
    );

    fireEvent.click(reveal);
    await waitFor(() => {
      expect(
        useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB_ID]
          ?.nodeId,
      ).toBe("alpha");
    });

    const first = (event: string) => events.indexOf(event);
    expect(first("filter")).toBeGreaterThan(-1);
    expect(first("search")).toBeGreaterThan(first("filter"));
    expect(first("reveal")).toBeGreaterThan(first("search"));
    expect(events.slice(first("reveal"))).not.toContain("filter");
    expect(typeFilter()).toEqual([]);
    expect(searchSurface()).toEqual({ open: false, query: "" });
    expect(state.intents).toEqual([]);
  });
});

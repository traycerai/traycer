/**
 * The header search input while the Type filter changes, through the real
 * `ArtifactPanelSearchShell`, its real header slot, the real panel search
 * store and the real left-panel type filter, on a task read through the index
 * lane. The shared text-search request is stood in for with a fixed answer.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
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
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import { useArtifactSearchAvailable } from "../artifact-search-availability";
import { ArtifactPanelSearchShell } from "../epic-sidebar-artifact-search";
import {
  clearArtifactTypeFilters,
  toggleArtifactKindInAct,
} from "../test-support/artifact-type-filter-fixture";

const EPIC_ID = "epic-type-input";
const TAB_ID = "tab-type-input";

const hostClientFor = vi.hoisted(() => ({
  current: null as
    | import("@traycer-clients/shared/host-client/host-client").HostClient<
        import("@/lib/host").HostRpcRegistry
      >
    | null,
}));

// One object per state, not per render: the box keeps the last answer it was
// given in state, so a fresh object every render would re-render without end.
// A request that is not enabled has no answer, as the real hook reports it.
const searchAnswers = vi.hoisted(() => ({
  /** The `enabled` and `query` of every request the box has made, in order. */
  asked: [] as { readonly enabled: boolean; readonly query: string }[],
  disabled: {
    computerNeeded: false,
    isSuccess: false,
    isError: false,
    isFetching: false,
    data: undefined,
    error: null,
    refetch: () => Promise.resolve(),
  },
  enabled: {
    computerNeeded: false,
    isSuccess: true,
    isError: false,
    isFetching: false,
    data: { outcome: "ready", results: [], truncated: false },
    error: null,
    refetch: () => Promise.resolve(),
  },
}));

vi.mock("@/hooks/epic/use-epic-search-artifacts-query", () => ({
  useEpicSearchArtifacts: (args: {
    readonly enabled: boolean;
    readonly query: string;
  }) => {
    searchAnswers.asked.push({ enabled: args.enabled, query: args.query });
    return args.enabled ? searchAnswers.enabled : searchAnswers.disabled;
  },
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => null }),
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

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function HeaderSlot(): ReactNode {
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
  return <div ref={setRef} data-testid="header-slot" />;
}

/** The real availability gate, so the shell does not close the search it opens. */
function Availability(): ReactNode {
  return (
    <span data-testid="search-available">
      {useArtifactSearchAvailable() ? "yes" : "no"}
    </span>
  );
}

describe("the header search input while the Type filter changes", () => {
  beforeEach(() => {
    searchAnswers.asked.length = 0;
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    hostClientFor.current = rig.questions.hostClient;
    rig.lane.upsert([entryOf("spec-a", { title: "A" })]);
    usePanelHeaderSearchStore.setState({
      openBySurfaceKey: {},
      queryBySurfaceKey: {},
      slotBySurfaceKey: {},
    });
    clearArtifactTypeFilters([EPIC_ID]);
  });

  afterEach(() => {
    cleanup();
    clearArtifactTypeFilters([EPIC_ID]);
    usePanelHeaderSearchStore.setState({
      openBySurfaceKey: {},
      queryBySurfaceKey: {},
      slotBySurfaceKey: {},
    });
    disposeIndexLaneRig();
    hostClientFor.current = null;
  });

  it("keeps the same input node with its typed text, and does not give it focus, as Type is chosen and cleared", async () => {
    render(
      <rig.Wrapper>
        <button type="button">Elsewhere</button>
        <WhenSessionOpen>
          <HeaderSlot />
          <Availability />
          <ArtifactPanelSearchShell epicId={EPIC_ID} tabId={TAB_ID}>
            {null}
          </ArtifactPanelSearchShell>
        </WhenSessionOpen>
      </rig.Wrapper>,
    );
    await waitFor(() => {
      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
    });
    act(() => {
      __getOpenEpicRegistryForTests()
        .peek(EPIC_ID)
        ?.store.setState({ permissionRole: "editor" });
    });
    await waitFor(() => {
      expect(screen.getByTestId("search-available").textContent).toBe("yes");
    });
    act(() => {
      usePanelHeaderSearchStore.getState().openSearch(TAB_ID, "artifacts", "");
    });
    const input = await screen.findByLabelText("Search artifacts");
    if (!(input instanceof HTMLInputElement)) throw new Error("not an input");
    fireEvent.change(input, { target: { value: "needle" } });
    expect(input.value).toBe("needle");
    // The typing debounce has to pass first, so the input is exercised while
    // the text request is live, not before it has started.
    await waitFor(() => {
      expect(searchAnswers.asked.at(-1)).toEqual({
        enabled: true,
        query: "needle",
      });
    });
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();

    toggleArtifactKindInAct(EPIC_ID, "spec");

    expect(screen.getByLabelText("Search artifacts")).toBe(input);
    expect(input.value).toBe("needle");
    expect(document.activeElement).toBe(elsewhere);

    toggleArtifactKindInAct(EPIC_ID, "spec");

    expect(screen.getByLabelText("Search artifacts")).toBe(input);
    expect(input.value).toBe("needle");
    expect(document.activeElement).toBe(elsewhere);
  });
});

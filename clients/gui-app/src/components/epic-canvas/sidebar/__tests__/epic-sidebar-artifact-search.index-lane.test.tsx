/**
 * Artifact search where the task is read through the index lane, which carries
 * no read state: the read filter is unavailable, and opening a hit opens its
 * pin.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { Profiler, useCallback, useRef, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SearchArtifactHit,
  SearchArtifactsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useArtifactReadStateStore } from "@/stores/epics/artifact-read-state-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { ArtifactSearchBox } from "../epic-sidebar-artifact-search";
import { useArtifactSearchResults } from "../use-artifact-search-results";

const state = vi.hoisted(() => ({
  response: null as SearchArtifactsResponse | null,
  intents: [] as TileOpenIntent[],
}));

vi.mock("@/hooks/epic/use-epic-search-artifacts-query", () => ({
  useEpicSearchArtifacts: () => ({
    computerNeeded: false,
    isSuccess: true,
    isError: false,
    isFetching: false,
    data: state.response,
    error: null,
    refetch: () => Promise.resolve(),
  }),
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: (intent: TileOpenIntent) => {
      state.intents.push(intent);
      return null;
    },
  }),
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

const TAB_ID = "tab-search";

function hitOf(artifactId: string): SearchArtifactHit {
  return {
    artifactId,
    kind: "spec",
    title: `Hit ${artifactId}`,
    status: null,
    relativePath: `${artifactId}.md`,
    breadcrumb: [],
    sources: ["title"],
    score: 1,
    snippets: [],
  };
}

function respondWith(ids: readonly string[]): void {
  state.response = {
    outcome: "ready",
    results: ids.map(hitOf),
    truncated: false,
  };
}

function SearchSlot(): ReactElement {
  const register = usePanelHeaderSearchStore((s) => s.registerSearchSlot);
  const slot = useRef<HTMLDivElement | null>(null);
  const setRef = useCallback(
    (element: HTMLDivElement | null) => {
      slot.current = element;
      if (element !== null) register(TAB_ID, "artifacts", element);
    },
    [register],
  );
  return <div ref={setRef} />;
}

function searchBox(query: string): ReactElement {
  return (
    <InIndexLaneTask>
      <SearchSlot />
      <ArtifactSearchBox
        epicId={TASK_EPIC_ID}
        tabId={TAB_ID}
        searchQuery={query}
        debouncedQuery={query}
      />
    </InIndexLaneTask>
  );
}

function renderSearch(): RenderResult {
  return render(searchBox("hit"));
}

/** Opens the task on the lane so its index session is published. */
async function attachedLane(): Promise<FakeEpicIndexLane> {
  const lane = indexLaneWith([entryOf("m1", {})]);
  render(<InIndexLaneTask>{null}</InIndexLaneTask>);
  await waitFor(() =>
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).not.toBeNull(),
  );
  await waitFor(() => expect(lane.sessions).toHaveLength(1));
  cleanup();
  return lane;
}

function hits(): string[] {
  return screen
    .queryAllByRole("option")
    .map((option) => option.getAttribute("data-testid") ?? "");
}

beforeEach(() => {
  resetIndexLaneTask();
  state.intents.length = 0;
  state.response = null;
  usePanelHeaderSearchStore.setState({
    openBySurfaceKey: {},
    queryBySurfaceKey: {},
    slotBySurfaceKey: {},
  });
  useLeftPanelStore.getState().setArtifactRead(TASK_EPIC_ID, "all");
  useArtifactReadStateStore.setState({
    seedAtByEpic: {},
    lastSeenByArtifact: {},
  });
});
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

describe("artifact search read filter through the index lane", () => {
  it.each(["unread", "read"] as const)(
    "says the %s filter is unavailable, shows no hit and takes no hit pins, as the lane carries no read state",
    async (filter) => {
      const lane = await attachedLane();
      lane.upsert([entryOf("fresh", {}), entryOf("seen", {})]);
      respondWith(["fresh", "seen"]);
      useLeftPanelStore.getState().setArtifactRead(TASK_EPIC_ID, filter);

      renderSearch();

      expect(
        await screen.findByTestId(
          "epic-artifact-search-read-filter-unavailable",
        ),
      ).toBeTruthy();
      expect(screen.getByRole("status").textContent).toBe(
        "Read state isn't available right now.",
      );
      expect(hits()).toEqual([]);
      expect(lane.session.sentOfKind("pin")).toEqual([]);
    },
  );

  it("holds no pin for the hits when the filter is All", async () => {
    const lane = await attachedLane();
    lane.upsert([entryOf("fresh", {})]);
    respondWith(["fresh"]);

    renderSearch();
    await waitFor(() =>
      expect(hits()).toEqual(["epic-artifact-search-result-fresh"]),
    );

    expect(lane.session.sentOfKind("pin")).toEqual([]);
  });
});

describe("artifact search results through the index lane", () => {
  it("does not render again when an artifact is marked read", async () => {
    const lane = await attachedLane();
    lane.upsert([entryOf("fresh", {})]);
    respondWith(["fresh"]);
    const renders = { count: 0 };
    function ResultsProbe(): ReactElement {
      const { results } = useArtifactSearchResults({
        epicId: TASK_EPIC_ID,
        debouncedQuery: "hit",
      });
      return <p>{`${String(results.length)} hits`}</p>;
    }
    render(
      <InIndexLaneTask>
        <Profiler
          id="results-probe"
          onRender={() => {
            renders.count += 1;
          }}
        >
          <ResultsProbe />
        </Profiler>
      </InIndexLaneTask>,
    );
    await screen.findByText("1 hits");
    const before = renders.count;

    act(() => {
      useArtifactReadStateStore.getState().markRead(TASK_EPIC_ID, "fresh", 5);
    });

    // The mark took effect, so the store did change under the probe.
    expect(
      useArtifactReadStateStore.getState().lastSeenByArtifact[TASK_EPIC_ID]
        .fresh,
    ).toBe(5);
    expect(renders.count).toBe(before);
  });
});

describe("keyboard selection in artifact search through the index lane", () => {
  async function threeHits(): Promise<void> {
    const lane = await attachedLane();
    lane.upsert([entryOf("u1", {}), entryOf("u2", {}), entryOf("seen", {})]);
    respondWith(["u1", "u2", "seen"]);
  }

  function activeHit(): string | null {
    return (
      screen
        .queryAllByRole("option")
        .find((option) => option.getAttribute("aria-selected") === "true")
        ?.getAttribute("data-testid") ?? null
    );
  }

  it("moves the active hit with the arrow keys, and opens it on Enter", async () => {
    await threeHits();
    renderSearch();
    await waitFor(() => expect(hits()).toHaveLength(3));
    const input = screen.getByLabelText("Search artifacts");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(activeHit()).toBe("epic-artifact-search-result-u2");
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(
        state.intents.map((intent) =>
          intent instanceof Object && "node" in intent ? intent.node : null,
        ),
      ).toEqual([expect.objectContaining({ id: "u2" })]),
    );
  });

  it("resets the active hit to the top for a new response", async () => {
    await threeHits();
    const view = renderSearch();
    await waitFor(() => expect(hits()).toHaveLength(3));
    fireEvent.keyDown(screen.getByLabelText("Search artifacts"), {
      key: "ArrowDown",
    });
    expect(activeHit()).toBe("epic-artifact-search-result-u2");

    respondWith(["u1", "u2", "seen"]);
    view.rerender(searchBox("hit again"));

    await waitFor(() =>
      expect(activeHit()).toBe("epic-artifact-search-result-u1"),
    );
  });
});

describe("opening an artifact search hit through the index lane", () => {
  it("opens a live pin with the pin's kind and title", async () => {
    const lane = await attachedLane();
    lane.upsert([entryOf("doc", { kind: "ticket", title: "Pinned ticket" })]);
    respondWith(["doc"]);
    renderSearch();

    fireEvent.click(
      await screen.findByTestId("epic-artifact-search-result-doc"),
    );

    await waitFor(() =>
      expect(state.intents.map((intent) => intent.node)).toEqual([
        expect.objectContaining({
          id: "doc",
          type: "ticket",
          name: "Pinned ticket",
          hostId: "host-1",
        }),
      ]),
    );
  });

  it("shows the stale marker for a deleted artifact and for one the lane does not know, and opens nothing", async () => {
    const lane = await attachedLane();
    lane.remove([markerOf("gone")]);
    respondWith(["gone", "never"]);
    renderSearch();

    fireEvent.click(
      await screen.findByTestId("epic-artifact-search-result-gone"),
    );
    await waitFor(() =>
      expect(screen.getByText("This artifact no longer exists.")).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId("epic-artifact-search-result-never"));
    await waitFor(() =>
      expect(
        screen
          .getByTestId("epic-artifact-search-result-never")
          .textContent.includes("This artifact no longer exists."),
      ).toBe(true),
    );

    expect(state.intents).toEqual([]);
  });
});

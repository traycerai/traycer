/**
 * Artifact search where the task is read through the index lane: the read
 * filter classifies by each hit's pin, and opening a hit opens its pin.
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
import { useCallback, useRef, type ReactElement } from "react";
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
import { EPIC_INDEX_MAX_PINS } from "@traycer/protocol/host/epic/index-subscribe";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { ArtifactSearchBox } from "../epic-sidebar-artifact-search";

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

/** Opens the task on the lane so its index session is published, with the device's read watermark in place. */
async function attachedLane(): Promise<FakeEpicIndexLane> {
  const lane = indexLaneWith([entryOf("m1", { activity: "5" })]);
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
});
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

describe("artifact search read filter through the index lane", () => {
  it("keeps the hits whose pin is unread for this device, and drops a hit whose pin is not live", async () => {
    const lane = await attachedLane();
    lane.upsert([
      entryOf("fresh", { activity: "9" }),
      entryOf("seen", { activity: "3" }),
    ]);
    lane.remove([markerOf("gone")]);
    respondWith(["fresh", "seen", "gone", "never"]);
    useLeftPanelStore.getState().setArtifactRead(TASK_EPIC_ID, "unread");

    renderSearch();

    await waitFor(() =>
      expect(hits()).toEqual(["epic-artifact-search-result-fresh"]),
    );
  });

  it("keeps the read hits under the Read filter", async () => {
    const lane = await attachedLane();
    lane.upsert([
      entryOf("fresh", { activity: "9" }),
      entryOf("seen", { activity: "3" }),
    ]);
    respondWith(["fresh", "seen"]);
    useLeftPanelStore.getState().setArtifactRead(TASK_EPIC_ID, "read");

    renderSearch();

    await waitFor(() =>
      expect(hits()).toEqual(["epic-artifact-search-result-seen"]),
    );
  });

  it("reads as loading, not as no matches, while a hit's pin has no answer yet", async () => {
    const lane = await attachedLane();
    lane.upsert([entryOf("fresh", { activity: "9" })]);
    lane.session.hold();
    respondWith(["fresh"]);
    useLeftPanelStore.getState().setArtifactRead(TASK_EPIC_ID, "unread");

    renderSearch();
    await waitFor(() =>
      expect(screen.getByTestId("epic-artifact-search-loading")).toBeTruthy(),
    );
    expect(screen.queryByTestId("epic-artifact-search-empty")).toBeNull();

    act(() => lane.session.resume());

    await waitFor(() =>
      expect(hits()).toEqual(["epic-artifact-search-result-fresh"]),
    );
  });

  it("waits on a hit whose pin is pending after a previous answer, and shows it on its fresh answer", async () => {
    const lane = await attachedLane();
    lane.upsert([entryOf("fresh", { activity: "9" })]);
    respondWith(["fresh"]);
    useLeftPanelStore.getState().setArtifactRead(TASK_EPIC_ID, "unread");
    renderSearch();
    await waitFor(() =>
      expect(hits()).toEqual(["epic-artifact-search-result-fresh"]),
    );

    act(() => lane.session.drop());

    expect(hits()).toEqual([]);
    expect(screen.getByTestId("epic-artifact-search-loading")).toBeTruthy();
    expect(screen.queryByTestId("epic-artifact-search-empty")).toBeNull();
    act(() => lane.session.connect());
    await waitFor(() =>
      expect(hits()).toEqual(["epic-artifact-search-result-fresh"]),
    );
  });

  it("waits on a live answer given while read state was withheld until the hit is answered again", async () => {
    const lane = await attachedLane();
    lane.upsert([entryOf("fresh", { activity: "9" })]);
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (session === null) throw new Error("no index session");
    act(() => lane.setWithheld("historyNotEstablished"));
    session.acquirePin("fresh", "row");
    await waitFor(() => expect(lane.session.sentOfKind("pin")).toHaveLength(1));
    // The app hears read state in force again before the pin is answered again.
    act(() =>
      lane.session.deliver({
        kind: "standing",
        hasBinaryPayload: false,
        authorityEpoch: lane.authorityEpoch,
        readMarks: { state: "applied", history: "history-1" },
        indexConfirmed: true,
      }),
    );
    respondWith(["fresh"]);
    useLeftPanelStore.getState().setArtifactRead(TASK_EPIC_ID, "unread");

    renderSearch();

    expect(
      await screen.findByTestId("epic-artifact-search-loading"),
    ).toBeTruthy();
    expect(hits()).toEqual([]);
    expect(screen.queryByTestId("epic-artifact-search-empty")).toBeNull();
    act(() => lane.setWithheld(null));
    act(() => lane.upsert([entryOf("fresh", { activity: "12" })]));
    await waitFor(() =>
      expect(hits()).toEqual(["epic-artifact-search-result-fresh"]),
    );
  });

  it("does not show a hit as read, or as no matches, when it is pinned again after read state was withheld", async () => {
    const lane = await attachedLane();
    lane.upsert([entryOf("fresh", { activity: "9" })]);
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (session === null) throw new Error("no index session");
    act(() => lane.setWithheld("historyNotEstablished"));
    const release = session.acquirePin("fresh", "row");
    await waitFor(() => expect(lane.session.sentOfKind("pin")).toHaveLength(1));
    act(release);
    await waitFor(() =>
      expect(lane.session.sentOfKind("unpin")).toHaveLength(1),
    );
    act(() => lane.setWithheld(null));
    lane.session.hold();
    lane.upsert([entryOf("fresh", { activity: "12" })]);
    respondWith(["fresh"]);
    useLeftPanelStore.getState().setArtifactRead(TASK_EPIC_ID, "unread");

    renderSearch();

    expect(
      await screen.findByTestId("epic-artifact-search-loading"),
    ).toBeTruthy();
    expect(hits()).toEqual([]);
    expect(screen.queryByTestId("epic-artifact-search-empty")).toBeNull();
    act(() => lane.session.resume());
    await waitFor(() =>
      expect(hits()).toEqual(["epic-artifact-search-result-fresh"]),
    );
  });

  it("shows the answered hits that match while a later hit's pin waits past the pin budget", async () => {
    const lane = await attachedLane();
    lane.upsert([
      entryOf("fresh", { activity: "9" }),
      entryOf("late", { activity: "9" }),
    ]);
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (session === null) throw new Error("no index session");
    for (let index = 0; index < EPIC_INDEX_MAX_PINS - 1; index += 1) {
      session.acquirePin(`filler-${String(index)}`, "row");
    }
    await waitFor(() =>
      expect(
        lane.session.sentOfKind("pin").flatMap((f) => f.pins),
      ).toHaveLength(EPIC_INDEX_MAX_PINS - 1),
    );
    respondWith(["fresh", "late"]);
    useLeftPanelStore.getState().setArtifactRead(TASK_EPIC_ID, "unread");

    renderSearch();

    await waitFor(() =>
      expect(hits()).toEqual(["epic-artifact-search-result-fresh"]),
    );
    expect(screen.queryByTestId("epic-artifact-search-loading")).toBeNull();
  });

  it("releases the hit pins when the query is cleared", async () => {
    const lane = await attachedLane();
    lane.upsert([entryOf("fresh", { activity: "9" })]);
    respondWith(["fresh"]);
    useLeftPanelStore.getState().setArtifactRead(TASK_EPIC_ID, "unread");
    const view = renderSearch();
    await waitFor(() =>
      expect(hits()).toEqual(["epic-artifact-search-result-fresh"]),
    );

    view.rerender(searchBox(""));

    await waitFor(() =>
      expect(
        lane.session.sentOfKind("unpin").flatMap((frame) => frame.artifactIds),
      ).toEqual(["fresh"]),
    );
  });

  it("says the read filter is unavailable, and takes no hit pins, while the lane withholds read state", async () => {
    const lane = await attachedLane();
    lane.upsert([entryOf("fresh", { activity: "9" })]);
    act(() => lane.setWithheld("historyNotEstablished"));
    respondWith(["fresh"]);
    useLeftPanelStore.getState().setArtifactRead(TASK_EPIC_ID, "unread");

    renderSearch();

    expect(
      await screen.findByTestId("epic-artifact-search-read-filter-unavailable"),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe(
      "Read state isn't available right now.",
    );
    expect(lane.session.sentOfKind("pin")).toEqual([]);
  });

  it("holds no pin for the hits when the filter is All", async () => {
    const lane = await attachedLane();
    lane.upsert([entryOf("fresh", { activity: "9" })]);
    respondWith(["fresh"]);

    renderSearch();
    await waitFor(() =>
      expect(hits()).toEqual(["epic-artifact-search-result-fresh"]),
    );

    expect(lane.session.sentOfKind("pin")).toEqual([]);
  });
});

describe("keyboard selection in artifact search through the index lane", () => {
  /** Two unread hits show, and a third hit's pin waits for room on the wire. */
  async function twoShownOneWaiting(): Promise<{
    readonly lane: FakeEpicIndexLane;
    readonly freeRoom: () => void;
  }> {
    const lane = await attachedLane();
    lane.upsert([
      entryOf("u1", { activity: "9" }),
      entryOf("u2", { activity: "9" }),
      entryOf("seen", { activity: "3" }),
    ]);
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (session === null) throw new Error("no index session");
    const fillers = Array.from(
      { length: EPIC_INDEX_MAX_PINS - 2 },
      (_, index) => session.acquirePin(`filler-${String(index)}`, "row"),
    );
    await waitFor(() =>
      expect(
        lane.session.sentOfKind("pin").flatMap((frame) => frame.pins),
      ).toHaveLength(EPIC_INDEX_MAX_PINS - 2),
    );
    respondWith(["u1", "u2", "seen"]);
    useLeftPanelStore.getState().setArtifactRead(TASK_EPIC_ID, "unread");
    return { lane, freeRoom: () => fillers[0]() };
  }

  function activeHit(): string | null {
    return (
      screen
        .queryAllByRole("option")
        .find((option) => option.getAttribute("aria-selected") === "true")
        ?.getAttribute("data-testid") ?? null
    );
  }

  it("keeps the active hit, by artifact, while another hit's pin answers, and opens it on Enter", async () => {
    const { freeRoom } = await twoShownOneWaiting();
    renderSearch();
    await waitFor(() =>
      expect(hits()).toEqual([
        "epic-artifact-search-result-u1",
        "epic-artifact-search-result-u2",
      ]),
    );
    const input = screen.getByLabelText("Search artifacts");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(activeHit()).toBe("epic-artifact-search-result-u2");

    act(freeRoom);
    await waitFor(() =>
      expect(screen.queryByTestId("epic-artifact-search-loading")).toBeNull(),
    );
    await waitFor(() =>
      expect(
        getEpicSessionController()
          .readArtifactIndexSession(TASK_EPIC_ID)
          ?.store.getState().pins["seen"]?.answer,
      ).toBeTruthy(),
    );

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
    await twoShownOneWaiting();
    const view = renderSearch();
    await waitFor(() => expect(hits()).toHaveLength(2));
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

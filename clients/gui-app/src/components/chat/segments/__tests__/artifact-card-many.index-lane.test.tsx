/** Many artifact cards in one tab, read through the index lane, hold one row pin per distinct artifact. */
import type { ReactElement } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { EPIC_INDEX_MAX_PINS } from "@traycer/protocol/host/epic/index-subscribe";
import { ArtifactCardSegment } from "@/components/chat/segments/artifact-card-segment";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  attachIndexLane,
  disposeIndexLaneTask,
  indexLaneWith,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => null }),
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

const DISTINCT = 200;
const DUPLICATED = 40;

function idOf(index: number): string {
  return `card-${String(index).padStart(3, "0")}`;
}

const DISTINCT_IDS = Array.from({ length: DISTINCT }, (_, index) =>
  idOf(index),
);
const CARD_IDS = [...DISTINCT_IDS, ...DISTINCT_IDS.slice(0, DUPLICATED)];

function entries() {
  return DISTINCT_IDS.map((id) => entryOf(id, { title: `Title of ${id}` }));
}

function Cards(): ReactElement {
  return (
    <InIndexLaneTask>
      <TabHostContext.Provider value="host-1">
        {CARD_IDS.map((id, index) => (
          <ArtifactCardSegment
            // Duplicates repeat an id, so the position keeps the keys apart.
            key={`${id}:${String(index)}`}
            findUnitId={null}
            operation="update"
            artifactKind="spec"
            artifactId={id}
            title="Captured label"
            change={null}
          />
        ))}
      </TabHostContext.Provider>
    </InIndexLaneTask>
  );
}

function rowPins(lane: FakeEpicIndexLane): string[] {
  return lane.session.sentOfKind("pin").flatMap((frame) =>
    frame.pins.map((pin) => {
      expect(pin.grade).toBe("row");
      return pin.artifactId;
    }),
  );
}

function onTheWire(lane: FakeEpicIndexLane): Set<string> {
  const wire = new Set(rowPins(lane));
  for (const frame of lane.session.sentOfKind("unpin")) {
    for (const id of frame.artifactIds) wire.delete(id);
  }
  return wire;
}

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

describe("artifact cards, many in one tab, through the index lane", () => {
  it("holds one row pin per distinct artifact, draws every answer, and leaves no pin on the wire when unmounted", async () => {
    const lane = indexLaneWith(entries());
    const view = render(<Cards />);

    await waitFor(() =>
      expect(screen.queryAllByText("Captured label")).toHaveLength(0),
    );
    expect(rowPins(lane).sort()).toEqual(DISTINCT_IDS);
    expect(screen.getAllByText(`Title of ${idOf(0)}`)).toHaveLength(2);
    expect(screen.getAllByText(`Title of ${idOf(DISTINCT - 1)}`)).toHaveLength(
      1,
    );

    view.unmount();

    await waitFor(() => expect(onTheWire(lane).size).toBe(0));
  });

  it("waits with no missing treatment while the budget is full from elsewhere, then draws once a slot frees", async () => {
    const lane = indexLaneWith(entries());
    await attachIndexLane(lane);
    const session =
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
    if (session === null) throw new Error("no index session");
    const fillers = Array.from({ length: EPIC_INDEX_MAX_PINS }, (_, index) =>
      session.acquirePin(`filler-${String(index)}`, "row"),
    );
    await waitFor(() => expect(onTheWire(lane).size).toBe(EPIC_INDEX_MAX_PINS));

    render(<Cards />);

    await waitFor(() =>
      expect(screen.getAllByText("Captured label")).toHaveLength(
        CARD_IDS.length,
      ),
    );
    expect(document.querySelector(".line-through")).toBeNull();
    expect(onTheWire(lane).size).toBe(EPIC_INDEX_MAX_PINS);

    act(() => {
      for (const release of fillers.slice(0, DISTINCT)) release();
    });

    await waitFor(() =>
      expect(screen.queryAllByText("Captured label")).toHaveLength(0),
    );
    expect(screen.getAllByText(`Title of ${idOf(0)}`)).toHaveLength(2);
    expect(document.querySelector(".line-through")).toBeNull();
  });
});

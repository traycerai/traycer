import { act, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  EPIC_ID,
  REFUSED_PAIRS,
  feedPageAt,
  feedReadFixture,
  claimSharedFeed,
  openerCalls,
  pairReadFixture,
  publish,
  reads,
  sent,
  setup,
} from "./agent-conversation-tab-test-support";
import { pairCursor } from "./pair-read-fixtures";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";

describe("agent conversation beside the graph", () => {
  it("keeps the fallback’s cursor and tail independent of the graph", async () => {
    const graph = await claimSharedFeed([sent(20, "Only held by the graph")]);
    pairReadFixture.pages = [REFUSED_PAIRS];
    feedReadFixture.pages = [
      feedPageAt([sent(100, "Conversation page")], 100, null),
    ];
    const { view } = setup(true, true);
    await reads(1);
    await publish();

    expect(openerCalls.calls).toHaveLength(1);
    const [tail] = openerCalls.calls;
    expect(tail.readSinceCursor()).toEqual(pairCursor(100));
    expect(screen.getByText("Conversation page")).toBeTruthy();
    expect(screen.queryByText("Only held by the graph")).toBeNull();

    act(() => {
      useCommGraphTimelineStore.getState().jumpToCursor(EPIC_ID, {
        hostId: "host-a",
        id: 10,
        timestamp: 10_000,
        eventId: pairCursor(10).eventId,
      });
      const arrival = sent(101, "One live row");
      graph.request.handlers.onEvent(arrival);
      tail.handlers.onEvent(arrival);
    });
    await publish();

    expect(screen.getAllByText("One live row")).toHaveLength(1);
    expect(screen.getByText("Conversation page")).toBeTruthy();
    expect(feedReadFixture.requests).toHaveLength(1);

    view.unmount();
    expect(openerCalls.closes[0]).toHaveBeenCalledOnce();
    act(() =>
      graph.request.handlers.onEvent(sent(102, "Graph keeps following")),
    );
    expect(graph.request.readSinceCursor()).toEqual(pairCursor(102));
    graph.release();
  });
});

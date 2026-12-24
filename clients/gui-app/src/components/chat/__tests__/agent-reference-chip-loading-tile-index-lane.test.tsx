/**
 * The loading-tile observer of a chip click, on a task whose artifacts are
 * read through the index lane: it keeps the chat id's record pinned while it
 * runs, releases it when it stops, and clears a mismatch only on an answer.
 */
import {
  CHAT,
  MISMATCH,
  OTHER_OWNER,
  OWNER,
  TASK,
  baselineArrives,
  mountHiddenTile,
  selectedTargetInstance,
  showSpec,
  INSTANCE,
} from "./agent-reference-chip-loading-tile-harness";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  laneOf,
  laneRecordPort,
  type LaneRecordPort,
} from "@/components/chat/__tests__/agent-record-lane-listing";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

let lane: LaneRecordPort | null = null;

afterEach(() => {
  lane?.dispose();
  lane = null;
});

/**
 * The task's handle, which the app built over no lane, reads and holds the
 * records of a real record port on a real index session, and says when they
 * move. `holds` records each hold taken and whether it has been released.
 */
function readThroughLane(
  handle: OpenEpicStoreHandle,
  records: LaneRecordPort,
): { readonly live: () => number; readonly taken: () => number } {
  const holds: { released: boolean }[] = [];
  vi.spyOn(handle, "pinnedArtifactRecordIn").mockImplementation((_, id) =>
    records.port.read(id),
  );
  vi.spyOn(handle, "subscribeArtifactRecords").mockImplementation((listener) =>
    records.port.subscribe(listener),
  );
  vi.spyOn(handle, "holdArtifactRecord").mockImplementation((id) => {
    const hold = { released: false };
    holds.push(hold);
    const release = records.port.hold(id);
    return () => {
      hold.released = true;
      release();
    };
  });
  return {
    live: () => holds.filter((hold) => !hold.released).length,
    taken: () => holds.length,
  };
}

describe("a chip's selection of a pending tile, on a task read through the index lane", () => {
  it("keeps the chat id's record pinned while the selection is observed and lets it go when the selection ends", async () => {
    const { chip, handle } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    const records = laneRecordPort({
      epicId: TASK,
      readsThroughLane: true,
      lane: laneOf([], "sync"),
    });
    lane = records;
    const session = records.session();
    if (session === null) throw new Error("no index session is open");
    const holds = readThroughLane(handle, records);

    fireEvent.click(chip);

    await waitFor(() => {
      expect(selectedTargetInstance()).toBe(INSTANCE);
    });
    await waitFor(() => {
      expect(holds.taken()).toBe(2);
      expect(holds.live(), "the click's own hold is gone").toBe(1);
    });
    expect(records.isPinned(session, CHAT)).toBe(true);

    showSpec();

    await waitFor(() => {
      expect(holds.live()).toBe(0);
    });
    await waitFor(() => {
      expect(records.isPinned(session, CHAT)).toBe(false);
    });
  });

  it("keeps a mismatch while the record is pending, and clears it when the lane answers", async () => {
    const { chip, handle, stream } = await mountHiddenTile({
      state: "loading",
      behind: "pane",
    });
    lane = laneRecordPort({
      epicId: TASK,
      readsThroughLane: true,
      lane: laneOf([], "sync"),
    });
    readThroughLane(handle, lane);
    fireEvent.click(chip);
    await waitFor(() => {
      expect(selectedTargetInstance()).toBe(INSTANCE);
    });
    await baselineArrives(stream, OTHER_OWNER);
    await screen.findByText(MISMATCH);
    const next = laneOf([], "queued");
    lane.bind(next);

    await baselineArrives(stream, OWNER);

    expect(screen.queryByText(MISMATCH)).not.toBeNull();
    next.flush();
    await waitFor(() => {
      expect(screen.queryByText(MISMATCH)).toBeNull();
    });
  });
});

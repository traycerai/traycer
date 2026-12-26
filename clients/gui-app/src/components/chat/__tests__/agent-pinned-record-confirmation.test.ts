/**
 * A handle on an index lane reads an `unknown` or `deleted` record only while
 * the answer was given, and has been held, under a confirmed index; a `live`
 * record is never revoked by it.
 */
import {
  pinFrameCount,
  waitForPinFrame,
} from "@/stores/epics/artifact-index/test-support/pin-frame";
import { afterEach, describe, expect, it } from "vitest";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  laneOf,
  openLaneListing,
  untilRecordIs,
  type LaneListing,
} from "@/components/chat/__tests__/agent-record-lane-listing";
import { listedAgentMatchIn } from "@/components/chat/located-agent-open";

const LIVE_ID = "artifact-live";
const NEGATIVE_ID = "artifact-negative";
const FRESH_ID = "artifact-fresh";
const EPIC_ID = "epic-confirmation";
const HOST_ID = "host-confirmation";

let listing: LaneListing | null = null;

afterEach(() => {
  listing?.dispose();
  listing = null;
});

function openOn(lane: FakeEpicIndexLane): LaneListing {
  listing = openLaneListing({
    epicId: EPIC_ID,
    hostId: HOST_ID,
    chats: [],
    readsThroughLane: true,
    lane,
    register: false,
    arm: "lanes",
  });
  return listing;
}

describe("pinnedArtifactRecordIn on a lane whose index loses its confirmation", () => {
  it.each([
    {
      name: "unknown",
      answered: "unknown",
      setUp: (): FakeEpicIndexLane => laneOf([], "sync"),
    },
    {
      name: "deleted",
      answered: "deleted",
      setUp: (): FakeEpicIndexLane => {
        const lane = laneOf([], "sync");
        lane.remove([markerOf(NEGATIVE_ID), markerOf(FRESH_ID)]);
        return lane;
      },
    },
  ] as const)(
    "reads a $name answer as pending once the confirmation drops, and still pending after it is restored, until the pin is answered afresh; a live one stays live",
    async ({ answered, setUp }) => {
      const lane = setUp();
      lane.upsert([entryOf(LIVE_ID, { kind: "spec" })]);
      const { handle, session } = openOn(lane);
      const index = session();
      if (index === null) throw new Error("no index session is open");
      handle.holdArtifactRecord(LIVE_ID);
      handle.holdArtifactRecord(NEGATIVE_ID);
      await untilRecordIs(handle, LIVE_ID, "live");
      await untilRecordIs(handle, NEGATIVE_ID, answered);

      lane.setIndexConfirmed(false);
      await untilRecordIs(handle, NEGATIVE_ID, "pending");
      const before = pinFrameCount(lane, NEGATIVE_ID);
      lane.mode = "queued";
      lane.setIndexConfirmed(true);
      await waitForPinFrame(lane, NEGATIVE_ID, before + 1);

      const state = handle.store.getState();
      expect(handle.pinnedArtifactRecordIn(state, NEGATIVE_ID)?.state).toBe(
        "pending",
      );
      expect(handle.pinnedArtifactRecordIn(state, LIVE_ID)?.state).toBe("live");
      lane.flush();
      await untilRecordIs(handle, NEGATIVE_ID, answered);
      lane.mode = "sync";
      handle.holdArtifactRecord(FRESH_ID);
      await untilRecordIs(handle, FRESH_ID, answered);
    },
  );

  it("collides once the artifact turns live after a same-epoch drop and restore, never reading the stale negative as absence", async () => {
    const lane = laneOf([], "sync");
    const { handle, session } = openOn(lane);
    const index = session();
    if (index === null) throw new Error("no index session is open");
    handle.holdArtifactRecord(NEGATIVE_ID);
    await untilRecordIs(handle, NEGATIVE_ID, "unknown");
    lane.setIndexConfirmed(false);
    await untilRecordIs(handle, NEGATIVE_ID, "pending");
    const before = pinFrameCount(lane, NEGATIVE_ID);
    lane.mode = "queued";
    lane.setIndexConfirmed(true);
    await waitForPinFrame(lane, NEGATIVE_ID, before + 1);
    const agent = {
      identity: {
        taskId: EPIC_ID,
        chatId: NEGATIVE_ID,
        ownerUserId: "owner-confirmation",
      },
      ownerHostId: HOST_ID,
      publicId: null,
    };
    expect(listedAgentMatchIn(handle, agent, HOST_ID)).toBe("pending");

    lane.upsert([entryOf(NEGATIVE_ID, { kind: "spec" })]);
    lane.flush();
    await untilRecordIs(handle, NEGATIVE_ID, "live");

    expect(listedAgentMatchIn(handle, agent, HOST_ID)).toBe("collides");
  });
});

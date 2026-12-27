/**
 * `holdAgentArtifactRecord`: one click's or focus request's hold on its task's
 * index lane, on a real open epic store over a real record port.
 */
import { sentPlanSince } from "@/stores/epics/artifact-index/test-support/sent-plan";
import { waitForPinFrame } from "@/stores/epics/artifact-index/test-support/pin-frame";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { waitFor } from "@testing-library/react";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  laneOf,
  openLaneListing,
  replaceInRegistry,
  untilIndexConfirmed,
  untilRecordIs,
  type LaneListing,
  type LaneListingInput,
} from "@/components/chat/__tests__/agent-record-lane-listing";
import {
  agentArtifactRecordBudget,
  holdAgentArtifactRecord,
  type AgentArtifactRecordBudget,
  type AgentArtifactRecordEnd,
  type AgentArtifactRecordHold,
} from "@/components/chat/agent-artifact-record-hold";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

const CHAT_ID = "chat-held";
const WAIT_MS = 5_000;
const EPIC_ID = "epic-held";

const listings: LaneListing[] = [];

function laneInput(lane: LaneListingInput["lane"]): LaneListingInput {
  return {
    epicId: EPIC_ID,
    hostId: "host-held",
    chats: [],
    readsThroughLane: true,
    lane,
    register: true,
    arm: null,
  };
}

function opened(input: LaneListingInput): LaneListing {
  const task = openLaneListing(input);
  listings.push(task);
  return task;
}

interface ObservedHold {
  readonly hold: AgentArtifactRecordHold;
  readonly onEnd: Mock<(end: AgentArtifactRecordEnd) => void>;
}

function holdWith(
  handle: OpenEpicStoreHandle,
  signal: AbortSignal,
  budget: AgentArtifactRecordBudget,
  endsOnLive: boolean,
): ObservedHold {
  const onEnd = vi.fn<(end: AgentArtifactRecordEnd) => void>();
  return {
    hold: holdAgentArtifactRecord(handle, CHAT_ID, {
      signal,
      budget,
      endsOnLive,
      onEnd,
    }),
    onEnd,
  };
}

function holdOn(
  handle: OpenEpicStoreHandle,
  signal: AbortSignal,
): ObservedHold {
  return holdWith(handle, signal, agentArtifactRecordBudget(), true);
}

/** How many `pin` frames the lane's session was sent for the chat id. */
function pinFramesFor(lane: FakeEpicIndexLane): number {
  return lane.session.sentFrames.filter(
    (frame) =>
      frame.kind === "pin" &&
      frame.pins.some((pin) => pin.artifactId === CHAT_ID),
  ).length;
}

/** Whether `settled` has resolved by the time the fake clock has run `ms`. */
async function settledAfter(
  hold: { readonly settled: Promise<void> },
  ms: number,
): Promise<boolean> {
  let settled = false;
  void hold.settled.then(() => {
    settled = true;
  });
  await vi.advanceTimersByTimeAsync(ms);
  return settled;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const task of listings.splice(0)) task.dispose();
  vi.useRealTimers();
});

describe("holdAgentArtifactRecord", () => {
  it("settles on the pin's answer before the deadline and ends nothing", async () => {
    const lane = laneOf([], "queued");
    const { handle } = opened(laneInput(lane));
    const { hold, onEnd } = holdOn(handle, new AbortController().signal);

    expect(await settledAfter(hold, WAIT_MS - 1)).toBe(false);
    lane.flush();
    await hold.settled;

    expect(hold.ended()).toBeNull();
    expect(onEnd).not.toHaveBeenCalled();
    expect(
      handle.pinnedArtifactRecordIn(handle.store.getState(), CHAT_ID),
    ).toEqual({ state: "unknown" });
    hold.release();
    expect(onEnd).not.toHaveBeenCalled();
  });

  it("ends expired at the deadline, releasing the pin, when the pin is never answered", async () => {
    const view = opened(laneInput(laneOf([], "queued")));
    const session = view.session();
    if (session === null) throw new Error("no index session is open");
    const { hold, onEnd } = holdOn(view.handle, new AbortController().signal);

    expect(await settledAfter(hold, WAIT_MS - 1)).toBe(false);
    expect(hold.ended()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await hold.settled;

    expect(hold.ended()).toBe("expired");
    expect(onEnd).toHaveBeenCalledExactlyOnceWith("expired");
    vi.useRealTimers();
    await waitFor(() => {
      expect(view.isPinned(session, CHAT_ID)).toBe(false);
    });
  });

  it("keeps watching after the first answer: a record pending again at the deadline ends it expired, releasing the pin", async () => {
    const lane = laneOf([], "sync");
    const view = opened(laneInput(lane));
    const session = view.session();
    if (session === null) throw new Error("no index session is open");
    const { hold, onEnd } = holdOn(view.handle, new AbortController().signal);
    await hold.settled;
    expect(hold.ended()).toBeNull();

    const beforeHold = lane.session.sentFrames.length;
    lane.setIndexConfirmed(false);
    await untilRecordIs(view.handle, CHAT_ID, "pending");
    await vi.advanceTimersByTimeAsync(WAIT_MS);

    expect(hold.ended()).toBe("expired");
    expect(onEnd).toHaveBeenCalledExactlyOnceWith("expired");
    expect(lane.session.sentFrames.slice(beforeHold)).toEqual([]);
    expect(view.isPinned(session, CHAT_ID)).toBe(true);

    lane.setIndexConfirmed(true);
    vi.useRealTimers();
    await waitFor(() => {
      expect(view.isPinned(session, CHAT_ID)).toBe(false);
    });
    expect(sentPlanSince(lane.session, beforeHold)).toEqual([
      `unpin ${CHAT_ID}`,
    ]);
  });

  it("ends expired when a pending record is first seen answered past the deadline, though its timer has not run", async () => {
    const lane = laneOf([], "queued");
    const view = opened(laneInput(lane));
    const session = view.session();
    if (session === null) throw new Error("no index session is open");
    const { hold, onEnd } = holdOn(view.handle, new AbortController().signal);

    vi.setSystemTime(Date.now() + WAIT_MS + 1_000);
    lane.flush();
    await hold.settled;

    expect(hold.ended()).toBe("expired");
    expect(onEnd).toHaveBeenCalledExactlyOnceWith("expired");
  });

  it("ends expired, not lost, when it first checks past the deadline with the task's handle already replaced", async () => {
    const view = opened(laneInput(laneOf([], "queued")));
    const { hold, onEnd } = holdOn(view.handle, new AbortController().signal);

    vi.setSystemTime(Date.now() + WAIT_MS + 1_000);
    listings.push(replaceInRegistry(view, laneInput(laneOf([], "queued"))));
    await hold.settled;

    expect(hold.ended()).toBe("expired");
    expect(onEnd).toHaveBeenCalledExactlyOnceWith("expired");
  });

  it("settles on one confirmed negative answer, which a synchronous subscriber reads as unknown while the answer is published, and ends nothing at the deadline", async () => {
    const view = opened(laneInput(laneOf([], "sync")));
    const seen: (string | undefined)[] = [];
    view.handle.subscribeArtifactRecords(() => {
      seen.push(
        view.handle.pinnedArtifactRecordIn(
          view.handle.store.getState(),
          CHAT_ID,
        )?.state,
      );
    });
    const { hold, onEnd } = holdOn(view.handle, new AbortController().signal);

    await vi.advanceTimersByTimeAsync(WAIT_MS * 2);

    expect(seen).toContain("unknown");
    expect(hold.ended()).toBeNull();
    expect(onEnd).not.toHaveBeenCalled();
    hold.release();
  });

  it("asks a negative answer made stale by a same-epoch drop and restore once more, and a hold taken before the previous holder's release flushes settles on the fresh answer", async () => {
    const lane = laneOf([], "sync");
    const view = opened(laneInput(lane));
    const index = view.session();
    if (index === null) throw new Error("no index session is open");
    const first = holdOn(view.handle, new AbortController().signal);
    await first.hold.settled;
    lane.setIndexConfirmed(false);
    await untilRecordIs(view.handle, CHAT_ID, "pending");
    lane.setIndexConfirmed(true);
    await untilIndexConfirmed(index, true);

    first.hold.release();
    const second = holdOn(view.handle, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(WAIT_MS * 2);

    expect(second.hold.ended()).toBeNull();
    expect(second.onEnd).not.toHaveBeenCalled();
    expect(
      view.handle.pinnedArtifactRecordIn(view.handle.store.getState(), CHAT_ID)
        ?.state,
    ).toBe("unknown");
    expect(pinFramesFor(lane), "the pin, and one re-pin").toBe(2);
    second.hold.release();
  });

  it("ends collided, once, releasing the pin, when the lane answers a live artifact at the chat id", async () => {
    const view = opened(
      laneInput(laneOf([entryOf(CHAT_ID, { kind: "spec" })], "sync")),
    );
    const session = view.session();
    if (session === null) throw new Error("no index session is open");
    const { hold, onEnd } = holdOn(view.handle, new AbortController().signal);

    await hold.settled;

    expect(hold.ended()).toBe("collided");
    expect(onEnd).toHaveBeenCalledExactlyOnceWith("collided");
    vi.useRealTimers();
    await waitFor(() => {
      expect(view.isPinned(session, CHAT_ID)).toBe(false);
    });
  });

  it("settles on a live answer, ending nothing and holding the pin, where the hold does not end on live", async () => {
    const view = opened(
      laneInput(laneOf([entryOf(CHAT_ID, { kind: "spec" })], "sync")),
    );
    const session = view.session();
    if (session === null) throw new Error("no index session is open");
    const { hold, onEnd } = holdWith(
      view.handle,
      new AbortController().signal,
      agentArtifactRecordBudget(),
      false,
    );

    await hold.settled;
    await vi.advanceTimersByTimeAsync(WAIT_MS * 2);

    expect(hold.ended()).toBeNull();
    expect(onEnd).not.toHaveBeenCalled();
    expect(
      view.handle.pinnedArtifactRecordIn(view.handle.store.getState(), CHAT_ID),
    ).toEqual({ state: "live", kind: "spec" });
    expect(view.isPinned(session, CHAT_ID)).toBe(true);
    hold.release();
  });

  it("ends collided when an answered negative record turns live during the wait", async () => {
    const lane = laneOf([], "sync");
    const view = opened(laneInput(lane));
    const { hold, onEnd } = holdOn(view.handle, new AbortController().signal);
    await hold.settled;
    expect(hold.ended()).toBeNull();

    lane.upsert([entryOf(CHAT_ID, { kind: "spec" })]);
    await untilRecordIs(view.handle, CHAT_ID, "live");

    expect(hold.ended()).toBe("collided");
    expect(onEnd).toHaveBeenCalledExactlyOnceWith("collided");
  });

  it("carries whether the record was pending from one hold to the next on one budget: a successor that first sees an answer past the deadline ends expired", async () => {
    const budget = agentArtifactRecordBudget();
    const first = opened(laneInput(laneOf([], "queued")));
    const earlier = holdWith(
      first.handle,
      new AbortController().signal,
      budget,
      true,
    );
    expect(budget.pending).toBe(true);
    vi.setSystemTime(budget.deadline - 1);
    const successor = replaceInRegistry(first, laneInput(laneOf([], "sync")));
    listings.push(successor);
    await earlier.hold.settled;
    expect(earlier.hold.ended()).toBe("lost");
    successor.handle.holdArtifactRecord(CHAT_ID);
    await untilRecordIs(successor.handle, CHAT_ID, "unknown");

    vi.setSystemTime(budget.deadline + 1);
    const later = holdWith(
      successor.handle,
      new AbortController().signal,
      budget,
      true,
    );

    expect(later.hold.ended()).toBe("expired");
    expect(later.onEnd).toHaveBeenCalledExactlyOnceWith("expired");
  });

  it("marks the shared budget pending when a handle that had answered and confirmed its pin stops serving the task, so a successor first seen answered past the deadline ends expired", async () => {
    const budget = agentArtifactRecordBudget();
    const first = opened(laneInput(laneOf([], "sync")));
    const earlier = holdWith(
      first.handle,
      new AbortController().signal,
      budget,
      true,
    );
    await earlier.hold.settled;
    expect(earlier.hold.ended()).toBeNull();
    expect(budget.pending, "the old handle's confirmed negative").toBe(false);

    vi.setSystemTime(budget.deadline - 1);
    const successor = replaceInRegistry(first, laneInput(laneOf([], "sync")));
    listings.push(successor);
    await vi.advanceTimersByTimeAsync(0);

    expect(earlier.hold.ended()).toBe("lost");
    expect(earlier.onEnd).toHaveBeenCalledExactlyOnceWith("lost");
    expect(budget.pending, "what the old handle answered proves nothing").toBe(
      true,
    );
    successor.handle.holdArtifactRecord(CHAT_ID);
    await untilRecordIs(successor.handle, CHAT_ID, "unknown");

    vi.setSystemTime(budget.deadline + 1);
    const later = holdWith(
      successor.handle,
      new AbortController().signal,
      budget,
      true,
    );

    expect(later.hold.ended()).toBe("expired");
    expect(later.onEnd).toHaveBeenCalledExactlyOnceWith("expired");
  });

  it("asks a negative answer that read pending for want of a confirmation once, not again for the same answer", async () => {
    const lane = laneOf([], "sync");
    lane.setIndexConfirmed(false);
    lane.remove([markerOf(CHAT_ID)]);
    const view = opened(laneInput(lane));
    const index = view.session();
    if (index === null) throw new Error("no index session is open");
    const { hold } = holdOn(view.handle, new AbortController().signal);
    await waitForPinFrame(lane, CHAT_ID, 1);
    expect(
      view.handle.pinnedArtifactRecordIn(view.handle.store.getState(), CHAT_ID)
        ?.state,
    ).toBe("pending");
    expect(pinFramesFor(lane)).toBe(1);

    lane.mode = "queued";
    lane.setIndexConfirmed(true);
    await waitForPinFrame(lane, CHAT_ID, 2);
    expect(
      view.handle.pinnedArtifactRecordIn(view.handle.store.getState(), CHAT_ID)
        ?.state,
    ).toBe("pending");
    lane.flush();
    await hold.settled;

    expect(
      view.handle.pinnedArtifactRecordIn(view.handle.store.getState(), CHAT_ID)
        ?.state,
    ).toBe("deleted");
    expect(pinFramesFor(lane), "the pin, and one re-pin").toBe(2);
    hold.release();
  });

  it("ends nothing when an answered record stays answered through the deadline", async () => {
    const view = opened(laneInput(laneOf([], "sync")));
    const { hold, onEnd } = holdOn(view.handle, new AbortController().signal);
    await hold.settled;

    await vi.advanceTimersByTimeAsync(WAIT_MS * 2);

    expect(hold.ended()).toBeNull();
    expect(onEnd).not.toHaveBeenCalled();
    hold.release();
  });

  it.each([
    { name: "aborted", early: false },
    { name: "already aborted", early: true },
  ])(
    "settles with no end and no onEnd when the wait is $name",
    async ({ early }) => {
      const { handle } = opened(laneInput(laneOf([], "queued")));
      const click = new AbortController();
      if (early) click.abort();
      const { hold, onEnd } = holdOn(handle, click.signal);

      click.abort();
      await hold.settled;
      await vi.advanceTimersByTimeAsync(WAIT_MS * 2);

      expect(hold.ended()).toBeNull();
      expect(onEnd).not.toHaveBeenCalled();
      hold.release();
    },
  );

  it("ends lost, once, when the handle's access is lost", async () => {
    const { handle } = opened(laneInput(laneOf([], "queued")));
    const { hold, onEnd } = holdOn(handle, new AbortController().signal);

    handle.store.setState({ accessLost: true });
    await hold.settled;

    expect(hold.ended()).toBe("lost");
    expect(onEnd).toHaveBeenCalledExactlyOnceWith("lost");
    hold.release();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("ends lost, once, when another handle is acquired for the task", async () => {
    const view = opened(laneInput(laneOf([], "queued")));
    const { hold, onEnd } = holdOn(view.handle, new AbortController().signal);

    listings.push(replaceInRegistry(view, laneInput(laneOf([], "queued"))));
    await hold.settled;

    expect(hold.ended()).toBe("lost");
    expect(onEnd).toHaveBeenCalledExactlyOnceWith("lost");
  });

  it("does not end when the registry merely holds no handle for the task", async () => {
    const view = opened(laneInput(laneOf([], "queued")));
    const { hold, onEnd } = holdOn(view.handle, new AbortController().signal);

    view.leaveRegistry();

    expect(await settledAfter(hold, WAIT_MS - 1)).toBe(false);
    expect(hold.ended()).toBeNull();
    expect(onEnd).not.toHaveBeenCalled();
    hold.release();
  });

  it("settles at once, ending nothing, on a handle that reads its projection", async () => {
    const view = opened({
      ...laneInput(null),
      readsThroughLane: false,
    });

    const { hold, onEnd } = holdOn(view.handle, new AbortController().signal);
    await hold.settled;
    await vi.advanceTimersByTimeAsync(WAIT_MS * 2);

    expect(hold.ended()).toBeNull();
    expect(onEnd).not.toHaveBeenCalled();
    hold.release();
  });

  it("releases the pin once: the lane's pin drops with the last holder, and a second release changes nothing", async () => {
    const lane = laneOf([], "sync");
    const view = opened(laneInput(lane));
    const session = view.session();
    if (session === null) throw new Error("no index session is open");
    const other = view.handle.holdArtifactRecord(CHAT_ID);
    const { hold } = holdOn(view.handle, new AbortController().signal);
    await hold.settled;
    expect(view.isPinned(session, CHAT_ID)).toBe(true);

    hold.release();
    hold.release();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(
      view.isPinned(session, CHAT_ID),
      "the other holder's pin still stands after two releases",
    ).toBe(true);

    other();
    vi.useRealTimers();
    await waitFor(() => {
      expect(view.isPinned(session, CHAT_ID)).toBe(false);
    });
  });
});

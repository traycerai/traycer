/**
 * `holdAgentArtifactRecord`: one click's or focus request's hold on its task's
 * index lane, on a real open epic store over a real record port.
 */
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
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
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
  holdAgentArtifactRecord,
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

function holdOn(
  handle: OpenEpicStoreHandle,
  signal: AbortSignal,
): ObservedHold {
  const onEnd = vi.fn<(end: AgentArtifactRecordEnd) => void>();
  return {
    hold: holdAgentArtifactRecord(handle, CHAT_ID, {
      signal,
      deadline: Date.now() + WAIT_MS,
      onEnd,
    }),
    onEnd,
  };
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
    const lane = laneOf([entryOf(CHAT_ID, { kind: "spec" })], "queued");
    const { handle } = opened(laneInput(lane));
    const { hold, onEnd } = holdOn(handle, new AbortController().signal);

    expect(await settledAfter(hold, WAIT_MS - 1)).toBe(false);
    lane.flush();
    await hold.settled;

    expect(hold.ended()).toBeNull();
    expect(onEnd).not.toHaveBeenCalled();
    expect(
      handle.pinnedArtifactRecordIn(handle.store.getState(), CHAT_ID),
    ).toEqual({ state: "live", kind: "spec" });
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

    lane.setIndexConfirmed(false);
    await untilRecordIs(view.handle, CHAT_ID, "pending");
    await vi.advanceTimersByTimeAsync(WAIT_MS);

    expect(hold.ended()).toBe("expired");
    expect(onEnd).toHaveBeenCalledExactlyOnceWith("expired");
    vi.useRealTimers();
    await waitFor(() => {
      expect(view.isPinned(session, CHAT_ID)).toBe(false);
    });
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

  it("expires a hold taken before the previous holder's release flushes, on a negative answer made stale by a same-epoch drop and restore", async () => {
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

    expect(second.hold.ended()).toBe("expired");
    expect(second.onEnd).toHaveBeenCalledExactlyOnceWith("expired");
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
    const lane = laneOf([entryOf(CHAT_ID, { kind: "spec" })], "sync");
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

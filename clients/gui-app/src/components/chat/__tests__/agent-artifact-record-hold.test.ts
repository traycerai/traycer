/**
 * `holdAgentArtifactRecord`: one click's or focus request's wait on its
 * task's index lane, on a real open epic store over a real record port.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  laneOf,
  openLaneListing,
  type LaneListing,
  type LaneListingInput,
} from "@/components/chat/__tests__/agent-record-lane-listing";
import { holdAgentArtifactRecord } from "@/components/chat/agent-artifact-record-hold";

const CHAT_ID = "chat-held";
const WAIT_MS = 5_000;

let listing: LaneListing | null = null;

function opened(input: LaneListingInput): LaneListing {
  listing = openLaneListing(input);
  return listing;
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
  listing?.dispose();
  listing = null;
  vi.useRealTimers();
});

describe("holdAgentArtifactRecord", () => {
  it("settles on the pin's answer before the deadline, with the budget not run out", async () => {
    const lane = laneOf([entryOf(CHAT_ID, { kind: "spec" })], "queued");
    const { handle } = opened({
      epicId: "epic-held",
      hostId: "host-held",
      chats: [],
      readsThroughLane: true,
      lane,
      register: true,
      arm: null,
    });
    const hold = holdAgentArtifactRecord(
      handle,
      CHAT_ID,
      new AbortController().signal,
      WAIT_MS,
    );

    expect(await settledAfter(hold, WAIT_MS - 1)).toBe(false);
    lane.flush();
    await hold.settled;

    expect(hold.expired()).toBe(false);
    expect(
      handle.pinnedArtifactRecordIn(handle.store.getState(), CHAT_ID),
    ).toEqual({ state: "live", kind: "spec" });
    hold.release();
  });

  it("settles at the deadline with the budget run out when the pin is never answered", async () => {
    const lane = laneOf([], "queued");
    const { handle } = opened({
      epicId: "epic-held",
      hostId: "host-held",
      chats: [],
      readsThroughLane: true,
      lane,
      register: true,
      arm: null,
    });
    const hold = holdAgentArtifactRecord(
      handle,
      CHAT_ID,
      new AbortController().signal,
      WAIT_MS,
    );

    expect(await settledAfter(hold, WAIT_MS - 1)).toBe(false);
    expect(hold.expired()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await hold.settled;

    expect(hold.expired()).toBe(true);
    hold.release();
  });

  it("settles at once, not expired, when the wait is aborted", async () => {
    const { handle } = opened({
      epicId: "epic-held",
      hostId: "host-held",
      chats: [],
      readsThroughLane: true,
      lane: laneOf([], "queued"),
      register: true,
      arm: null,
    });
    const click = new AbortController();
    const hold = holdAgentArtifactRecord(
      handle,
      CHAT_ID,
      click.signal,
      WAIT_MS,
    );

    click.abort();
    await hold.settled;

    expect(hold.expired()).toBe(false);
    hold.release();
  });

  it("settles at once on a signal already aborted", async () => {
    const { handle } = opened({
      epicId: "epic-held",
      hostId: "host-held",
      chats: [],
      readsThroughLane: true,
      lane: laneOf([], "queued"),
      register: true,
      arm: null,
    });
    const click = new AbortController();
    click.abort();

    const hold = holdAgentArtifactRecord(
      handle,
      CHAT_ID,
      click.signal,
      WAIT_MS,
    );
    await hold.settled;

    expect(hold.expired()).toBe(false);
    hold.release();
  });

  it("settles at once, not expired, when the handle's access is lost", async () => {
    const { handle } = opened({
      epicId: "epic-held",
      hostId: "host-held",
      chats: [],
      readsThroughLane: true,
      lane: laneOf([], "queued"),
      register: true,
      arm: null,
    });
    const hold = holdAgentArtifactRecord(
      handle,
      CHAT_ID,
      new AbortController().signal,
      WAIT_MS,
    );

    handle.store.setState({ accessLost: true });
    await hold.settled;

    expect(hold.expired()).toBe(false);
    hold.release();
  });

  it("settles at once, not expired, when the handle stops being the registry's for the task", async () => {
    const view = opened({
      epicId: "epic-held",
      hostId: "host-held",
      chats: [],
      readsThroughLane: true,
      lane: laneOf([], "queued"),
      register: true,
      arm: null,
    });
    const hold = holdAgentArtifactRecord(
      view.handle,
      CHAT_ID,
      new AbortController().signal,
      WAIT_MS,
    );

    view.leaveRegistry();
    await hold.settled;

    expect(hold.expired()).toBe(false);
    hold.release();
  });

  it("settles at once on a handle that reads its projection", async () => {
    const { handle } = opened({
      epicId: "epic-held",
      hostId: "host-held",
      chats: [],
      readsThroughLane: false,
      lane: null,
      register: true,
      arm: null,
    });

    const hold = holdAgentArtifactRecord(
      handle,
      CHAT_ID,
      new AbortController().signal,
      WAIT_MS,
    );
    await hold.settled;

    expect(hold.expired()).toBe(false);
    hold.release();
  });

  it("releases the pin once: the lane's pin drops with the last holder, and a second release changes nothing", async () => {
    const lane = laneOf([entryOf(CHAT_ID, { kind: "spec" })], "sync");
    const view = opened({
      epicId: "epic-held",
      hostId: "host-held",
      chats: [],
      readsThroughLane: true,
      lane,
      register: true,
      arm: null,
    });
    const session = view.session();
    if (session === null) throw new Error("no index session is open");
    const other = view.handle.holdArtifactRecord(CHAT_ID);
    const hold = holdAgentArtifactRecord(
      view.handle,
      CHAT_ID,
      new AbortController().signal,
      WAIT_MS,
    );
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

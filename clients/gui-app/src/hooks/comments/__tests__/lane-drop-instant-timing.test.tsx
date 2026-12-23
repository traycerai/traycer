/**
 * WHEN the lane-drop instant is stamped, and why `?? Date.now()` is the whole
 * mechanism rather than an idiom.
 *
 * `useEpicLaneCommentThreadsDroppedAt` feeds `resolveArtifactCommentThreads`'s
 * ordering input, and that resolver's only job is to decide whether a poll
 * answered BEFORE or AFTER the records lane went quiet. So the instant has to
 * describe the TRANSITION. If it could walk forward to a later render, it
 * would overtake the `dataUpdatedAt` of a response that genuinely arrived
 * post-drop, the resolver would read that response as older, and the retained
 * lane rows would stay up - the exact resurrection the ordering exists to
 * prevent, put back by the timing of one clock read. With no polling interval
 * on the comment query, that verdict then survives until a focus or an
 * invalidation.
 *
 * Two facts make the current shape correct, and this suite pins the one that
 * is ours:
 *
 *  - REACT's, measured not assumed: `useSyncExternalStore` calls `getSnapshot`
 *    SYNCHRONOUSLY from inside the store notification, before anything else
 *    runs, and again at the later render. A probe over a real store recorded
 *    `notify@1000, getSnapshot@1000, ..., getSnapshot@1010`. So the first read
 *    after a drop always happens at the drop.
 *  - OURS: `??` means only that first read stamps. Replace it with a plain
 *    assignment and the `@1010` render overwrites the instant with a time
 *    later than a poll that already answered. That is what the first test
 *    below reddens on, and it is the only half a refactor here can break.
 *
 * The store is a REAL zustand store rather than a hand-written double, because
 * the notification timing above is zustand's and React's between them; a fake
 * `subscribe` would be asserting my own semantics.
 *
 * `Date.now` is driven by a counter so the gap between the transition and the
 * render is a fact of the test rather than a hope about millisecond
 * resolution - two real reads inside one tick routinely return equal values,
 * and an equal value passes under the bug (the resolver's tie goes to the
 * lane).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, renderHook } from "@testing-library/react";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  resolveArtifactCommentThreads,
  useEpicLaneCommentThreadsDroppedAt,
} from "@/hooks/comments/use-lane-comment-threads";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

let clock = 1_000;
function tick(by: number): number {
  clock += by;
  return clock;
}

const liveHandles: OpenedStoreForTest[] = [];

function makeHandle(initialStatus: StreamConnectionStatus): {
  readonly handle: OpenedStoreForTest;
  // A property of function type, not a method shorthand: `unbound-method`
  // reads the shorthand as a method that could lose its `this`.
  readonly setStatus: (status: StreamConnectionStatus) => void;
} {
  const handle = openStoreForTest({
    epicId: "lane-drop-instant-timing",
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  liveHandles.push(handle);
  handle.store.setState({ recordsTransportStatus: initialStatus });
  return {
    handle,
    setStatus: (status) => {
      handle.store.setState({ recordsTransportStatus: status });
    },
  };
}

const observed: (number | null)[] = [];

function Probe() {
  observed.push(useEpicLaneCommentThreadsDroppedAt());
  return null;
}

describe("the lane-drop instant is stamped at the TRANSITION", () => {
  beforeEach(() => {
    clock = 1_000;
    observed.length = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
  });

  afterEach(() => {
    for (const handle of liveHandles.splice(0)) handle.dispose();
    vi.restoreAllMocks();
  });

  it("does not walk the instant forward to a later render, so a poll requested in the gap still reads as post-drop", async () => {
    const { handle, setStatus } = makeHandle("open");
    render(
      <EpicSessionContext.Provider value={handle}>
        <Probe />
      </EpicSessionContext.Provider>,
    );
    expect(observed.at(-1)).toBeNull();

    // The lane closes OUTSIDE `act`, so React does not flush a render yet -
    // though it DOES run `getSnapshot` synchronously from the notification, at
    // this clock, which is the read that stamps.
    setStatus("closed");

    // A poll starts in the gap ...
    const pollRequestedAt = tick(5);
    // ... and only then does React render. A stamp taken HERE would be strictly
    // later than the poll it is supposed to be compared against, so the pin is
    // that the render leaves the instant alone. Wrapping the write in `act`
    // instead collapses both reads into one clock and makes this vacuous -
    // which is how an earlier version of this pin passed against the very
    // shape it was written to reject.
    tick(5);
    await act(async () => {});
    const droppedAt = observed.at(-1);

    expect(droppedAt).not.toBeNull();
    expect(droppedAt).toBeLessThan(pollRequestedAt);

    // The consequence, through the real resolver: a post-drop poll must win,
    // which is what stops a thread another client deleted from coming back.
    const laneThreads = [threadFixture("stale-lane-row")];
    const pollThreads = [threadFixture("fresh-poll-row")];
    expect(
      resolveArtifactCommentThreads({
        laneThreads,
        pollThreads,
        laneDroppedAt: droppedAt ?? null,
        pollRequestedAt,
      }),
    ).toEqual({ threads: pollThreads, source: "poll" });
  });

  it("hands a surface mounted after the drop and a post-drop poll the same instant as one already mounted", async () => {
    // The pin numbers on a canvas and the comments sidebar beside it each read
    // this hook. The sidebar mounts when the person opens it, long after the
    // drop and after a poll that answered post-drop. A stamp taken at ITS mount
    // would be later than that poll, so the sidebar would keep the retained
    // lane rows while the canvas had already moved to the poll's: two answers
    // to one question, and different pin numbers for the same thread.
    const { handle, setStatus } = makeHandle("open");
    render(
      <EpicSessionContext.Provider value={handle}>
        <Probe />
      </EpicSessionContext.Provider>,
    );
    setStatus("closed");
    const pollRequestedAt = tick(5);
    tick(195);
    await act(async () => {});

    const laterSurface = renderHook(
      () => useEpicLaneCommentThreadsDroppedAt(),
      {
        wrapper: (props) => (
          <EpicSessionContext.Provider value={handle}>
            {props.children}
          </EpicSessionContext.Provider>
        ),
      },
    );

    const alreadyMounted = observed.at(-1) ?? null;
    expect(alreadyMounted).toBe(1_000);
    expect(laterSurface.result.current).toBe(alreadyMounted);
    expect(laterSurface.result.current).toBeLessThan(pollRequestedAt);

    const retainedLane = [threadFixture("stale-lane-row")];
    const pollThreads = [threadFixture("fresh-poll-row")];
    const resolveAt = (laneDroppedAt: number | null) =>
      resolveArtifactCommentThreads({
        laneThreads: [...retainedLane, ...pollThreads],
        pollThreads,
        laneDroppedAt,
        pollRequestedAt,
      });
    expect(resolveAt(laterSurface.result.current)).toEqual({
      threads: pollThreads,
      source: "poll",
    });
    expect(resolveAt(alreadyMounted)).toEqual(
      resolveAt(laterSurface.result.current),
    );
  });

  it("does not re-stamp on a later store change while the lane stays closed", () => {
    const { handle, setStatus } = makeHandle("open");
    render(
      <EpicSessionContext.Provider value={handle}>
        <Probe />
      </EpicSessionContext.Provider>,
    );
    act(() => {
      setStatus("closed");
    });
    const first = observed.at(-1);
    tick(50);
    act(() => {
      setStatus("connecting");
    });

    // Still not open, so the ORIGINAL drop stands. Re-stamping would walk the
    // instant forward past every poll that answered since, which is the same
    // misclassification from the other direction.
    expect(observed.at(-1)).toBe(first);
  });

  it("clears the instant when the lane comes back, and stamps a fresh one on the next drop", () => {
    const { handle, setStatus } = makeHandle("open");
    render(
      <EpicSessionContext.Provider value={handle}>
        <Probe />
      </EpicSessionContext.Provider>,
    );
    act(() => {
      setStatus("closed");
    });
    const first = observed.at(-1);
    tick(50);
    act(() => {
      setStatus("open");
    });
    expect(observed.at(-1)).toBeNull();
    tick(50);
    act(() => {
      setStatus("closed");
    });
    const second = observed.at(-1);
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    expect(second).toBeGreaterThan(first ?? 0);
  });

  it("stamps at MOUNT when the lane closed before this hook existed", () => {
    // A subscription reports movement, so a hook mounted onto an
    // already-closed lane sees no transition at all. Reading "never dropped"
    // there would put rows the lane pushed at an unknown earlier time back in
    // front of every poll.
    const { handle } = makeHandle("closed");
    render(
      <EpicSessionContext.Provider value={handle}>
        <Probe />
      </EpicSessionContext.Provider>,
    );
    expect(observed.at(-1)).toBe(1_000);
  });
});

function threadFixture(threadId: string) {
  return {
    threadId,
    resolved: false,
    createdAt: 1,
    comments: [],
    data: { createdByUserId: "user-1" },
  };
}

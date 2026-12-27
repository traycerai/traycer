/**
 * A held position whose message the history does not hold, with none before it:
 * there is nothing to show at it, so the graph is live again.
 */
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
} from "@traycer/protocol/host/epic/communication-graph";
import { useCommGraphComposition } from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import { useCommGraphPlayback } from "@/components/epic-canvas/comm-graph/use-comm-graph-playback";
import { useCommGraphTransport } from "@/components/epic-canvas/comm-graph/use-comm-graph-transport";
import { useCommGraphHeldFeed } from "@/components/epic-canvas/comm-graph/use-comm-graph-held-feed";
import { useCommGraphPictureRows } from "@/components/epic-canvas/comm-graph/use-comm-graph-timeline";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import { __resetCommGraphRegistryForTests } from "@/lib/comm-graph/comm-graph-registry";
import type {
  CommGraphCloudSubscriptionHandlers,
  CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import { commGraphPlaybackPace } from "@/lib/comm-graph/comm-graph-transport";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import {
  readCommGraphTimelineEpicState,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";
import { useAuthStore } from "@/stores/auth/auth-store";

const openTransportStub = vi.hoisted(() => vi.fn());
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => openTransportStub,
}));
vi.mock("@/hooks/host/use-listed-hosts", async () => {
  const { personComputer } =
    await import("@/lib/comm-graph/__tests__/listed-computers");
  const listed = [personComputer("origin-a")];
  return { useListedHosts: () => listed };
});

/**
 * The environments' arm: its messages, whether its history is in, and whether
 * it is unknown which arms there are.
 */
const arm = vi.hoisted(() => ({
  historySettled: true,
  pending: false,
  events: [] as HostCommunicationGraphCloudFeedEvent[],
}));
const armFeeds = vi.hoisted(() => {
  let key: ReadonlyArray<unknown> = [];
  let feeds: unknown = null;
  /** One object while the arm says the same, as the hook hands out. */
  return ({ historySettled, pending, events }: typeof arm) => {
    const next = [historySettled, pending, events];
    if (next.some((part, index) => part !== key[index])) {
      key = next;
      const answer = historySettled ? "delivering" : "pending";
      const arms = [
        { teamId: "team-arm", events, historyRead: historySettled, answer },
      ];
      feeds = { arms, pending, unread: false };
    }
    return feeds;
  };
});
vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmGraphFeeds: () => armFeeds(arm),
}));

const EPIC = "epic-lost-position";

function cloudRow(
  eventId: string,
  ingestVersion: number,
  capturedAt: number,
): HostCommunicationGraphCloudFeedEvent {
  return {
    eventId,
    originHostId: "origin-a",
    originSequence: ingestVersion,
    ingestVersion,
    kind: "a2a_message",
    capturedAt,
    senderAgentId: "agent-a",
    receiverAgentId: "agent-b",
    responseId: null,
    inReplyTo: null,
    expectReply: false,
    messageText: "hi",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    historicalUpload: false,
  };
}

const ROWS = [cloudRow("row-1", 1, 1_000), cloudRow("row-2", 2, 2_000)];
const HEAD = { ingestVersion: 2, eventId: "row-2" };

/** The position of a message that was sent at `timestamp` and is not held. */
function gone(timestamp: number): CommGraphTimeCursor {
  return { timestamp, hostId: "origin-a", id: 99, eventId: "row-gone" };
}

/** The cloud subscriptions the graph opens from here on. */
function captureSubscriptions(
  closes: Array<Mock<() => void>>,
): CommGraphCloudSubscriptionRequest[] {
  const requests: CommGraphCloudSubscriptionRequest[] = [];
  __setCommGraphCloudSubscriptionOpenerForTests((request) => {
    requests.push(request);
    const close = vi.fn<() => void>();
    closes.push(close);
    return { close };
  });
  return requests;
}

async function openFeedOf(
  rows: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  head: HostCommunicationGraphCloudFeedCursor,
) {
  const closes: Array<Mock<() => void>> = [];
  const requests = captureSubscriptions(closes);
  const queryClient = new QueryClient();
  const view = renderHook(
    () => {
      const held = useCommGraphHeldFeed(EPIC, ["origin-a"], null);
      const { asOfEvents } = useCommGraphPictureRows(held);
      useCommGraphPlayback(EPIC, held);
      const transport = useCommGraphTransport(EPIC, held);
      return {
        ...transport,
        position: held.position,
        shown: held.position === null ? undefined : asOfEvents.at(-1),
      };
    },
    {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    },
  );
  await waitFor(() => expect(requests).toHaveLength(1));
  const { handlers } = requests[0];
  act(() => {
    handlers.onAvailability("available");
    handlers.onSnapshot(rows, head.ingestVersion, null);
  });
  const finish = () => act(() => handlers.onCaughtUp(head, head.ingestVersion));
  /** The cloud deletes every message it took in before `frontier`. */
  const deleteBefore = (frontier: number) =>
    act(() => handlers.onSnapshot([], head.ingestVersion, frontier));
  return { view, finish, deleteBefore, requests, closes };
}

function openFeed() {
  return openFeedOf(ROWS, HEAD);
}

function hold(position: CommGraphTimeCursor): void {
  act(() => {
    useCommGraphTimelineStore.getState().setCursor(EPIC, position);
    useCommGraphTimelineStore.getState().setPlaying(EPIC, true);
  });
}

function held() {
  const { cursor, playing } = readCommGraphTimelineEpicState(EPIC);
  return { cursor, playing };
}

const LIVE = { cursor: null, playing: false };

describe("a held position without a message at or before it", () => {
  beforeEach(() => {
    __setCommGraphDataCommitWindowMsForTests(0);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    arm.historySettled = true;
    arm.pending = false;
    arm.events = [];
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
  });

  afterEach(() => {
    cleanup();
    arm.pending = false;
    useAuthStore.getState().setSignedOut();
    __setCommGraphCloudSubscriptionOpenerForTests(null);
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    __setCommGraphDataCommitWindowMsForTests(null);
  });

  it("is let go for live, and play stops, once the history is in", async () => {
    const { view, finish } = await openFeed();
    finish();

    hold(gone(500));

    await waitFor(() => expect(held()).toEqual(LIVE));
    expect(view.result.current.position).toBeNull();
  });

  it("is kept while the cloud's history is still loading", async () => {
    const { view, finish } = await openFeed();

    hold(gone(500));

    expect(held()).toEqual({ cursor: gone(500), playing: true });
    expect(view.result.current.position).toEqual(gone(500));

    finish();

    await waitFor(() => expect(held()).toEqual(LIVE));
  });

  it("is kept while an environment's history is still loading", async () => {
    arm.historySettled = false;
    const { view, finish } = await openFeed();
    finish();

    hold(gone(500));

    expect(held()).toEqual({ cursor: gone(500), playing: true });

    arm.historySettled = true;
    view.rerender();

    await waitFor(() => expect(held()).toEqual(LIVE));
  });

  it.each([
    { state: "playing", playing: true },
    { state: "paused", playing: false },
  ])(
    "is kept while which environments have arms is unknown, $state",
    async ({ playing }) => {
      arm.pending = true;
      const { view, finish } = await openFeed();
      finish();

      hold(gone(500));
      act(() => {
        useCommGraphTimelineStore.getState().setPlaying(EPIC, playing);
      });

      expect(held()).toEqual({ cursor: gone(500), playing });

      arm.pending = false;
      view.rerender();

      await waitFor(() => expect(held()).toEqual(LIVE));
    },
  );

  it("is loading while which arms there are is unknown, and complete once it is known", async () => {
    arm.pending = true;
    const requests = captureSubscriptions([]);
    const queryClient = new QueryClient();
    const view = renderHook(
      () => useCommGraphComposition(EPIC, ["origin-a"], null).history,
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        ),
      },
    );
    await waitFor(() => expect(requests).toHaveLength(1));

    act(() => {
      requests[0].handlers.onAvailability("available");
      requests[0].handlers.onSnapshot(ROWS, 2, null);
      requests[0].handlers.onCaughtUp(HEAD, 2);
    });

    expect(view.result.current).toBe("loading");

    arm.pending = false;
    view.rerender();

    expect(view.result.current).toBe("complete");
  });

  it("is kept when a message before it is held, and shows at that message", async () => {
    const { view, finish } = await openFeed();
    finish();

    hold(gone(1_500));

    expect(held()).toEqual({ cursor: gone(1_500), playing: true });
    expect(view.result.current.shown?.eventId).toBe("row-1");
  });

  it.each([
    { where: "no message before it", at: 500, cursor: null, shown: undefined },
    {
      where: "a message before it",
      at: 1_500,
      cursor: gone(1_500),
      shown: "row-1",
    },
  ])(
    "goes Back to a deleted message with $where",
    async ({ at, cursor, shown }) => {
      const { view, finish } = await openFeed();
      finish();
      act(() => {
        useCommGraphTimelineStore.getState().setReturnCursor(EPIC, gone(at));
      });

      act(() => view.result.current.returnToReplay());

      await waitFor(() => expect(held()).toEqual({ cursor, playing: false }));
      expect(view.result.current.shown?.eventId).toBe(shown);
    },
  );

  /** A position saved before messages had ids, on an environment's message.
   * It is read at once: a playback tick would walk it onto a row by itself. */
  const SAVED: CommGraphTimeCursor = {
    timestamp: 1_500,
    hostId: "env-host",
    id: 7,
  };

  it("saved without an event id waits for its environment's row, and takes its key", async () => {
    arm.historySettled = false;
    const { view, finish } = await openFeed();
    hold(SAVED);
    finish();

    expect(held()).toEqual({ cursor: SAVED, playing: true });

    arm.events = [
      { ...cloudRow("row-env", 7, 1_500), originHostId: "env-host" },
    ];
    view.rerender();

    expect(held()).toEqual({
      cursor: { ...SAVED, eventId: "row-env" },
      playing: true,
    });
  });

  it.each([
    {
      why: "an environment's history is loading",
      historySettled: false,
      pending: false,
    },
    {
      why: "which arms there are is unknown",
      historySettled: true,
      pending: true,
    },
  ])(
    "saved without an event id and matching no row is kept while $why",
    async ({ historySettled, pending }) => {
      Object.assign(arm, { historySettled, pending });
      const { view, finish } = await openFeed();
      hold(SAVED);
      finish();

      expect(held()).toEqual({ cursor: SAVED, playing: true });

      Object.assign(arm, { historySettled: true, pending: false });
      view.rerender();

      expect(held()).toEqual(LIVE);
    },
  );

  it("saved without an event id takes a cloud row's key before the environments' history is in", async () => {
    arm.historySettled = false;
    const { finish } = await openFeed();
    const saved = { timestamp: 2_000, hostId: "origin-a", id: 2 };
    hold(saved);

    finish();

    expect(held()).toEqual({
      cursor: { ...saved, eventId: "row-2" },
      playing: true,
    });
  });

  const PLAY = [
    { state: "playing", playing: true },
    { state: "paused", playing: false },
  ];

  /** The position held on row-2. */
  const ON_ROW_2: CommGraphTimeCursor = {
    timestamp: 2_000,
    hostId: "origin-a",
    id: 2,
    eventId: "row-2",
  };

  function holdOnRow2(playing: boolean): void {
    hold(ON_ROW_2);
    act(() => {
      useCommGraphTimelineStore.getState().setPlaying(EPIC, playing);
    });
  }

  it.each(PLAY)(
    "stays on its deleted message and shows the one before, $state",
    async ({ playing }) => {
      // row-1 was sent first and uploaded last, so it outlives row-2.
      const { view, finish, deleteBefore } = await openFeedOf(
        [cloudRow("row-2", 2, 2_000), cloudRow("row-1", 5, 1_000)],
        { ingestVersion: 5, eventId: "row-1" },
      );
      finish();
      holdOnRow2(playing);
      expect(view.result.current.shown?.eventId).toBe("row-2");

      deleteBefore(3);

      expect(held()).toEqual({ cursor: ON_ROW_2, playing });
      expect(view.result.current.shown?.eventId).toBe("row-1");
    },
  );

  it.each(PLAY)(
    "is not touched when another message is deleted, $state",
    async ({ playing }) => {
      const { view, finish, deleteBefore } = await openFeed();
      finish();
      holdOnRow2(playing);

      deleteBefore(2);

      expect(held()).toEqual({ cursor: ON_ROW_2, playing });
      expect(view.result.current.shown?.eventId).toBe("row-2");
    },
  );

  it.each(PLAY)(
    "goes live when its message and all before it are deleted, $state",
    async ({ playing }) => {
      const { view, finish, deleteBefore } = await openFeedOf(
        [...ROWS, cloudRow("row-3", 3, 3_000)],
        { ingestVersion: 3, eventId: "row-3" },
      );
      finish();
      holdOnRow2(playing);

      deleteBefore(3);

      await waitFor(() => expect(held()).toEqual(LIVE));
      expect(view.result.current.position).toBeNull();
    },
  );
});

describe("play and a held position while the feed is closed", () => {
  beforeEach(() => {
    __setCommGraphDataCommitWindowMsForTests(0);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    arm.historySettled = true;
    arm.pending = false;
    arm.events = [];
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useAuthStore.getState().setSignedOut();
    __setCommGraphCloudSubscriptionOpenerForTests(null);
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    __setCommGraphDataCommitWindowMsForTests(null);
  });

  /** The sign-in can no longer be vouched for, which closes the feed. */
  async function closeFeed(close: Mock<() => void>): Promise<void> {
    act(() => useAuthStore.setState({ status: "unverified" }));
    await waitFor(() => expect(close).toHaveBeenCalled());
  }

  /** Plays from the last row but one for two ticks of the first speed. */
  function playFromLastButOne(): void {
    // Fake from here on: `waitFor` needs the real ones.
    vi.useFakeTimers();
    hold({ timestamp: 1_000, hostId: "origin-a", id: 1, eventId: "row-1" });
    for (let tick = 0; tick < 2; tick += 1) {
      act(() => {
        vi.advanceTimersByTime(commGraphPlaybackPace(1).tickMs + 1);
      });
    }
  }

  it("plays off the end to live once the history has been read", async () => {
    const { finish, closes } = await openFeed();
    finish();
    await closeFeed(closes[0]);

    playFromLastButOne();

    expect(held()).toEqual(LIVE);
  });

  /** The next stream, once the sign-in is vouched for again. */
  function reopenFeed(
    requests: ReadonlyArray<CommGraphCloudSubscriptionRequest>,
  ) {
    act(() => useAuthStore.setState({ status: "signed-in" }));
    expect(requests).toHaveLength(2);
    return requests[1].handlers;
  }

  function playTicks(count: number): void {
    for (let tick = 0; tick < count; tick += 1) {
      act(() => {
        vi.advanceTimersByTime(commGraphPlaybackPace(1).tickMs + 1);
      });
    }
  }

  it.each([
    {
      arrival: "a message",
      arrive: (handlers: CommGraphCloudSubscriptionHandlers) =>
        handlers.onSnapshot([cloudRow("row-3", 3, 3_000)], 3, null),
      after: { eventId: "row-3", playing: true },
    },
    {
      arrival: "the end of the history",
      arrive: (handlers: CommGraphCloudSubscriptionHandlers) => {
        handlers.onSnapshot([], HEAD.ingestVersion, null);
        handlers.onCaughtUp(HEAD, HEAD.ingestVersion);
      },
      after: { eventId: undefined, playing: false },
    },
  ])(
    "waits on the last row where the history was never read to its end, and goes on for $arrival",
    async ({ arrive, after }) => {
      const { closes, requests } = await openFeed();
      await closeFeed(closes[0]);

      playFromLastButOne();

      expect(held().cursor?.eventId).toBe("row-2");
      expect(held().playing).toBe(true);

      const resumed = reopenFeed(requests);
      act(() => {
        resumed.onAvailability("available");
        arrive(resumed);
      });
      playTicks(1);

      expect({
        eventId: held().cursor?.eventId,
        playing: held().playing,
      }).toEqual(after);
    },
  );

  /** The position held on row-1, the oldest message. */
  const ON_OLDEST: CommGraphTimeCursor = {
    timestamp: 1_000,
    hostId: "origin-a",
    id: 1,
    eventId: "row-1",
  };

  /**
   * Holds the oldest message of a feed read to its end, then reopens the feed
   * on a first snapshot that no longer has it, with more still to come.
   */
  async function reopenWithoutOldest(playing: boolean) {
    const { view, finish, closes, requests } = await openFeed();
    finish();
    vi.useFakeTimers();
    hold(ON_OLDEST);
    act(() => {
      useCommGraphTimelineStore.getState().setPlaying(EPIC, playing);
    });
    act(() => useAuthStore.setState({ status: "unverified" }));
    expect(closes[0]).toHaveBeenCalled();
    const resumed = reopenFeed(requests);
    act(() => {
      resumed.onAvailability("available");
      resumed.onSnapshot([], 3, 2);
    });

    playTicks(3);
    act(() => view.result.current.stepForward());
    act(() => view.result.current.stepBackward());
    playTicks(3);

    expect(held()).toEqual({ cursor: ON_OLDEST, playing });
    return { view, resumed };
  }

  const WHILE = [
    { state: "playing", playing: true, then: "row-2" },
    { state: "paused", playing: false, then: "row-1" },
  ];

  it.each(WHILE)(
    "keeps a missing message while it may still come, and goes on from it, $state",
    async ({ playing, then }) => {
      const { resumed } = await reopenWithoutOldest(playing);

      act(() => {
        resumed.onEvent({ ...ROWS[0], ingestVersion: 3 });
        resumed.onCaughtUp({ ingestVersion: 3, eventId: "row-1" }, 3);
      });
      playTicks(1);

      expect(held().cursor?.eventId).toBe(then);
      expect(held().playing).toBe(playing);
    },
  );

  it.each(WHILE)(
    "lets a missing message go once all is in without it, $state",
    async ({ playing }) => {
      const { resumed } = await reopenWithoutOldest(playing);

      act(() => resumed.onCaughtUp(HEAD, 3));

      expect(held()).toEqual(LIVE);
    },
  );

  it("keeps a position with no message before it until the feed is back and caught up", async () => {
    const { finish, closes, requests } = await openFeed();
    finish();
    await closeFeed(closes[0]);

    hold(gone(500));

    expect(held()).toEqual({ cursor: gone(500), playing: true });

    act(() => useAuthStore.setState({ status: "signed-in" }));
    await waitFor(() => expect(requests).toHaveLength(2));
    act(() => {
      requests[1].handlers.onAvailability("available");
      requests[1].handlers.onSnapshot(ROWS, HEAD.ingestVersion, null);
      requests[1].handlers.onCaughtUp(HEAD, HEAD.ingestVersion);
    });

    await waitFor(() => expect(held()).toEqual(LIVE));
  });
});

import { COMM_GRAPH_FIRST_POSITION } from "@/lib/comm-graph/held-feed";
import { __setCommGraphCloudPageReaderForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import type { StretchPageAnswer } from "@/lib/comm-graph/held-stretch-page";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
/**
 * A held position whose message the history does not hold, with none before it:
 * there is nothing to show at it, so the graph is live again.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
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
import { useCommGraphPlayback } from "@/components/epic-canvas/comm-graph/use-comm-graph-playback";
import { useCommGraphTransport } from "@/components/epic-canvas/comm-graph/use-comm-graph-transport";
import { useCommGraphHeldFeed } from "@/components/epic-canvas/comm-graph/use-comm-graph-held-feed";
import { useCommGraphPictureRows } from "@/components/epic-canvas/comm-graph/use-comm-graph-timeline";
import {
  GraphTestCalls,
  waitForGraphSignal,
} from "@/lib/comm-graph/__tests__/graph-test-signals";
import { setPagedGraphOpenerForTests } from "@/lib/comm-graph/__tests__/cloud-page-ports";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import { __resetCommGraphRegistryForTests } from "@/lib/comm-graph/comm-graph-registry";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { CommGraphTimeCursor } from "@/lib/comm-graph/comm-graph-timeline";
import { commGraphPlaybackPace } from "@/lib/comm-graph/comm-graph-transport";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import {
  readCommGraphTimelineEpicState,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";
import { useAuthStore } from "@/stores/auth/auth-store";

import { pairCursor } from "@/components/agent-conversation/__tests__/pair-read-fixtures";
import {
  graphPageFrom,
  teamPageFrame,
  testGraphPool,
} from "@/hooks/environment/__tests__/graph-pool-pages";
import { PoolArmClient } from "@/hooks/environment/__tests__/arm-pool-test-support";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { EnvironmentGraphScope } from "@/hooks/environment/use-environment-arms";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";

const binding = vi.hoisted(() => ({
  current: null as Pick<
    HostRuntimeBinding<HostRpcRegistry>,
    "hostClient"
  > | null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => binding.current,
}));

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
  scope: null as EnvironmentGraphScope | null,
  environmentIds: ["environment-1"],
}));
vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentGraphFeeds: () => ({
    scope: arm.events.length > 0 ? arm.scope : null,
    environmentIds: arm.events.length > 0 ? arm.environmentIds : [],
    pending: arm.pending || !arm.historySettled,
  }),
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

const TEAM_EVENT_ID = pairCursor(7).eventId;

async function catchUpArm() {
  const scope = arm.scope;
  if (scope === null || !(scope.client instanceof PoolArmClient))
    throw new Error("Expected a team stream client");
  const { client } = scope;
  await client.openedArms.whenCount(1, "the team tail to open");
  expect(client.armSessions).toHaveLength(1);
  const head = arm.events.at(-1)?.ingestVersion ?? 0;
  act(() =>
    client.armSessions[0].emit(teamPageFrame(EPIC, [], head, true), null),
  );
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
): GraphTestCalls<CommGraphCloudSubscriptionRequest> {
  const requests = new GraphTestCalls<CommGraphCloudSubscriptionRequest>();
  setPagedGraphOpenerForTests((request) => {
    requests.record(request);
    const close = vi.fn<() => void>();
    closes.push(close);
    return { close };
  });
  return requests;
}

function renderTransport() {
  return renderHook(() => {
    const held = useCommGraphHeldFeed(EPIC, ["origin-a"], null);
    const { asOfEvents } = useCommGraphPictureRows(held);
    useCommGraphPlayback(EPIC, held);
    const transport = useCommGraphTransport(EPIC, held);
    return {
      ...transport,
      position: held.position,
      shown: held.position === null ? undefined : asOfEvents.at(-1),
    };
  });
}

async function openFeedOf(
  rows: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  head: HostCommunicationGraphCloudFeedCursor,
) {
  const closes: Array<Mock<() => void>> = [];
  const requests = captureSubscriptions(closes);
  const view = renderTransport();
  await requests.whenCount(1, "the personal feed to open");
  expect(requests.calls).toHaveLength(1);
  const { handlers } = requests.calls[0];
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

async function whenHolding(expected: {
  readonly cursor: CommGraphTimeCursor | null;
  readonly playing: boolean;
}): Promise<void> {
  await waitForGraphSignal(
    expected.cursor === null
      ? "the graph to return to Live"
      : `the graph to hold ${expected.cursor.eventId ?? String(expected.cursor.timestamp)}`,
    useCommGraphTimelineStore.subscribe,
    held,
    (current) =>
      current.cursor?.eventId === expected.cursor?.eventId &&
      current.cursor?.timestamp === expected.cursor?.timestamp &&
      current.playing === expected.playing,
  );
  expect(held()).toEqual(expected);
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
    useCommGraphTimelineStore.setState({
      stateByEpicId: {},
      waitingEpicIds: [],
    });
    arm.historySettled = true;
    arm.pending = false;
    arm.events = [];
    arm.scope = {
      poolHostId: POOL_HOST_ID,
      client: new PoolArmClient(),
      viewerId: "user-1",
    };
    binding.current = testGraphPool({
      "environment.communicationGraph.readPage": (request) =>
        graphPageFrom(arm.events, request),
    });
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
  });

  afterEach(() => {
    cleanup();
    arm.pending = false;
    useAuthStore.getState().setSignedOut();
    setPagedGraphOpenerForTests(null);
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    __setCommGraphDataCommitWindowMsForTests(null);
  });

  it("is let go for live, and play stops, once the history is in", async () => {
    const { view, finish } = await openFeed();
    finish();

    hold(gone(500));

    await whenHolding(LIVE);
    expect(view.result.current.position).toBeNull();
  });

  it("is kept while the cloud's history is still loading", async () => {
    const { view, finish } = await openFeed();

    hold(gone(500));

    expect(held()).toEqual({ cursor: gone(500), playing: true });
    expect(view.result.current.position).toBeNull();

    finish();

    await whenHolding(LIVE);
  });

  it("is kept while an environment's history is still loading", async () => {
    arm.historySettled = false;
    const { view, finish } = await openFeed();
    finish();

    hold(gone(500));

    expect(held()).toEqual({ cursor: gone(500), playing: true });

    arm.historySettled = true;
    view.rerender();

    await whenHolding(LIVE);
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

      await whenHolding(LIVE);
    },
  );

  it("reports loading before the first complete picture while the environment list is pending", async () => {
    arm.pending = true;
    const requests = captureSubscriptions([]);
    const view = renderHook(() =>
      useCommGraphHeldFeed(EPIC, ["origin-a"], null),
    );
    await requests.whenCount(
      1,
      "the personal feed to open while the team list is pending",
    );
    expect(requests.calls).toHaveLength(1);

    act(() => {
      requests.calls[0].handlers.onAvailability("available");
      requests.calls[0].handlers.onSnapshot(ROWS, 2, null);
      requests.calls[0].handlers.onCaughtUp(HEAD, 2);
    });

    expect(view.result.current.state).toBe("loading");
    expect(view.result.current.events).toEqual([]);

    arm.pending = false;
    view.rerender();
    expect(view.result.current.state).toBe("ready");

    expect(view.result.current.events.map((row) => row.eventId)).toEqual([
      "row-1",
      "row-2",
    ]);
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

      await whenHolding({ cursor, playing: false });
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
      { ...cloudRow(TEAM_EVENT_ID, 7, 1_500), originHostId: "env-host" },
    ];
    view.rerender();
    await catchUpArm();

    expect(held()).toEqual({
      cursor: { ...SAVED, eventId: TEAM_EVENT_ID },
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

  it.each([
    {
      feed: "person",
      saved: { timestamp: 1_000, hostId: "origin-a", id: 1 },
      eventId: "row-1",
    },
    { feed: "team", saved: SAVED, eventId: TEAM_EVENT_ID },
  ])(
    "keeps queued steps while resolving a saved $feed position",
    async ({ saved, eventId }) => {
      arm.historySettled = false;
      const { view, finish } = await openFeed();
      act(() => view.result.current.moveTo(saved));
      act(() => view.result.current.stepForward());
      const before = readCommGraphTimelineEpicState(EPIC);
      expect(before.pendingSteps).toEqual([1]);

      if (eventId === TEAM_EVENT_ID) {
        arm.events = [
          {
            ...cloudRow(eventId, saved.id, saved.timestamp),
            originHostId: saved.hostId,
          },
        ];
        view.rerender();
        await catchUpArm();
      }
      finish();

      await waitForGraphSignal(
        "the saved cursor to resolve to its event id",
        useCommGraphTimelineStore.subscribe,
        () => readCommGraphTimelineEpicState(EPIC).cursor,
        (cursor) => cursor?.eventId === eventId,
      );
      expect(readCommGraphTimelineEpicState(EPIC)).toMatchObject({
        cursor: { ...saved, eventId },
        pendingSteps: [1],
        jumps: before.jumps,
      });

      arm.historySettled = true;
      view.rerender();

      await waitForGraphSignal(
        "the queued step to land on row-2",
        useCommGraphTimelineStore.subscribe,
        () => readCommGraphTimelineEpicState(EPIC).cursor,
        (cursor) => cursor?.eventId === "row-2",
      );
      expect(readCommGraphTimelineEpicState(EPIC)).toMatchObject({
        cursor: {
          timestamp: 2_000,
          hostId: "origin-a",
          id: 2,
          eventId: "row-2",
        },
        pendingSteps: [],
        jumps: before.jumps + 1,
      });
    },
  );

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

      await whenHolding(LIVE);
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
    setPagedGraphOpenerForTests(null);
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    __setCommGraphDataCommitWindowMsForTests(null);
  });

  /** The sign-in can no longer be vouched for, which closes the feed. */
  function closeFeed(close: Mock<() => void>): void {
    act(() => useAuthStore.setState({ status: "unverified" }));
    expect(close).toHaveBeenCalled();
  }

  /** Plays from the last row but one for two ticks of the first speed. */
  function playFromLastButOne(): void {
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
    closeFeed(closes[0]);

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

  it.each([false, true])(
    "waits before playing from the end of the held range (more messages: %s)",
    async (hasNewer) => {
      const requests = captureSubscriptions([]);
      const rows = Array.from({ length: 251 }, (_, index) => {
        const version = index + 1;
        const wire = cloudRow(
          "row-" + String(version),
          version,
          version * 1_000,
        );
        return {
          ...normalizeCloudEvent(wire),
          eventId: wire.eventId,
          ingestVersion: version,
          environmentId: null,
          peerEnd: null,
        };
      });
      const last = rows[rows.length - 1];
      const extra = {
        ...last,
        eventId: "row-252",
        id: 252,
        timestamp: 252_000,
        ingestVersion: 252,
      };
      const head = {
        eventId: extra.eventId,
        ingestVersion: extra.ingestVersion,
      };
      const next = Promise.withResolvers<StretchPageAnswer>();
      const page = { taskId: EPIC, readAt: head.ingestVersion, chats: [] };
      __setCommGraphCloudPageReaderForTests((_hostId, read) =>
        read.cursor === null
          ? Promise.resolve({
              page: {
                ...page,
                rows,
                next: { capturedAt: last.timestamp, eventId: last.eventId },
              },
              resumeCursor: head,
            })
          : next.promise,
      );
      act(() =>
        useCommGraphTimelineStore
          .getState()
          .setCursor(EPIC, COMM_GRAPH_FIRST_POSITION),
      );
      const view = renderTransport();
      await act(() =>
        requests.whenCount(1, "the personal feed to open at Home"),
      );
      expect(requests.calls).toHaveLength(1);
      expect(view.result.current.shown?.eventId).toBe("row-1");
      act(() => requests.calls[0].handlers.onAvailability("available"));

      const atLast = {
        eventId: last.eventId,
        hostId: last.hostId,
        id: last.id,
        timestamp: last.timestamp,
      };
      vi.useFakeTimers();
      hold(atLast);
      playTicks(3);

      expect(held()).toEqual({ cursor: atLast, playing: true });

      await act(() => {
        next.resolve({
          page: { ...page, rows: hasNewer ? [extra] : [], next: null },
          resumeCursor: head,
        });
        return next.promise;
      });
      playTicks(1);

      expect(held().cursor?.eventId).toBe(hasNewer ? extra.eventId : undefined);
      expect(held().playing).toBe(hasNewer);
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
   * on a first snapshot that no longer has it, with more still to come, and
   * steps there by `steps`.
   */
  async function reopenWithoutOldest(
    playing: boolean,
    steps: ReadonlyArray<1 | -1>,
  ) {
    const { view, finish, closes, requests } = await openFeed();
    finish();
    vi.useFakeTimers();
    hold(ON_OLDEST);
    act(() => {
      useCommGraphTimelineStore.getState().setPlaying(EPIC, playing);
    });
    act(() => useAuthStore.setState({ status: "unverified" }));
    expect(closes[0]).toHaveBeenCalled();
    const resumed = reopenFeed(requests.calls);
    act(() => {
      resumed.onAvailability("available");
      resumed.onSnapshot([], 3, 2);
    });

    playTicks(3);
    for (const step of steps) {
      const { stepBackward, stepForward } = view.result.current;
      act(step === 1 ? stepForward : stepBackward);
    }
    playTicks(3);

    expect(held()).toEqual({ cursor: ON_OLDEST, playing });
    return { resumed };
  }

  const WHILE = [
    { state: "playing", playing: true, then: "row-2" },
    { state: "paused", playing: false, then: "row-1" },
  ];

  it.each(WHILE)(
    "keeps a missing message while it may still come, and goes on from it, $state",
    async ({ playing, then }) => {
      const { resumed } = await reopenWithoutOldest(playing, [1, -1]);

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
      const { resumed } = await reopenWithoutOldest(playing, []);

      act(() => resumed.onCaughtUp(HEAD, 3));

      expect(held()).toEqual(LIVE);
    },
  );

  it.each([
    { step: "on", steps: [1], eventId: "row-2" },
    { step: "back, which leads nowhere,", steps: [-1], eventId: undefined },
  ] as const)(
    "takes a step $step from a missing message before it lets that go",
    async ({ steps, eventId }) => {
      const { resumed } = await reopenWithoutOldest(false, steps);

      act(() => resumed.onCaughtUp(HEAD, 3));

      expect(held().cursor?.eventId).toBe(eventId);
    },
  );

  it("plays from the first page while a caught-up frame is still on its way", async () => {
    const { view } = await openFeed();
    vi.useFakeTimers();

    act(() => view.result.current.togglePlay());

    expect(view.result.current.shown?.eventId).toBe("row-1");
    playTicks(1);
    expect(held()).toMatchObject({
      cursor: { eventId: "row-2" },
      playing: true,
    });
    // The first page already established both ends at its arrival cursor.
    playTicks(1);
    expect(held()).toEqual(LIVE);
  });

  it("keeps a position with no message before it until the feed is back and caught up", async () => {
    const { finish, closes, requests } = await openFeed();
    finish();
    closeFeed(closes[0]);

    hold(gone(500));

    expect(held()).toEqual({ cursor: gone(500), playing: true });

    act(() => useAuthStore.setState({ status: "signed-in" }));
    await requests.whenCount(2, "the personal feed to reopen after sign-in");
    expect(requests.calls).toHaveLength(2);
    act(() => {
      requests.calls[1].handlers.onAvailability("available");
      requests.calls[1].handlers.onSnapshot(ROWS, HEAD.ingestVersion, null);
      requests.calls[1].handlers.onCaughtUp(HEAD, HEAD.ingestVersion);
    });

    await whenHolding(LIVE);
  });
});

/**
 * A held position whose message the history does not hold, with none before it:
 * there is nothing to show at it, so the graph is live again.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import { useCommGraphHeldFeed } from "@/components/epic-canvas/comm-graph/use-comm-graph-held-feed";
import { useCommGraphTransport } from "@/components/epic-canvas/comm-graph/use-comm-graph-transport";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import { __resetCommGraphRegistryForTests } from "@/lib/comm-graph/comm-graph-registry";
import type { CommGraphCloudSubscriptionRequest } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  commGraphRowsAround,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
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
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));

/** The environments' arm: its messages, and whether its history is in. */
const arm = vi.hoisted(() => ({
  historySettled: true,
  events: [] as HostCommunicationGraphCloudFeedEvent[],
}));
vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmGraphEvents: () => arm,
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

/** The graph on a feed that has connected and sent no message yet. */
async function openEmptyFeed() {
  const requests: CommGraphCloudSubscriptionRequest[] = [];
  __setCommGraphCloudSubscriptionOpenerForTests((request) => {
    requests.push(request);
    return { close: vi.fn() };
  });
  const view = renderHook(() => {
    const held = useCommGraphHeldFeed(EPIC, ["origin-a"], null);
    return { held, transport: useCommGraphTransport(EPIC, held) };
  });
  await waitFor(() => expect(requests).toHaveLength(1));
  const { handlers } = requests[0];
  act(() => handlers.onAvailability("available"));
  return { view, handlers };
}

async function openFeed() {
  const { view, handlers } = await openEmptyFeed();
  act(() => handlers.onSnapshot(ROWS, 2, null));
  const finish = () => act(() => handlers.onCaughtUp(HEAD, 2));
  return { view, finish };
}

/** The last held message before the position, when the graph is not live. */
function rowBefore(feed: CommGraphHeldFeed): string | undefined {
  if (feed.position === null) return undefined;
  const { before } = commGraphRowsAround(feed.events, feed.position);
  return feed.events.slice(0, before).at(-1)?.eventId;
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
    arm.events = [];
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
  });

  afterEach(() => {
    cleanup();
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
    expect(view.result.current.held.position).toBeNull();
  });

  it("is kept while the cloud's history is still loading", async () => {
    const { view, finish } = await openFeed();

    hold(gone(500));

    expect(held()).toEqual({ cursor: gone(500), playing: true });
    expect(view.result.current.held.position).toEqual(gone(500));
    expect(rowBefore(view.result.current.held)).toBeUndefined();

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

  it("is kept when a message before it is held, with that message before it", async () => {
    const { view, finish } = await openFeed();
    finish();

    hold(gone(1_500));

    expect(held()).toEqual({ cursor: gone(1_500), playing: true });
    expect(view.result.current.held.position).toEqual(gone(1_500));
    expect(rowBefore(view.result.current.held)).toBe("row-1");
  });

  it("is the first message's, and play goes on, when Home came before any message", async () => {
    const { view, handlers } = await openEmptyFeed();
    act(() => {
      view.result.current.transport.goToFirst();
      useCommGraphTimelineStore.getState().setPlaying(EPIC, true);
    });

    act(() => {
      handlers.onSnapshot(ROWS, 2, null);
      handlers.onCaughtUp(HEAD, 2);
    });

    expect(held()).toEqual({
      cursor: {
        timestamp: 1_000,
        hostId: "origin-a",
        id: 1,
        eventId: "row-1",
      },
      playing: true,
    });
  });

  it.each([
    {
      where: "no message before it",
      at: 500,
      cursor: null,
      previous: undefined,
    },
    {
      where: "a message before it",
      at: 1_500,
      cursor: gone(1_500),
      previous: "row-1",
    },
  ])(
    "goes Back to a deleted message with $where",
    async ({ at, cursor, previous }) => {
      const { view, finish } = await openFeed();
      finish();
      act(() => {
        useCommGraphTimelineStore.getState().setReturnCursor(EPIC, gone(at));
      });

      act(() => view.result.current.transport.returnToReplay());

      await waitFor(() => expect(held()).toEqual({ cursor, playing: false }));
      expect(view.result.current.held.position).toEqual(cursor);
      expect(rowBefore(view.result.current.held)).toBe(previous);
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

  it("saved without an event id and matching no row is let go once both histories are in", async () => {
    arm.historySettled = false;
    const { view, finish } = await openFeed();
    hold(SAVED);
    finish();

    expect(held()).toEqual({ cursor: SAVED, playing: true });

    arm.historySettled = true;
    view.rerender();

    expect(held()).toEqual(LIVE);
  });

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
});

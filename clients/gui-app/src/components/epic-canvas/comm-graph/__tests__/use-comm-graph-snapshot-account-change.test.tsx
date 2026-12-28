import {
  act,
  cleanup,
  renderHook,
  type RenderHookResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useCommGraphHeldFeed } from "@/components/epic-canvas/comm-graph/use-comm-graph-held-feed";
import { useCommGraphPlayback } from "@/components/epic-canvas/comm-graph/use-comm-graph-playback";
import {
  useCommGraphTransport,
  type CommGraphTransport,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-transport";
import { personComputer } from "@/lib/comm-graph/__tests__/listed-computers";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import type {
  CommGraphCloudSubscriptionHandlers,
  CommGraphCloudSubscriptionOpener,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { __resetCommGraphRegistryForTests } from "@/lib/comm-graph/comm-graph-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import { commGraphCursorForEvent } from "@/lib/comm-graph/comm-graph-timeline";
import {
  readCommGraphTimelineEpicState,
  useCommGraphTimelineStore,
} from "@/stores/epics/comm-graph-timeline-store";

const directoryEntries = vi.hoisted(() => ({
  current: [] as ReadonlyArray<HostDirectoryEntry>,
}));
const openTransportStub = vi.hoisted(() => vi.fn());
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => openTransportStub,
}));
vi.mock("@/hooks/host/use-listed-hosts", () => ({
  useListedHosts: () => directoryEntries.current,
}));

interface Account {
  readonly userId: string;
  readonly name: string;
  readonly messages: number;
}

const A: Account = { userId: "user-a", name: "A", messages: 5 };
const B: Account = { userId: "user-b", name: "B", messages: 8 };

function messagesOf({ name, messages }: Account): string[] {
  return Array.from(
    { length: messages },
    (_, index) => `${name} ${String(index + 1)}`,
  );
}

function rowsOf(account: Account): HostCommunicationGraphCloudFeedEvent[] {
  return messagesOf(account).map((messageText, index) => ({
    eventId: `${account.userId}-${String(index + 1)}`,
    originHostId: "computer-1",
    originSequence: index + 1,
    ingestVersion: index + 1,
    kind: "a2a_message",
    capturedAt: 1_000 + index,
    senderAgentId: "agent-a",
    receiverAgentId: "agent-b",
    responseId: null,
    inReplyTo: null,
    expectReply: true,
    messageText,
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    historicalUpload: false,
  }));
}

/** Every stream's handlers in the order opened, also once it is closed. */
let streams: CommGraphCloudSubscriptionHandlers[] = [];

/** The version each stream was opened after, `null` for the start. */
let openedAfter: (number | null)[] = [];

/** Whether a stream says that its history is in. */
let catchesUp = true;

/** The feed is that of whoever is signed in as the stream is opened. */
const openCloudFeed: CommGraphCloudSubscriptionOpener = (request) => {
  const userId = useAuthStore.getState().contextMetadata?.userId;
  const account = [A, B].find((candidate) => candidate.userId === userId);
  if (account === undefined) throw new Error("opened with nobody signed in");
  const since = request.readSinceCursor();
  const rows = rowsOf(account).filter(
    (row) => row.ingestVersion > (since?.ingestVersion ?? 0),
  );
  const last = rows.at(-1);
  streams.push(request.handlers);
  openedAfter.push(since?.ingestVersion ?? null);
  request.handlers.onStatus("live");
  request.handlers.onAvailability("available");
  request.handlers.onSnapshot(rows, account.messages, null);
  if (catchesUp) {
    request.handlers.onCaughtUp(
      last === undefined
        ? since
        : { ingestVersion: last.ingestVersion, eventId: last.eventId },
      account.messages,
    );
  }
  return { close: () => undefined };
};

function signIn({ userId, name }: Account): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: name, email: `${userId}@example.com` },
      { userId, username: name },
      [],
    );
}

type Graph = RenderHookResult<
  { readonly held: CommGraphHeldFeed; readonly transport: CommGraphTransport },
  unknown
>;

function openGraph(): Graph {
  return renderHook(() => {
    const held = useCommGraphHeldFeed("epic-1", ["computer-1"], null);
    useCommGraphPlayback("epic-1", held);
    return { held, transport: useCommGraphTransport("epic-1", held) };
  });
}

function shown(graph: Graph): string[] {
  return graph.result.current.held.events.map(
    (event) => event.messageText ?? "",
  );
}

/** A reads the task's graph, closes it and signs out. */
function readAsAThenSignOut(): void {
  const graph = openGraph();
  expect(shown(graph)).toEqual(messagesOf(A));
  graph.unmount();
  act(() => useAuthStore.getState().setSignedOut());
}

describe("the graph's feed across a change of account", () => {
  beforeEach(() => {
    __setCommGraphDataCommitWindowMsForTests(0);
    directoryEntries.current = [personComputer("computer-1")];
    streams = [];
    openedAfter = [];
    catchesUp = true;
    signIn(A);
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    __setCommGraphCloudSubscriptionOpenerForTests(openCloudFeed);
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    __setCommGraphCloudSubscriptionOpenerForTests(null);
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    __setCommGraphDataCommitWindowMsForTests(null);
  });

  it("shows B none of A's messages after A signs out", () => {
    readAsAThenSignOut();
    act(() => signIn(B));

    const graph = openGraph();

    expect(shown(graph).filter((text) => text.startsWith("A "))).toEqual([]);
  });

  it("shows B all of their own messages after A signs out", () => {
    readAsAThenSignOut();
    act(() => signIn(B));

    const graph = openGraph();

    expect(shown(graph).filter((text) => text.startsWith("B "))).toEqual(
      messagesOf(B),
    );
  });

  it("shows B exactly their own messages when the account changes under an open graph", () => {
    const graph = openGraph();
    expect(shown(graph)).toEqual(messagesOf(A));

    act(() => signIn(B));

    expect(shown(graph)).toEqual(messagesOf(B));
  });

  it("takes nothing from A's stream once B is signed in", () => {
    const graph = openGraph();
    const [sixth, seventh, eighth] = rowsOf({ ...A, messages: 8 }).slice(5);
    act(() => streams[0].onEvent(sixth));
    expect(shown(graph)).toEqual(messagesOf({ ...A, messages: 6 }));

    act(() => signIn(B));
    act(() => {
      streams[0].onEvent(seventh);
      streams[0].onSnapshot([eighth], eighth.ingestVersion, null);
    });

    expect(shown(graph)).toEqual(messagesOf(B));
  });

  it("does not take through B's messages a step that waited for A's", () => {
    catchesUp = false;
    const graph = openGraph();
    const last = graph.result.current.held.events.at(-1);
    if (last === undefined) throw new Error("A's messages are not held");
    const position = commGraphCursorForEvent(last);
    act(() => graph.result.current.transport.moveTo(position));
    act(() => graph.result.current.transport.stepForward());
    const timeline = () => {
      const { cursor, pendingSteps } = readCommGraphTimelineEpicState("epic-1");
      return { cursor, pendingSteps };
    };
    expect(timeline()).toEqual({ cursor: position, pendingSteps: [1] });

    catchesUp = true;
    act(() => signIn(B));

    expect(shown(graph)).toEqual(messagesOf(B));
    expect(timeline()).toEqual({ cursor: position, pendingSteps: [] });
  });

  it("reads A's feed again from the start when A signs out and in under an open graph", () => {
    const graph = openGraph();

    act(() => {
      useAuthStore.getState().setSignedOut();
      signIn(A);
    });

    expect({ openedAfter, shown: shown(graph) }).toEqual({
      openedAfter: [null, null],
      shown: messagesOf(A),
    });
  });

  it("shows A all of their messages after signing out and in again", () => {
    readAsAThenSignOut();
    act(() => signIn(A));

    const graph = openGraph();

    expect(shown(graph)).toEqual(messagesOf(A));
  });
});

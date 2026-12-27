import {
  act,
  cleanup,
  renderHook,
  type RenderHookResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  useCommGraphSnapshot,
  type CommGraphTaskSnapshot,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import { CloudFeed } from "@/lib/comm-graph/__tests__/cloud-feed-test-support";
import {
  personComputer,
  teamComputer,
} from "@/lib/comm-graph/__tests__/listed-computers";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import type {
  CommGraphCloudSubscriptionHandlers,
  CommGraphCloudSubscriptionOpener,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { __resetCommGraphRegistryForTests } from "@/lib/comm-graph/comm-graph-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";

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
  request.handlers.onCaughtUp(
    last === undefined
      ? since
      : { ingestVersion: last.ingestVersion, eventId: last.eventId },
    account.messages,
  );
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

type Graph = RenderHookResult<CommGraphTaskSnapshot, unknown>;

function openGraph(): Graph {
  return renderHook(() => useCommGraphSnapshot("epic-1", ["computer-1"], null));
}

function shown(graph: Graph): string[] {
  return graph.result.current.events.map((event) => event.messageText ?? "");
}

/** A reads the task's graph, closes it and signs out. */
function readAsAThenSignOut(): void {
  const graph = openGraph();
  expect(shown(graph)).toEqual(messagesOf(A));
  graph.unmount();
  act(() => useAuthStore.getState().setSignedOut());
}

describe("useCommGraphSnapshot across a change of account", () => {
  beforeEach(() => {
    __setCommGraphDataCommitWindowMsForTests(0);
    directoryEntries.current = [personComputer("computer-1")];
    streams = [];
    openedAfter = [];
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

  it("shows B nothing of A's person or team feed, and opens each from the start", () => {
    directoryEntries.current = [
      personComputer("computer-1"),
      teamComputer("team-computer", "team-1"),
    ];
    const cloudsOf = ({ name }: Account) => ({
      person: new CloudFeed(`${name} person`, 2),
      team: new CloudFeed(`${name} team`, 2),
    });
    const ofA = cloudsOf(A);
    const ofB = cloudsOf(B);
    const messagesIn = ({ person, team }: typeof ofA): string[] =>
      [...person.messages(1), ...team.messages(1)].sort();
    __setCommGraphCloudSubscriptionOpenerForTests((request) => {
      const userId = useAuthStore.getState().contextMetadata?.userId;
      const clouds = userId === A.userId ? ofA : ofB;
      const cloud =
        request.hostId === "team-computer" ? clouds.team : clouds.person;
      return cloud.open(request);
    });
    const graph = openGraph();
    expect(shown(graph).sort()).toEqual(messagesIn(ofA));

    act(() => signIn(B));

    expect({
      shown: shown(graph).sort(),
      personOpenedFrom: ofB.person.openedFrom,
      teamOpenedFrom: ofB.team.openedFrom,
    }).toEqual({
      shown: messagesIn(ofB),
      personOpenedFrom: [null],
      teamOpenedFrom: [null],
    });
  });

  it("shows A all of their messages after signing out and in again", () => {
    readAsAThenSignOut();
    act(() => signIn(A));

    const graph = openGraph();

    expect(shown(graph)).toEqual(messagesOf(A));
  });
});

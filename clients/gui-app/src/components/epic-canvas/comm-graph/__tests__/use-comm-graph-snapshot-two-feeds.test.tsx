// Traycer cloud keys the graph feed by who asks: a team's computer reads its
// environment's feed, a person's computer reads the person's own. The two
// count their versions apart, so a resume cursor and a deletion boundary mean
// nothing outside the feed they came from. These cases move the connection
// between two such computers through the real hook, registry, manager and
// relay; only the wire is a stand-in, which answers as a host does: rows after
// the cursor it was opened with, and nothing else.
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  HostCommunicationGraphCloudFeedCursor,
  HostCommunicationGraphCloudFeedEvent,
} from "@traycer/protocol/host/epic/communication-graph";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { useCommGraphSnapshot } from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import { __resetCommGraphCloudRegistryForTests } from "@/lib/comm-graph/comm-graph-cloud-registry";
import type {
  CommGraphCloudSubscriptionHandle,
  CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import type { CommGraphSnapshot } from "@/lib/comm-graph/comm-graph-events";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import { __resetCommGraphRegistryForTests } from "@/lib/comm-graph/comm-graph-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";

const PROFILE = { userId: "user-1", userName: "U", email: "u@example.com" };
const CONTEXT = { userId: "user-1", username: "U" };

const OWN_COMPUTER = computer("own-computer", { kind: "user", id: "user-1" });
const OTHER_OWN_COMPUTER = computer("other-own-computer", {
  kind: "user",
  id: "user-1",
});
const TEAM_COMPUTER = computer("team-computer", {
  kind: "team",
  id: "team-1",
  name: "Acme",
});

const directoryEntries = vi.hoisted(() => ({
  current: [] as ReadonlyArray<HostDirectoryEntry>,
}));
const openTransportStub = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/host/use-listed-hosts", () => ({
  useListedHosts: () => directoryEntries.current,
}));
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => openTransportStub,
}));

function computer(
  hostId: string,
  owner: HostOwnerPrincipal,
): HostDirectoryEntry {
  return { ...remoteEntry(hostId, null), owner };
}

/** One feed as Traycer cloud keeps it, and the computers that read it. */
class CloudFeed {
  private readonly name: string;
  private rows: HostCommunicationGraphCloudFeedEvent[] = [];
  private boundary: number | null = null;
  /** The version each connection asked to go on from, `null` for the start. */
  readonly openedFrom: (number | null)[] = [];
  private readonly connections = new Set<{
    cursor: HostCommunicationGraphCloudFeedCursor | null;
    readonly request: CommGraphCloudSubscriptionRequest;
  }>();

  constructor(name: string, versions: number) {
    this.name = name;
    for (let version = 1; version <= versions; version += 1) {
      this.rows.push(this.row(version));
    }
  }

  open(
    request: CommGraphCloudSubscriptionRequest,
  ): CommGraphCloudSubscriptionHandle {
    const connection = { cursor: request.readSinceCursor(), request };
    this.connections.add(connection);
    this.openedFrom.push(connection.cursor?.ingestVersion ?? null);
    request.handlers.onStatus("live");
    request.handlers.onAvailability("available");
    request.handlers.onSnapshot(
      this.rowsAfter(connection.cursor),
      this.rows.length,
      this.boundary,
    );
    this.catchUp(connection);
    return { close: () => void this.connections.delete(connection) };
  }

  /** The next message of this feed, delivered to whoever is reading it. */
  record(): void {
    this.rows.push(this.row(this.rows.length + 1));
    for (const connection of this.connections) {
      for (const row of this.rowsAfter(connection.cursor)) {
        connection.request.handlers.onEvent(row);
      }
      this.catchUp(connection);
    }
  }

  /** Every row of this feed below `boundary` is deleted. */
  deleteBelow(boundary: number): void {
    this.boundary = boundary;
    for (const connection of this.connections) {
      connection.request.handlers.onSnapshot([], this.rows.length, boundary);
      this.catchUp(connection);
    }
  }

  messages(fromVersion: number): string[] {
    return this.rows.slice(fromVersion - 1).map((row) => row.messageText ?? "");
  }

  private rowsAfter(
    cursor: HostCommunicationGraphCloudFeedCursor | null,
  ): HostCommunicationGraphCloudFeedEvent[] {
    const after = cursor?.ingestVersion ?? 0;
    return this.rows.filter(
      (row) =>
        row.ingestVersion > after && row.ingestVersion >= (this.boundary ?? 0),
    );
  }

  private catchUp(connection: {
    cursor: HostCommunicationGraphCloudFeedCursor | null;
    readonly request: CommGraphCloudSubscriptionRequest;
  }): void {
    const last = this.rowsAfter(connection.cursor).at(-1);
    if (last !== undefined) {
      connection.cursor = {
        ingestVersion: last.ingestVersion,
        eventId: last.eventId,
      };
    }
    connection.request.handlers.onCaughtUp(connection.cursor, this.rows.length);
  }

  private row(version: number): HostCommunicationGraphCloudFeedEvent {
    return {
      eventId: `${this.name}-${String(version)}`,
      originHostId: `${this.name}-origin`,
      originSequence: version,
      ingestVersion: version,
      kind: "a2a_message",
      capturedAt: 1_000 + version,
      senderAgentId: "agent-a",
      receiverAgentId: "agent-b",
      responseId: null,
      inReplyTo: null,
      expectReply: true,
      messageText: `${this.name} ${String(version)}`,
      noticeReason: null,
      originKind: null,
      originChatId: null,
      originRefId: null,
      peerEpicId: null,
      historicalUpload: false,
    };
  }
}

/** The messages of the feed called `name` that the graph shows, in its order. */
function shownOf(snapshot: CommGraphSnapshot, name: string): string[] {
  return snapshot.events.flatMap((event) =>
    event.messageText?.startsWith(`${name} `) ? [event.messageText] : [],
  );
}

describe("useCommGraphSnapshot over a person's and a team's computer", () => {
  let own: CloudFeed;
  let team: CloudFeed;

  /** The graph of a tab opened on `first`, both computers being online. */
  function renderReadingFrom(first: HostDirectoryEntry) {
    directoryEntries.current = [OWN_COMPUTER, TEAM_COMPUTER];
    const hook = renderHook(() =>
      useCommGraphSnapshot("epic-1", [], first.hostId),
    );
    return {
      result: hook.result,
      /** `remaining` is the only computer still online. */
      leaveOnly: (remaining: HostDirectoryEntry) => {
        directoryEntries.current = [remaining];
        hook.rerender();
      },
    };
  }

  beforeEach(() => {
    __setCommGraphDataCommitWindowMsForTests(0);
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    useCommGraphTimelineStore.setState({ stateByEpicId: {} });
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    own = new CloudFeed("own", 500);
    team = new CloudFeed("team", 40);
    __setCommGraphCloudSubscriptionOpenerForTests((request) =>
      (request.hostId === TEAM_COMPUTER.hostId ? team : own).open(request),
    );
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
    __setCommGraphCloudSubscriptionOpenerForTests(null);
    __resetCommGraphCloudRegistryForTests();
    __resetCommGraphRegistryForTests();
    __setCommGraphDataCommitWindowMsForTests(null);
  });

  it("shows the team's earlier messages once only its computer is left", async () => {
    const { result, leaveOnly } = renderReadingFrom(OWN_COMPUTER);
    await waitFor(() =>
      expect(shownOf(result.current, "own")).toEqual(own.messages(1)),
    );

    leaveOnly(TEAM_COMPUTER);

    expect(result.current.initialHistoryCaughtUp).toBe(true);
    expect(shownOf(result.current, "team")).toEqual(team.messages(1));
    expect(shownOf(result.current, "own")).toEqual(own.messages(1));
  });

  it("shows the person's earlier messages once only their computer is left", async () => {
    const { result, leaveOnly } = renderReadingFrom(TEAM_COMPUTER);
    await waitFor(() =>
      expect(shownOf(result.current, "team")).toEqual(team.messages(1)),
    );

    leaveOnly(OWN_COMPUTER);

    expect(result.current.initialHistoryCaughtUp).toBe(true);
    expect(shownOf(result.current, "own")).toEqual(own.messages(1));
    expect(shownOf(result.current, "team")).toEqual(team.messages(1));
  });

  it("shows a team message sent after its computer took over", async () => {
    const { result, leaveOnly } = renderReadingFrom(OWN_COMPUTER);
    await waitFor(() =>
      expect(shownOf(result.current, "own")).toEqual(own.messages(1)),
    );
    leaveOnly(TEAM_COMPUTER);

    act(() => team.record());

    expect(shownOf(result.current, "team")).toContain("team 41");
  });

  it("keeps the person's messages when the team's older ones are deleted", async () => {
    const { result, leaveOnly } = renderReadingFrom(OWN_COMPUTER);
    await waitFor(() =>
      expect(shownOf(result.current, "own")).toEqual(own.messages(1)),
    );
    leaveOnly(TEAM_COMPUTER);

    act(() => team.deleteBelow(30));

    expect(shownOf(result.current, "own")).toEqual(own.messages(1));
    expect(shownOf(result.current, "team")).toEqual(team.messages(30));
  });

  it("goes on where it was on another of the person's computers", async () => {
    const { result, leaveOnly } = renderReadingFrom(OWN_COMPUTER);
    await waitFor(() =>
      expect(shownOf(result.current, "own")).toEqual(own.messages(1)),
    );

    leaveOnly(OTHER_OWN_COMPUTER);
    act(() => own.record());

    expect(own.openedFrom).toEqual([null, 500]);
    expect(shownOf(result.current, "own")).toEqual(own.messages(1));
    act(() => own.deleteBelow(30));
    expect(shownOf(result.current, "own")).toEqual(own.messages(30));
  });
});

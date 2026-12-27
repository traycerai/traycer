const useHostNotificationIndicatorsMock = vi.hoisted(() =>
  vi.fn(() => ({
    data: { epics: {}, chats: {} },
    copy: { kind: "released" as const },
    isPending: false,
    isFetching: false,
    error: null,
    refetch: () => Promise.resolve(),
  })),
);
vi.mock("@/hooks/notifications/use-host-notification-indicators-query", () => ({
  useHostNotificationIndicators: useHostNotificationIndicatorsMock,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));

const hostDirectoryMock = vi.hoisted(() => ({
  findById: (hostId: string) => ({
    hostId,
    label: hostId,
    kind: "remote" as const,
    websocketUrl: `wss://${hostId}.example/stream`,
    version: "2.0.0",
    transportDialability: "dialable" as const,
  }),
  onChange: () => ({ dispose: () => undefined }),
}));

const directory = vi.hoisted(() => ({
  current: [] as ReadonlyArray<HostDirectoryEntry>,
  listed: null as ReadonlyArray<HostDirectoryEntry> | null,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: directory.current }),
  useHostDirectoryListQuery: () => ({ data: directory.current }),
}));

vi.mock("@/lib/host", () => ({
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
  useHostDirectory: () => hostDirectoryMock,
  // `EpicSessionProvider` folds the host binding's owner identity into its
  // rebuild decision; a null binding is the legitimate "directory not bound
  // yet" state and keeps the identity key null.
  useHostBinding: () => null,
}));

// Threw until `EpicSessionProvider` started opening its transport
// unconditionally - see the fuller note in the sibling `comm-graph-tile`
// suite for what the throw was pinning and what still pins it.
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

// Nobody listed is known to be there to dial, so the feed is asked of the
// computers the task's agents run on.
vi.mock("@/hooks/host/use-listed-hosts", async () => {
  const { personComputer } =
    await import("@/lib/comm-graph/__tests__/listed-computers");
  const listed = ["host-a", "host-b"].map((hostId) => ({
    ...personComputer(hostId),
    websocketUrl: null,
    transportDialability: "not-dialable" as const,
  }));
  return { useListedHosts: () => directory.listed ?? listed };
});

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({
    resolvedTheme: "light" as const,
    themePreset: "default",
  }),
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-a",
}));

// The epic session reads the authority's effective host directly.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-a",
  useDerivedEffectiveHostId: () => "host-a",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

// Nodes render `WorktreeOwnerMetadataTooltip` for their hover card, which
// derives PR pills from `pr.subscribeListForEpic` via this hook - unmocked,
// it reaches for `useHostDirectoryEntryForHostId` (absent from the partial
// host-client mock above) and a real stream client, neither of which this
// file provides. This suite is about comm-graph timeline projection, not PR
// pills, so an inert result suffices.
vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerListPrReferences: () => ({
    references: [],
    isPending: false,
    error: false,
    sendRefresh: () => undefined,
  }),
}));

const tileNavigationMocks = vi.hoisted(() => ({
  openTileReportingPlacement: vi.fn(() => ({
    placement: { kind: "created", instanceId: "opened-tab" },
  })),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigationMocks,
}));

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
  renderHook,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EpicCommunicationGraphEvent,
  HostCommunicationGraphCloudFeedEvent,
} from "@traycer/protocol/host/epic/communication-graph";
import {
  computer,
  PERSON_OWNER,
} from "@/components/epic-canvas/comm-graph/__tests__/comm-graph-computers-test-support";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { CommGraphTile } from "@/components/epic-canvas/renderers/comm-graph-tile";
import { __setCommGraphCloudSubscriptionOpenerForTests } from "@/lib/comm-graph/comm-graph-opener-override";
import {
  __resetCommGraphCloudRegistryForTests,
  getCommGraphCloudFeeds,
  useCommGraphCloudTask,
} from "@/lib/comm-graph/comm-graph-cloud-registry";
import { __setCommGraphDataCommitWindowMsForTests } from "@/lib/comm-graph/comm-graph-data-commit-window";
import {
  COMM_GRAPH_PLAYBACK_SPEEDS,
  useCommGraphTimelineStore,
  readCommGraphTimelineEpicState,
} from "@/stores/epics/comm-graph-timeline-store";
import { COMM_GRAPH_FIRST_POSITION } from "@/lib/comm-graph/held-feed";
import { useCommGraphRowOpenStore } from "@/stores/epics/comm-graph-row-open-store";
import type { CommGraphSubscriptionHandlers } from "@/lib/comm-graph/comm-graph-subscription";
import type {
  CommGraphCloudSubscriptionHandlers,
  CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import type { CommGraphTileRef } from "@/stores/epics/canvas/types";
import { TestEpicSessionWrapper } from "@/components/epic-canvas/__tests__/test-epic-session";
import {
  createEpicSessionTestHarness,
  type EpicHarnessSeed,
} from "@/components/epic-canvas/__tests__/test-epic-session-harness";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

const EPIC_ID = "epic-comm-timeline";
const CHAT_ID = "chat-1";
const LATE_CHAT_ID = "chat-late";
const TUI_ID = "tui-1";
const TUI_B_ID = "tui-b";
const HOST_A = "host-a";
// A second ORIGIN host, not a second subscription: there is one relay per
// epic, and both hosts' rows arrive through it, tagged by `originHostId`. This
// still exercises per-origin attribution (which agent node a row's pulse or
// detail belongs to) even though the feed's own arrival boundary is shared.
const HOST_B = "host-b";
const LATE_CREATED_AT = 5_000;
const PROFILE = { userId: "user-1", userName: "U", email: "u@example.com" };
const CONTEXT = { userId: "user-1", username: "U" };
directory.current = [
  computer(HOST_A, PERSON_OWNER),
  computer(HOST_B, PERSON_OWNER),
];

const harness = createEpicSessionTestHarness(EPIC_ID);
let queryClient: QueryClient;

/**
 * There is exactly ONE relay stream per epic now, not one subscription per
 * origin host - so `openedByHost` is no longer a record of real per-host
 * dials. It stays as the per-test-case seam this file drives, keyed by the
 * SAME constant host ids as before: each entry is a thin adapter matching the
 * OLD per-host handler shape, and every one of them forwards to the single
 * live relay, stamping its own key on as `originHostId`. Every call site below
 * (`deliverSnapshot`, `deliverEventFrom`, and the handful of direct
 * `openedByHost.get(...)` calls) is therefore unchanged - what changed is only
 * what is on the other end.
 */
const relayHandlers: { current: CommGraphCloudSubscriptionHandlers | null } = {
  current: null,
};
const openRequests: CommGraphCloudSubscriptionRequest[] = [];
let nextIngestVersion = 0;

function toCloudEvent(
  hostId: string,
  event: EpicCommunicationGraphEvent,
): HostCommunicationGraphCloudFeedEvent {
  nextIngestVersion += 1;
  return {
    // Matches the OLD local convention exactly (`commGraphEventKey` prefers
    // `eventId` when present) so every existing `${HOST_A}:${id}`-shaped
    // test id keeps meaning the same row.
    eventId: `${hostId}:${event.id}`,
    originHostId: hostId,
    originSequence: event.id,
    ingestVersion: nextIngestVersion,
    kind: event.kind,
    capturedAt: event.timestamp,
    senderAgentId: event.senderAgentId,
    receiverAgentId: event.receiverAgentId,
    responseId: event.responseId,
    inReplyTo: event.inReplyTo,
    expectReply: event.expectReply,
    messageText: event.messageText,
    noticeReason: event.noticeReason,
    originKind: event.originKind,
    originChatId: event.originChatId,
    originRefId: event.originRefId,
    peerEpicId: event.peerEpicId,
    historicalUpload: false,
  };
}

function adapterFor(hostId: string): CommGraphSubscriptionHandlers {
  return {
    onSnapshot: (events, headId) => {
      const cloudEvents = events.map((event) => toCloudEvent(hostId, event));
      // The old wire's `null` meant "empty log, no boundary row". The cloud
      // feed's ingest-version counter has no such sentinel - a fresh, empty
      // feed legitimately hands back its current (zero) head - so an empty
      // delivery still stamps a real, present boundary.
      void headId;
      const headVersion =
        cloudEvents.length === 0
          ? nextIngestVersion
          : Math.max(
              ...cloudEvents.map((cloudEvent) => cloudEvent.ingestVersion),
            );
      relayHandlers.current?.onSnapshot(cloudEvents, headVersion, null);
      // The old per-host boundary considered a delivered snapshot immediately
      // caught up (`initialHistoryCaughtUp` in the local manager derives this
      // from boundary+cursor alone - no separate signal). The cloud manager
      // instead needs an explicit "caught up" wire frame, distinct from the
      // snapshot itself - so this adapter fires it right behind the
      // snapshot, preserving what every existing call site already means:
      // "this host handed over its history, in full, in one shot".
      const caughtUpEvent = cloudEvents.find(
        (cloudEvent) => cloudEvent.ingestVersion === headVersion,
      );
      relayHandlers.current?.onCaughtUp(
        caughtUpEvent === undefined
          ? null
          : {
              ingestVersion: caughtUpEvent.ingestVersion,
              eventId: caughtUpEvent.eventId,
            },
        headVersion,
      );
    },
    onEvent: (event) => {
      relayHandlers.current?.onEvent(toCloudEvent(hostId, event));
    },
    onStatus: (status) => {
      relayHandlers.current?.onStatus(status);
    },
  };
}

const openedByHost = new Map<string, CommGraphSubscriptionHandlers>([
  [HOST_A, adapterFor(HOST_A)],
  [HOST_B, adapterFor(HOST_B)],
]);

const SEED: EpicHarnessSeed = {
  title: "Epic",
  artifactRecords: [],
  chats: [
    {
      ...listedChatRecord({
        chatId: CHAT_ID,
        title: "Orchestrator",
        parentChatId: null,
        ownerUserId: PROFILE.userId,
        originHostId: HOST_A,
        docResident: true,
      }),
      createdAt: 1,
      updatedAt: 1,
    },
    // Created long after the first events - a replay must not show it early.
    {
      ...listedChatRecord({
        chatId: LATE_CHAT_ID,
        title: "Latecomer",
        parentChatId: null,
        ownerUserId: PROFILE.userId,
        originHostId: HOST_A,
        docResident: true,
      }),
      createdAt: LATE_CREATED_AT,
      updatedAt: LATE_CREATED_AT,
    },
    {
      ...listedChatRecord({
        chatId: TUI_ID,
        title: "Reviewer",
        parentChatId: CHAT_ID,
        ownerUserId: PROFILE.userId,
        originHostId: HOST_A,
        docResident: true,
      }),
      createdAt: 2,
      updatedAt: 2,
    },
    {
      ...listedChatRecord({
        chatId: TUI_B_ID,
        title: "Remote reviewer",
        parentChatId: CHAT_ID,
        ownerUserId: PROFILE.userId,
        originHostId: HOST_B,
        docResident: true,
      }),
      createdAt: 3,
      updatedAt: 3,
    },
  ],
};

function message(
  overrides: Partial<EpicCommunicationGraphEvent> & {
    readonly id: number;
    readonly timestamp: number;
  },
): EpicCommunicationGraphEvent {
  return {
    kind: "a2a_message",
    senderAgentId: CHAT_ID,
    receiverAgentId: TUI_ID,
    responseId: "r1",
    inReplyTo: null,
    expectReply: false,
    messageText: "review this",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    ...overrides,
  };
}

function created(
  overrides: Partial<EpicCommunicationGraphEvent> & {
    readonly id: number;
    readonly timestamp: number;
  },
): EpicCommunicationGraphEvent {
  return {
    kind: "agent_created",
    senderAgentId: CHAT_ID,
    receiverAgentId: LATE_CHAT_ID,
    responseId: null,
    inReplyTo: null,
    expectReply: null,
    messageText: null,
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    ...overrides,
  };
}

/**
 * These cases assert on React Flow nodes, so the tile is opened in the
 * NODE-GRAPH mode explicitly. The tile's own default is the office floor, which
 * draws to a canvas and mounts no nodes at all.
 */
function graphModeTileRef(): CommGraphTileRef {
  const ref = makeCommGraphTileRef(EPIC_ID);
  return { ...ref, view: { ...ref.view, mode: "graph" } };
}

async function renderTile(): Promise<void> {
  await renderSurfaces(
    <CommGraphTile node={graphModeTileRef()} viewTabId={EPIC_ID} />,
  );
}

async function renderSurfaces(children: ReactNode): Promise<void> {
  render(
    <QueryClientProvider client={queryClient}>
      <TestEpicSessionWrapper epicId={EPIC_ID}>
        {children}
      </TestEpicSessionWrapper>
    </QueryClientProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  // ONE relay now, not one dial per origin host - readiness is "the relay
  // opened", not "every host's own subscription opened".
  await waitFor(() => {
    expect(openRequests.length).toBeGreaterThanOrEqual(1);
  });
}

function deliverSnapshot(
  events: ReadonlyArray<EpicCommunicationGraphEvent>,
): void {
  deliverSnapshotFrom(HOST_A, events);
}

function deliverSnapshotFrom(
  hostId: string,
  events: ReadonlyArray<EpicCommunicationGraphEvent>,
): void {
  act(() => {
    openedByHost.get(hostId)?.onSnapshot(
      [...events],
      // Faithful default: the log's head at handoff is the snapshot's own
      // last row whenever the fixture is not exercising a capped snapshot.
      events.length === 0 ? null : Math.max(...events.map((e) => e.id)),
    );
  });
}

function deliverEventFrom(
  hostId: string,
  event: EpicCommunicationGraphEvent,
): void {
  act(() => {
    openedByHost.get(hostId)?.onEvent(event);
  });
}

/**
 * A message whose counterpart is NOT on this canvas. Both-endpoints-on-canvas
 * rows pulse their edge, and React Flow edges do not mount in jsdom - so the
 * boundary tests below, whose subject is arrival-vs-history rather than which
 * element lights up, use a half-edge whose node pulse is observable.
 */
function halfEdge(
  overrides: Partial<EpicCommunicationGraphEvent> & {
    readonly id: number;
    readonly timestamp: number;
  },
): EpicCommunicationGraphEvent {
  return message({ receiverAgentId: "agent-outside-this-epic", ...overrides });
}

/**
 * Jump-to-source lives on the receiver endpoint in a DETAIL row (the timeline
 * list went with the sidebar panel), so reaching it means opening an agent's
 * detail first.
 */
async function openAgentDetailJump(id: number): Promise<void> {
  await waitFor(() => {
    expect(screen.getByTestId(`comm-graph-node-${CHAT_ID}`)).toBeDefined();
  });
  fireEvent.click(screen.getByTestId(`comm-graph-node-${CHAT_ID}`));
  fireEvent.click(
    await screen.findByTestId(`comm-graph-detail-${HOST_A}-${id}-receiver`),
  );
}

function pulsingOf(agentId: string): string | null {
  return screen
    .getByTestId(`comm-graph-node-${agentId}`)
    .getAttribute("data-pulsing");
}

/** The transport marker for a host-A row - one tick per captured event. */
function markerTestId(id: number): string {
  return `comm-graph-transport-marker-${HOST_A}:${id}`;
}

async function track(): Promise<HTMLElement> {
  return screen.findByTestId("comm-graph-transport-track");
}

/**
 * Seek to a zero-based position on the track through the REAL control path.
 * Pointer seeking needs a laid-out track, which jsdom does not have, so the
 * keyboard path is the one an integrated test can drive - and it is the same
 * seek the pointer performs.
 */
async function seekToIndex(index: number): Promise<void> {
  const element = await track();
  fireEvent.keyDown(element, { key: "Home" });
  for (let step = 0; step < index; step += 1) {
    fireEvent.keyDown(element, { key: "ArrowRight" });
  }
}

beforeEach(() => {
  // Frames publish as they are applied: these cases read the snapshot in the
  // tick they push in.
  __setCommGraphDataCommitWindowMsForTests(0);
  relayHandlers.current = null;
  nextIngestVersion = 0;
  directory.listed = null;
  useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
  __resetCommGraphCloudRegistryForTests();
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  useCommGraphRowOpenStore.setState({ openRowKeysByEpicId: {} });
  tileNavigationMocks.openTileReportingPlacement.mockClear();
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  harness.install(SEED, "owner");
  openRequests.length = 0;
  __setCommGraphCloudSubscriptionOpenerForTests((request) => {
    openRequests.push(request);
    relayHandlers.current = request.handlers;
    return { close: () => undefined };
  });
});

afterEach(() => {
  // Unmount BEFORE the auth store flips - see the cloud-authority hook
  // suite's afterEach for why.
  cleanup();
  __setCommGraphCloudSubscriptionOpenerForTests(null);
  useAuthStore.getState().setSignedOut();
  __resetCommGraphCloudRegistryForTests();
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
  harness.teardown();
  queryClient.clear();
  __setCommGraphDataCommitWindowMsForTests(null);
});

/**
 * Integrated: real epic projection, real canvas store, real timeline state -
 * only the stream boundary and Virtuoso's layout engine are faked.
 *
 * KNOWN jsdom GAP (unchanged from the tile ticket): React Flow mounts an edge
 * only once BOTH endpoint nodes have been measured, and jsdom reports every box
 * as 0x0 with a ResizeObserver that never fires, so edges never render here.
 * NOTHING drawn on an edge is covered below - not the traveling message, not the
 * open-thread dash, not the "awaiting reply" chip, and not the base stroke's
 * uniformity under activity. What IS covered is every DECISION those visuals
 * spend: `commGraphPulseForEvent` and `commGraphEdgeTravel` (direction, kind,
 * and declining to animate) plus `aggregateCommGraphEdges`'s open-thread
 * lifecycle, all unit-tested under `lib/comm-graph/__tests__/`. The rendering
 * itself belongs to the dev-app pass, and is stated as unverified rather than
 * implied to be green.
 *
 * That gap extends to REACHING an edge at all: `getEdgePosition` bails unless
 * both endpoints carry DOM-measured `handleBounds`, so `EdgeWrapper` renders no
 * <g> here - nothing to dispatch at, no tab stop to land on. Everything in
 * `commGraphEdgeInteraction` is therefore a dev-app check, unlike its
 * `onNodeClick` twin below, which a mounted node wrapper does let us pin.
 */
describe("CommGraphTile projection", () => {
  it("reveals an agent only once the cursor reaches its createdAt", async () => {
    await renderTile();
    deliverSnapshot([
      message({ id: 1, timestamp: 100 }),
      message({ id: 2, timestamp: LATE_CREATED_AT + 100 }),
    ]);

    await waitFor(() => {
      expect(
        screen.getByTestId(`comm-graph-node-${LATE_CHAT_ID}`),
      ).toBeDefined();
    });

    await seekToIndex(0);

    await waitFor(() => {
      expect(
        screen.queryByTestId(`comm-graph-node-${LATE_CHAT_ID}`),
      ).toBeNull();
    });
    // The agent that already existed is untouched.
    expect(screen.getByTestId(`comm-graph-node-${CHAT_ID}`)).toBeDefined();
  });

  it("waits for the ordered creation row when another event shares its timestamp", async () => {
    await renderTile();
    deliverSnapshot([
      message({ id: 1, timestamp: LATE_CREATED_AT }),
      created({ id: 2, timestamp: LATE_CREATED_AT }),
    ]);

    await waitFor(() => {
      expect(
        screen.getByTestId(`comm-graph-node-${LATE_CHAT_ID}`),
      ).toBeDefined();
    });

    await seekToIndex(0);

    await waitFor(() => {
      expect(
        screen.queryByTestId(`comm-graph-node-${LATE_CHAT_ID}`),
      ).toBeNull();
    });

    await seekToIndex(1);

    await waitFor(() => {
      expect(
        screen.getByTestId(`comm-graph-node-${LATE_CHAT_ID}`),
      ).toBeDefined();
    });
  });

  it("keeps a held playback cursor static while paused", async () => {
    await renderTile();
    deliverSnapshot([
      halfEdge({ id: 1, timestamp: 100 }),
      message({ id: 2, timestamp: 200 }),
    ]);

    await seekToIndex(0);

    await waitFor(() => {
      expect(pulsingOf(CHAT_ID)).toBe("false");
    });
    expect(screen.getByRole("button", { name: "Play timeline" })).toBeDefined();
  });

  it("pulses a row that ARRIVES while live, without flashing the initial snapshot", async () => {
    await renderTile();
    // The snapshot draws this host's initialization line; it is history this
    // client is learning, not activity. Flashing it would be "animate on event
    // frame" by another name.
    deliverSnapshot([message({ id: 1, timestamp: 100 })]);
    await waitFor(() => {
      expect(screen.getByTestId(markerTestId(1))).toBeDefined();
    });
    expect(pulsingOf(CHAT_ID)).toBe("false");

    deliverEventFrom(HOST_A, halfEdge({ id: 2, timestamp: 200 }));

    // Live mode holds no cursor row, so the pulse has to come from arrival.
    await waitFor(() => {
      expect(pulsingOf(CHAT_ID)).toBe("true");
    });
    expect(
      screen
        .getByTestId("comm-graph-transport-follow-live")
        .getAttribute("data-following"),
    ).toBe("true");
  });

  it("pulses the first live row of a FRESH epic, whose snapshot was empty", async () => {
    await renderTile();
    // An empty snapshot is a real boundary, not a missing one. Treating it as
    // "not initialized yet" would spend the epic's very first row on seeding,
    // so a brand-new epic would never pulse its opening move.
    deliverSnapshot([]);
    deliverSnapshotFrom(HOST_B, []);

    deliverEventFrom(HOST_A, halfEdge({ id: 1, timestamp: 100 }));

    await waitFor(() => {
      expect(pulsingOf(CHAT_ID)).toBe("true");
    });
  });

  it("does not pulse either origin host's rows out of the feed's one combined initial snapshot, and pulses a later live row from either host", async () => {
    // There is ONE relay per epic now, not one per-host dial with its own
    // boundary - the cloud feed hands over every origin host's history
    // together, in a single delivery, and the whole feed shares one
    // boundary. This replaces two prior cases that pinned per-host
    // boundaries independently: "does not pulse a second host's history
    // that lands after the first host is live" (the race it guarded against
    // - one host's backlog arriving in a SEPARATE delivery after another
    // host was already live - cannot happen against a single relay) and
    // "pulses live rows from every host once each has its own boundary"
    // (there is no longer a per-host boundary to have).
    await renderTile();
    act(() => {
      relayHandlers.current?.onSnapshot(
        [
          toCloudEvent(HOST_A, message({ id: 1, timestamp: 100 })),
          toCloudEvent(
            HOST_B,
            message({
              id: 1,
              timestamp: 300,
              senderAgentId: TUI_B_ID,
              receiverAgentId: CHAT_ID,
            }),
          ),
        ],
        nextIngestVersion,
        null,
      );
    });
    await waitFor(() => {
      expect(
        screen.getByTestId(`comm-graph-transport-marker-${HOST_B}:1`),
      ).toBeDefined();
    });
    // Neither host's row in the initial snapshot counts as an arrival.
    expect(pulsingOf(CHAT_ID)).toBe("false");
    expect(pulsingOf(TUI_B_ID)).toBe("false");

    // A live row from either origin host afterward still pulses its own
    // node - origin attribution survives collapsing onto one relay.
    deliverEventFrom(HOST_A, halfEdge({ id: 2, timestamp: 500 }));
    await waitFor(() => {
      expect(pulsingOf(CHAT_ID)).toBe("true");
    });

    deliverEventFrom(
      HOST_B,
      halfEdge({ id: 2, timestamp: 600, senderAgentId: TUI_B_ID }),
    );
    await waitFor(() => {
      expect(pulsingOf(TUI_B_ID)).toBe("true");
    });
  });

  it("pulses a host's backlog overflow, because it is above that host's boundary", async () => {
    await renderTile();
    deliverSnapshot([message({ id: 5, timestamp: 500 })]);
    await waitFor(() => {
      expect(screen.getByTestId(markerTestId(5))).toBeDefined();
    });

    // ACCEPTED CONSEQUENCE, pinned here so it is a decision and not a surprise.
    // The boundary is drawn at the snapshot handoff, so rows past the host's
    // snapshot ceiling - which continue as event frames - land above it and
    // pulse even though their timestamps are older. Only a >50k-row backlog
    // reaches this path, one pulse is held at a time and it decays, so the cost
    // is a brief flurry during the drain. Timestamp-based suppression was the
    // alternative and it is what made the boundary global, which was wrong in
    // both directions.
    deliverEventFrom(HOST_A, halfEdge({ id: 6, timestamp: 50 }));

    expect(await screen.findByTestId(markerTestId(6))).toBeDefined();
    await waitFor(() => {
      expect(pulsingOf(CHAT_ID)).toBe("true");
    });
  });

  it("pulses an arriving A2A row on the endpoint that is on the canvas", async () => {
    await renderTile();
    deliverSnapshot([message({ id: 1, timestamp: 100 })]);
    await waitFor(() => {
      expect(screen.getByTestId(markerTestId(1))).toBeDefined();
    });

    act(() => {
      // Half-edge: the receiver is not an agent this epic projects, so there is
      // no drawable edge - the visible endpoint pulses instead.
      openedByHost.get(HOST_A)?.onEvent(
        message({
          id: 2,
          timestamp: 200,
          senderAgentId: TUI_ID,
          receiverAgentId: "outside-agent",
        }),
      );
    });

    await waitFor(() => {
      expect(
        screen
          .getByTestId(`comm-graph-node-${TUI_ID}`)
          .getAttribute("data-pulsing"),
      ).toBe("true");
    });
  });

  it("jumps a gui_block row to its chat and parks a transcript scroll", async () => {
    await renderTile();
    deliverSnapshot([
      // Capture-faithful shape: a message's origin lives in the RECEIVER's
      // chat, so the receiving agent here must be the GUI chat.
      message({
        id: 1,
        timestamp: 100,
        senderAgentId: TUI_ID,
        receiverAgentId: CHAT_ID,
        originKind: "gui_block",
        originChatId: CHAT_ID,
        originRefId: "block-9",
      }),
    ]);

    await openAgentDetailJump(1);

    expect(tileNavigationMocks.openTileReportingPlacement).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { epicId: EPIC_ID },
        gesture: "explicit",
        modifiers: null,
        placement: null,
        dedupe: true,
        node: expect.objectContaining({
          id: CHAT_ID,
          type: "chat",
          hostId: HOST_A,
        }) as EpicCanvasTileRef,
      }),
      "user",
    );
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_A, CHAT_ID)
      ]?.target,
    ).toEqual({ kind: "block", blockId: "block-9" });
  });

  it("jumps a gui_message row to the RECEIVER's transcript", async () => {
    await renderTile();
    deliverSnapshot([
      // Capture-faithful shape: receiver-side origin, so the receiver is the
      // GUI chat the anchor lives in.
      message({
        id: 1,
        timestamp: 100,
        senderAgentId: TUI_ID,
        receiverAgentId: CHAT_ID,
        originKind: "gui_message",
        originChatId: CHAT_ID,
        originRefId: "message-3",
      }),
    ]);

    await openAgentDetailJump(1);

    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_A, CHAT_ID)
      ]?.target,
    ).toEqual({ kind: "message", messageId: "message-3" });
  });

  it("parks a sender-side sent-message jump from the SENDER name", async () => {
    await renderTile();
    deliverSnapshot([
      // Origin-less message: the receiver side has nothing to scroll to, but
      // the SENDER is a projected GUI chat, so its own "Sent message" card is
      // resolvable at jump time - receiver + verbatim text + capture clock.
      message({ id: 1, timestamp: 100, messageText: "review this" }),
    ]);

    await waitFor(() => {
      expect(screen.getByTestId(`comm-graph-node-${CHAT_ID}`)).toBeDefined();
    });
    fireEvent.click(screen.getByTestId(`comm-graph-node-${CHAT_ID}`));
    fireEvent.click(
      await screen.findByTestId(`comm-graph-detail-${HOST_A}-1-sender`),
    );

    expect(tileNavigationMocks.openTileReportingPlacement).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { epicId: EPIC_ID },
        gesture: "explicit",
        modifiers: null,
        placement: null,
        dedupe: true,
        node: expect.objectContaining({
          id: CHAT_ID,
          type: "chat",
          hostId: HOST_A,
        }) as EpicCanvasTileRef,
      }),
      "user",
    );
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_A, CHAT_ID)
      ]?.target,
    ).toEqual({
      kind: "sent-message",
      receiverAgentId: TUI_ID,
      messageText: "review this",
      timestamp: 100,
    });
  });

  it("parks a first-message jump from a Created row's GUI child", async () => {
    await renderTile();
    deliverSnapshot([
      message({
        id: 1,
        timestamp: 100,
        kind: "agent_created",
        senderAgentId: TUI_ID,
        receiverAgentId: CHAT_ID,
        responseId: null,
        expectReply: null,
        messageText: null,
      }),
    ]);

    await waitFor(() => {
      expect(screen.getByTestId(`comm-graph-node-${CHAT_ID}`)).toBeDefined();
    });
    fireEvent.click(screen.getByTestId(`comm-graph-node-${CHAT_ID}`));
    fireEvent.click(
      await screen.findByTestId(`comm-graph-detail-${HOST_A}-1-receiver`),
    );

    expect(tileNavigationMocks.openTileReportingPlacement).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { epicId: EPIC_ID },
        gesture: "explicit",
        modifiers: null,
        placement: null,
        dedupe: true,
        node: expect.objectContaining({
          id: CHAT_ID,
          type: "chat",
          hostId: HOST_A,
        }) as EpicCanvasTileRef,
      }),
      "user",
    );
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_A, CHAT_ID)
      ]?.target,
    ).toEqual({ kind: "first-message" });
  });

  it("opens a Notice row's idle GUI agent with NO parked jump", async () => {
    await renderTile();
    deliverSnapshot([
      // The CHAT went idle on a thread the TUI agent was awaiting: displayed
      // direction reverses, so the idle chat is the arrow's sender.
      message({
        id: 1,
        timestamp: 100,
        kind: "a2a_notice",
        senderAgentId: TUI_ID,
        receiverAgentId: CHAT_ID,
        noticeReason: "turn-ended",
        messageText: null,
      }),
    ]);

    await waitFor(() => {
      expect(screen.getByTestId(`comm-graph-node-${CHAT_ID}`)).toBeDefined();
    });
    fireEvent.click(screen.getByTestId(`comm-graph-node-${CHAT_ID}`));
    fireEvent.click(
      await screen.findByTestId(`comm-graph-detail-${HOST_A}-1-sender`),
    );

    // The tile opens - and that is ALL. The idle agent never wrote this
    // notice, so there is no anchor in its transcript to park a jump on.
    expect(tileNavigationMocks.openTileReportingPlacement).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { epicId: EPIC_ID },
        gesture: "explicit",
        modifiers: null,
        placement: null,
        dedupe: true,
        node: expect.objectContaining({
          id: CHAT_ID,
          type: "chat",
          hostId: HOST_A,
        }) as EpicCanvasTileRef,
      }),
      "user",
    );
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_A, CHAT_ID)
      ],
    ).toBeUndefined();
  });

  it("jumps an anchored notice to the WAITING SENDER's transcript", async () => {
    await renderTile();
    deliverSnapshot([
      message({
        id: 1,
        timestamp: 100,
        kind: "a2a_notice",
        noticeReason: "turn-ended",
        // Sender-side anchor: the notice was delivered into the waiting
        // sender's chat (the host pre-mints this id at the notice tail).
        originKind: "gui_message",
        originChatId: CHAT_ID,
        originRefId: "agent-msg-notice-7",
      }),
    ]);

    // The anchored endpoint is the arrow's receiver - which for a reversed
    // notice is the DB sender's chat.
    await openAgentDetailJump(1);

    expect(tileNavigationMocks.openTileReportingPlacement).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { epicId: EPIC_ID },
        gesture: "explicit",
        modifiers: null,
        placement: null,
        dedupe: true,
        node: expect.objectContaining({
          id: CHAT_ID,
          type: "chat",
          hostId: HOST_A,
        }) as EpicCanvasTileRef,
      }),
      "user",
    );
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(HOST_A, CHAT_ID)
      ]?.target,
    ).toEqual({ kind: "message", messageId: "agent-msg-notice-7" });
  });

  it("opens the chat for a tui_session row, with no transcript scroll", async () => {
    await renderTile();
    deliverSnapshot([
      message({
        id: 1,
        timestamp: 100,
        originKind: "tui_session",
        originChatId: TUI_ID,
        originRefId: "harness-session-1",
      }),
    ]);

    await openAgentDetailJump(1);

    expect(tileNavigationMocks.openTileReportingPlacement).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { epicId: EPIC_ID },
        gesture: "explicit",
        modifiers: null,
        placement: null,
        dedupe: true,
        node: expect.objectContaining({
          id: TUI_ID,
          type: "chat",
        }) as EpicCanvasTileRef,
      }),
      "user",
    );
    expect(useChatTranscriptJumpStore.getState().requestsByChatId).toEqual({});
  });

  it("opens the owning agent with no scroll and no error when origin is null", async () => {
    await renderTile();
    deliverSnapshot([
      // A row the capture path could not anchor: legitimately origin-less.
      message({
        id: 1,
        timestamp: 100,
        originKind: null,
      }),
    ]);

    await openAgentDetailJump(1);

    // No anchor to scroll to, so the jump degrades to the row's owning agent -
    // the RECEIVER, which is where the origin ref would have pointed.
    expect(tileNavigationMocks.openTileReportingPlacement).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { epicId: EPIC_ID },
        gesture: "explicit",
        modifiers: null,
        placement: null,
        dedupe: true,
        node: expect.objectContaining({
          id: TUI_ID,
          type: "chat",
        }) as EpicCanvasTileRef,
      }),
      "user",
    );
    expect(useChatTranscriptJumpStore.getState().requestsByChatId).toEqual({});
  });

  it("offers no jump for a row whose agent this epic does not project", async () => {
    await renderTile();
    deliverSnapshot([
      message({
        id: 1,
        timestamp: 100,
        senderAgentId: "outside-a",
        receiverAgentId: "outside-b",
      }),
    ]);

    expect(await screen.findByTestId(markerTestId(1))).toBeDefined();
    expect(
      screen.queryByTestId(`comm-graph-timeline-jump-${HOST_A}-1`),
    ).toBeNull();
  });
});

/**
 * The panel and the tile are independently mounted surfaces over ONE cursor and
 * ONE subscription. These are the tests that hold that seam.
 */
describe("comm-graph subscription sharing", () => {
  it("opens exactly one relay subscription for the epic", async () => {
    await renderTile();

    // One claim, one manager, one relay - not one dial per origin host.
    const { result } = renderHook(() => useCommGraphCloudTask(EPIC_ID));
    expect(getCommGraphCloudFeeds(result.current).isAttached()).toBe(true);
    expect(openRequests).toHaveLength(1);
  });

  it("holds the cursor across a surface unmounting and coming back", async () => {
    await renderTile();
    deliverSnapshot([
      message({ id: 1, timestamp: 100 }),
      message({ id: 2, timestamp: 200 }),
    ]);
    // Scrub back one row, so there is a held cursor to lose.
    await waitFor(() => {
      expect(screen.getByTestId("comm-graph-transport-track")).toBeDefined();
    });
    fireEvent.keyDown(screen.getByTestId("comm-graph-transport-track"), {
      key: "ArrowLeft",
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("comm-graph-transport-track").dataset.following,
      ).toBe("false");
    });

    // The surface goes away: the claim releases and the manager DETACHES
    // (keeping its events and cursor) rather than being disposed.
    cleanup();
    const { result } = renderHook(() => useCommGraphCloudTask(EPIC_ID));
    expect(getCommGraphCloudFeeds(result.current).isAttached()).toBe(false);

    await renderTile();

    // Still detached at the same place - neither the store nor the log started
    // over just because the tile was closed.
    await waitFor(() => {
      expect(
        screen.getByTestId("comm-graph-transport-track").dataset.following,
      ).toBe("false");
    });
  });
});

/**
 * The canvas has ONE detail surface, reachable two ways: clicking a pair edge,
 * and clicking an agent node. Edges do not mount in jsdom (see the file header),
 * so the pair route is covered where it lives - `comm-graph-thread-panel.test`.
 */
describe("comm-graph agent detail", () => {
  it("opens an agent's activity when its node is clicked", async () => {
    await renderTile();
    deliverSnapshot([
      message({ id: 1, timestamp: 100 }),
      message({ id: 2, timestamp: 200 }),
      // Someone else's exchange - must not appear in this agent's activity.
      message({
        id: 3,
        timestamp: 300,
        senderAgentId: TUI_B_ID,
        receiverAgentId: TUI_ID,
      }),
    ]);
    await waitFor(() => {
      expect(screen.getByTestId(`comm-graph-node-${CHAT_ID}`)).toBeDefined();
    });

    fireEvent.click(screen.getByTestId(`comm-graph-node-${CHAT_ID}`));

    // Everything captured that this agent took part in - its write and the
    // message it sent - and nothing that it did not.
    expect(await screen.findByTestId("comm-graph-agent-panel")).toBeDefined();
    expect(
      screen.getByTestId(`comm-graph-detail-row-${HOST_A}-1`),
    ).toBeDefined();
    expect(
      screen.getByTestId(`comm-graph-detail-row-${HOST_A}-2`),
    ).toBeDefined();
    expect(
      screen.queryByTestId(`comm-graph-detail-row-${HOST_A}-3`),
    ).toBeNull();
  });

  it("keeps one detail surface: opening an agent replaces the previous one", async () => {
    await renderTile();
    deliverSnapshot([message({ id: 1, timestamp: 100 })]);
    await waitFor(() => {
      expect(screen.getByTestId(`comm-graph-node-${CHAT_ID}`)).toBeDefined();
    });

    fireEvent.click(screen.getByTestId(`comm-graph-node-${CHAT_ID}`));
    await screen.findByTestId("comm-graph-agent-panel");
    fireEvent.click(screen.getByTestId(`comm-graph-node-${TUI_ID}`));

    // Still exactly one panel, now showing the other agent.
    expect(screen.getAllByTestId("comm-graph-agent-panel")).toHaveLength(1);
    expect(screen.queryByTestId("comm-graph-thread-panel")).toBeNull();
  });

  it("opens the agent's own tile from the detail header", async () => {
    await renderTile();
    deliverSnapshot([message({ id: 1, timestamp: 100 })]);
    await waitFor(() => {
      expect(screen.getByTestId(`comm-graph-node-${TUI_ID}`)).toBeDefined();
    });
    fireEvent.click(screen.getByTestId(`comm-graph-node-${TUI_ID}`));

    fireEvent.click(await screen.findByTestId("comm-graph-agent-panel-open"));

    expect(tileNavigationMocks.openTileReportingPlacement).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { epicId: EPIC_ID },
        gesture: "explicit",
        modifiers: null,
        placement: null,
        dedupe: true,
        node: expect.objectContaining({
          id: TUI_ID,
          type: "chat",
        }) as EpicCanvasTileRef,
      }),
      "user",
    );
  });

  it("renders message bodies as markdown in the detail, not raw text", async () => {
    await renderTile();
    deliverSnapshot([
      message({
        id: 1,
        timestamp: 100,
        messageText: "## Heading\n\nsome **bold** text",
      }),
    ]);
    await waitFor(() => {
      expect(screen.getByTestId(`comm-graph-node-${CHAT_ID}`)).toBeDefined();
    });

    fireEvent.click(screen.getByTestId(`comm-graph-node-${CHAT_ID}`));

    // Multi-block, so it starts collapsed - expand before reading the body.
    fireEvent.click(
      await screen.findByTestId(`comm-graph-detail-toggle-${HOST_A}-1`),
    );

    // Through the same renderer the chat's A2A cards use: the `##` becomes a
    // heading element rather than literal text on screen.
    const body = await screen.findByTestId(
      `comm-graph-detail-body-${HOST_A}-1`,
    );
    expect(body.querySelector("h2")).not.toBeNull();
    expect(body.querySelector("strong")).not.toBeNull();
    expect(body.textContent).not.toContain("## Heading");
  });

  /**
   * INVERTED. This previously asserted the snippet was the literal source
   * (`## Heading`) and called it "plain", which codified the bug: a reader
   * scanning the timeline was shown markdown syntax, and the markers ate a
   * budget already only one line wide.
   *
   * "Plain" means PROSE, not source. The timeline still renders no markdown -
   * no element comes out of it - but the text it shows is the projection.
   *
   * The lexer keeps character references encoded, so before this the snippet
   * read `R&amp;D` while expanding the same row in the detail panel read `R&D`.
   */
  it("shows projected prose in the collapsed detail preview too", async () => {
    await renderTile();
    deliverSnapshot([
      message({
        id: 1,
        timestamp: 100,
        messageText: `## Report\n\n${"detail ".repeat(60)}`,
      }),
    ]);
    await waitFor(() => {
      expect(screen.getByTestId(`comm-graph-node-${CHAT_ID}`)).toBeDefined();
    });
    fireEvent.click(screen.getByTestId(`comm-graph-node-${CHAT_ID}`));

    const preview = await screen.findByTestId(
      `comm-graph-detail-preview-${HOST_A}-1`,
    );
    expect(preview.textContent).toContain("Report");
    expect(preview.textContent).not.toContain("#");

    // Expanding still yields real markdown - the projection is preview-only.
    fireEvent.click(screen.getByTestId(`comm-graph-detail-toggle-${HOST_A}-1`));
    const body = await screen.findByTestId(
      `comm-graph-detail-body-${HOST_A}-1`,
    );
    expect(body.querySelector("h2")).not.toBeNull();
  });

  /**
   * The node's own <button> is NOT the path a real browser takes. React Flow
   * writes `pointerEvents: 'none'` onto `.react-flow__node` unless the node is
   * selectable, draggable, or the canvas passes `onNodeClick` - and this canvas
   * deliberately turns the first two off. jsdom ignores CSS pointer-events, so
   * clicking the inner button passes either way and proved nothing.
   *
   * So this clicks React Flow's OWN node wrapper (`rf__node-<id>`, its testid).
   * A click dispatched at the wrapper does not reach the descendant button, so
   * the only handler that can run is React Flow's, which is exactly the path the
   * browser uses.
   */
  it("opens the agent detail through React Flow's onNodeClick, not the inner button", async () => {
    await renderTile();
    deliverSnapshot([message({ id: 1, timestamp: 100 })]);
    await waitFor(() => {
      expect(screen.getByTestId(`rf__node-agent:${CHAT_ID}`)).toBeDefined();
    });

    const wrapper = screen.getByTestId(`rf__node-agent:${CHAT_ID}`);
    // Guard the mechanism itself: if this ever renders pointer-inert again, the
    // click below would be dead in a browser even though jsdom still dispatches
    // it. React Flow only sets an inline `pointer-events` when it wants none.
    expect(wrapper.style.pointerEvents).not.toBe("none");

    fireEvent.click(wrapper);

    expect(await screen.findByTestId("comm-graph-agent-panel")).toBeDefined();
  });

  /**
   * The wrapper must be pointer-live but NOT focusable. React Flow gives it
   * `tabIndex=0` whenever `nodesFocusable` is on, and its keydown handler only
   * drives React Flow's own selection - which `elementsSelectable={false}` rules
   * out. That is a tab stop that does nothing, in front of the real button, on
   * every agent. The two properties are independent (`hasPointerEvents` keys off
   * `onClick`, focusability off `isFocusable`), so both are asserted here.
   */
  it("leaves no dead tab stop on the node wrapper", async () => {
    await renderTile();
    deliverSnapshot([message({ id: 1, timestamp: 100 })]);
    await waitFor(() => {
      expect(screen.getByTestId(`rf__node-agent:${CHAT_ID}`)).toBeDefined();
    });

    const wrapper = screen.getByTestId(`rf__node-agent:${CHAT_ID}`);
    expect(wrapper.getAttribute("tabindex")).toBeNull();
    // Still clickable - turning focus off must not have taken pointers with it.
    expect(wrapper.style.pointerEvents).not.toBe("none");

    // The node's own button remains the one real focus target.
    const button = screen.getByTestId(`comm-graph-node-${CHAT_ID}`);
    expect(button.tagName).toBe("BUTTON");
    expect(wrapper.contains(button)).toBe(true);
  });
});

/**
 * A detail panel lists RAW bodies, and an agent's real message is regularly a
 * full report. Long bodies collapse; short ones must not grow a chevron that
 * reveals nothing.
 */
describe("comm-graph detail row collapsing", () => {
  const LONG_BODY = `# Architecture report\n\n${"detail ".repeat(60)}`;

  async function openAgentDetail(): Promise<void> {
    await waitFor(() => {
      expect(screen.getByTestId(`comm-graph-node-${CHAT_ID}`)).toBeDefined();
    });
    fireEvent.click(screen.getByTestId(`comm-graph-node-${CHAT_ID}`));
    await screen.findByTestId("comm-graph-agent-panel");
  }

  it("collapses a long body to a preview and expands it on demand", async () => {
    await renderTile();
    deliverSnapshot([
      message({ id: 1, timestamp: 100, messageText: LONG_BODY }),
    ]);
    await openAgentDetail();

    // Collapsed: a clamped single-line preview stands in, and the rendered
    // markdown body is not mounted at all.
    const preview = screen.getByTestId(`comm-graph-detail-preview-${HOST_A}-1`);
    expect(preview.textContent).toContain("Architecture report");
    expect(preview.textContent.length).toBeLessThan(200);
    expect(
      screen.queryByTestId(`comm-graph-detail-body-${HOST_A}-1`),
    ).toBeNull();

    fireEvent.click(screen.getByTestId(`comm-graph-detail-toggle-${HOST_A}-1`));

    const body = await screen.findByTestId(
      `comm-graph-detail-body-${HOST_A}-1`,
    );
    expect(body.querySelector("h1")).not.toBeNull();
    expect(
      screen.queryByTestId(`comm-graph-detail-preview-${HOST_A}-1`),
    ).toBeNull();
  });

  /**
   * ONE row species: a short row uses the same preview treatment as a long one,
   * it just has no chevron. Rendering short bodies straight into the framed
   * markdown made a mixed list read as two different kinds of object.
   */
  it("shows a short body in the same preview treatment, with no toggle", async () => {
    await renderTile();
    deliverSnapshot([
      message({ id: 1, timestamp: 100, messageText: "ack, on it" }),
    ]);
    await openAgentDetail();

    const row = screen.getByTestId(`comm-graph-detail-row-${HOST_A}-1`);
    expect(row.dataset.collapsible).toBe("false");
    expect(
      screen.queryByTestId(`comm-graph-detail-toggle-${HOST_A}-1`),
    ).toBeNull();
    // Same preview element a long row shows, and NOT the framed markdown body.
    expect(
      screen.getByTestId(`comm-graph-detail-preview-${HOST_A}-1`).textContent,
    ).toContain("ack, on it");
    expect(
      screen.queryByTestId(`comm-graph-detail-body-${HOST_A}-1`),
    ).toBeNull();
  });

  it("gives a notice the same preview treatment, not a full frame", async () => {
    await renderTile();
    deliverSnapshot([
      message({
        id: 1,
        timestamp: 100,
        kind: "a2a_notice",
        noticeReason: "turn-ended",
        messageText: "receiver went idle",
      }),
    ]);
    await openAgentDetail();

    expect(
      screen.getByTestId(`comm-graph-detail-preview-${HOST_A}-1`),
    ).toBeDefined();
    expect(
      screen.queryByTestId(`comm-graph-detail-body-${HOST_A}-1`),
    ).toBeNull();
    // Identity still travels - via the amber kind chip in the header.
    expect(
      screen.getByTestId(`comm-graph-detail-kind-${HOST_A}-1`).textContent,
    ).toBe("Notice");
  });

  /**
   * The open set is keyed by `hostId:id`, not by list position, precisely so a
   * row that moves as new rows sort in keeps its own expansion.
   *
   * The insertion has to come from the OTHER host to be honest: ids are
   * monotonic per host, so host A can never emit a row that sorts behind one it
   * already sent. Interleaving across hosts is the real way a row lands
   * mid-array.
   */
  it("keeps a row expanded when a row from another host sorts in ahead of it", async () => {
    await renderTile();
    deliverSnapshot([
      message({ id: 2, timestamp: 200, messageText: LONG_BODY }),
    ]);
    await openAgentDetail();

    fireEvent.click(screen.getByTestId(`comm-graph-detail-toggle-${HOST_A}-2`));
    await screen.findByTestId(`comm-graph-detail-body-${HOST_A}-2`);

    // Earlier timestamp, different host: sorts AHEAD of the open row and pushes
    // it down a slot.
    deliverEventFrom(
      HOST_B,
      message({ id: 1, timestamp: 100, messageText: LONG_BODY }),
    );

    await waitFor(() => {
      expect(
        screen.getByTestId(`comm-graph-detail-row-${HOST_B}-1`),
      ).toBeDefined();
    });
    // Still open, and the newcomer is still collapsed - the state followed the
    // row, not the slot.
    expect(
      screen.getByTestId(`comm-graph-detail-body-${HOST_A}-2`),
    ).toBeDefined();
    expect(
      screen.queryByTestId(`comm-graph-detail-body-${HOST_B}-1`),
    ).toBeNull();
  });

  it("pins the heading while the body scrolls", async () => {
    await renderTile();
    deliverSnapshot([
      message({ id: 1, timestamp: 100, messageText: LONG_BODY }),
    ]);
    await openAgentDetail();

    // jsdom cannot lay out `position: sticky`, so assert the contract the CSS
    // rests on: the heading is sticky to the top of the panel's scroller, and
    // it is opaque so the body cannot bleed through it.
    const toggle = screen.getByTestId(`comm-graph-detail-toggle-${HOST_A}-1`);
    const heading = toggle.parentElement;
    expect(heading?.className).toContain("sticky");
    expect(heading?.className).toContain("top-0");
    expect(heading?.className).toContain("bg-background");
  });
});

/**
 * The transport owns the cursor now, so these drive the REAL controls against
 * the real per-epic store. Pointer seeking needs a laid-out track, which jsdom
 * does not provide - the keyboard path is the same seek and is drivable here;
 * the pixel→fraction math is unit-tested in `lib/comm-graph/comm-graph-transport`.
 */
describe("comm-graph transport", () => {
  async function renderWithEvents(count: number): Promise<void> {
    await renderTile();
    deliverSnapshot(
      Array.from({ length: count }, (_unused, index) =>
        message({ id: index + 1, timestamp: (index + 1) * 100 }),
      ),
    );
    await waitFor(() => {
      expect(screen.getByTestId("comm-graph-transport-track")).toBeDefined();
    });
  }

  function following(): string | undefined {
    return screen.getByTestId("comm-graph-transport-track").dataset.following;
  }

  it("renders one marker per captured event", async () => {
    await renderWithEvents(3);
    await waitFor(() => {
      expect(screen.getByTestId(markerTestId(3))).toBeDefined();
    });
    expect(screen.getByTestId(markerTestId(1))).toBeDefined();
    expect(screen.getByTestId(markerTestId(2))).toBeDefined();
  });

  it("starts live with the playhead at the right edge", async () => {
    await renderWithEvents(3);
    expect(following()).toBe("true");
    expect(screen.getByTestId("comm-graph-transport-playhead").style.left).toBe(
      "100%",
    );
  });

  it("detaches when scrubbed back, exactly like the old scroller detach", async () => {
    await renderWithEvents(3);
    fireEvent.keyDown(screen.getByTestId("comm-graph-transport-track"), {
      key: "ArrowLeft",
    });
    await waitFor(() => {
      expect(following()).toBe("false");
    });
  });

  it("re-attaches to live when scrubbed back to the end", async () => {
    await renderWithEvents(3);
    const track = screen.getByTestId("comm-graph-transport-track");
    fireEvent.keyDown(track, { key: "Home" });
    await waitFor(() => {
      expect(following()).toBe("false");
    });

    fireEvent.keyDown(track, { key: "End" });
    await waitFor(() => {
      expect(following()).toBe("true");
    });
  });

  it("narrows the canvas to the as-of prefix when scrubbed back", async () => {
    await renderTile();
    deliverSnapshot([
      message({ id: 1, timestamp: 100 }),
      message({ id: 2, timestamp: LATE_CREATED_AT + 100 }),
    ]);
    await waitFor(() => {
      expect(
        screen.getByTestId(`comm-graph-node-${LATE_CHAT_ID}`),
      ).toBeDefined();
    });

    fireEvent.keyDown(await screen.findByTestId("comm-graph-transport-track"), {
      key: "Home",
    });

    // The graph really is projected as of the playhead, not merely labelled.
    await waitFor(() => {
      expect(
        screen.queryByTestId(`comm-graph-node-${LATE_CHAT_ID}`),
      ).toBeNull();
    });
  });

  it("holds the cursor and flips to pause when playback starts from live", async () => {
    await renderWithEvents(3);
    fireEvent.click(screen.getByTestId("comm-graph-transport-play"));

    // Play from live replays from the beginning, so it detaches immediately.
    await waitFor(() => {
      expect(following()).toBe("false");
    });
    expect(
      screen
        .getByTestId("comm-graph-transport-play")
        .getAttribute("aria-label"),
    ).toBe("Pause playback");
  });

  it("cycles playback speed through the whole ladder and back to the start", async () => {
    // IT USED TO ASSERT ONE PRESS, 1x to 2x - which is green for any ladder
    // that starts the same way, including the one that stopped at 4x and made
    // a long replay unwatchable. Walking the whole cycle is what makes this a
    // test of the control rather than of its first step.
    await renderWithEvents(2);
    // What a screen reader hears, and the label a person sees: the button also
    // holds its longest label, hidden, to keep one width.
    const expectSpeed = (speed: number): void => {
      const button = screen.getByRole("button", {
        name: `Playback speed ${speed}x`,
      });
      expect(
        within(button).getByText(`${speed}×`, { ignore: "[aria-hidden]" }),
      ).toBeDefined();
    };
    expectSpeed(1);

    // From 1x forwards, wrapping, until it comes back: the label at every rung
    // has to be that rung, in the ladder's own order.
    const from = COMM_GRAPH_PLAYBACK_SPEEDS.indexOf(1);
    expect(from).toBeGreaterThanOrEqual(0);
    for (let step = 1; step <= COMM_GRAPH_PLAYBACK_SPEEDS.length; step += 1) {
      const expected =
        COMM_GRAPH_PLAYBACK_SPEEDS[
          (from + step) % COMM_GRAPH_PLAYBACK_SPEEDS.length
        ];
      fireEvent.click(screen.getByTestId("comm-graph-transport-speed"));
      await waitFor(() => expectSpeed(expected));
    }
    // A full cycle is a round trip, not a dead end at the top.
    expectSpeed(1);
  });

  it("offers a rung fast enough to replay a long session", () => {
    // The feedback this answers is about a NUMBER ("even at 4x, the graph is
    // filling super slow"), so the number is what is pinned. Asserted on the
    // ladder rather than through the control, because getting there is what
    // the case above is for.
    expect(Math.max(...COMM_GRAPH_PLAYBACK_SPEEDS)).toBeGreaterThanOrEqual(32);
  });

  it("takes an asked start on an emptied log to live though it draws no bar", async () => {
    harness.teardown();
    // A task with neither agents nor messages has no bar. No agent's computer
    // can relay its messages then, only one the directory lists.
    harness.install({ ...SEED, chats: [] }, "owner");
    directory.listed = [computer(HOST_A, PERSON_OWNER)];
    const store = useCommGraphTimelineStore.getState();
    store.takeSteps(EPIC_ID, COMM_GRAPH_FIRST_POSITION, [1]);
    store.setPlaying(EPIC_ID, true);
    await renderTile();

    deliverSnapshot([]);

    await waitFor(() => {
      expect(readCommGraphTimelineEpicState(EPIC_ID)).toMatchObject({
        cursor: null,
        playing: false,
        pendingSteps: [],
      });
    });
    expect(screen.queryByTestId("comm-graph-transport")).toBeNull();
  });

  it("offers no play control for an epic with nothing captured", async () => {
    await renderTile();
    deliverSnapshot([]);
    deliverSnapshotFrom(HOST_B, []);
    await waitFor(() => {
      expect(screen.getByTestId("comm-graph-transport-track")).toBeDefined();
    });
    // Honest rather than inert-looking: there is nothing to play through.
    expect(
      screen.getByTestId("comm-graph-transport-play").hasAttribute("disabled"),
    ).toBe(true);
    // No live badge, no elapsed fill, and the empty track says so in words.
    const empty = screen.getByTestId("comm-graph-transport-empty");
    expect(empty.textContent).toBe("No events yet");
    expect(screen.queryByTestId("comm-graph-transport-follow-live")).toBeNull();
    expect(screen.queryByTestId("comm-graph-transport-elapsed")).toBeNull();
  });

  it("toggles Live: pressing it goes live, pressing it again returns to the saved position", async () => {
    await renderWithEvents(3);
    const track = screen.getByTestId("comm-graph-transport-track");
    fireEvent.keyDown(track, { key: "Home" });
    await waitFor(() => {
      expect(following()).toBe("false");
    });

    fireEvent.click(screen.getByTestId("comm-graph-transport-follow-live"));
    await waitFor(() => {
      expect(following()).toBe("true");
    });
    expect(
      screen
        .getByTestId("comm-graph-transport-follow-live")
        .getAttribute("data-can-return"),
    ).toBe("true");

    fireEvent.click(screen.getByTestId("comm-graph-transport-follow-live"));
    await waitFor(() => {
      expect(following()).toBe("false");
    });
    expect(track.getAttribute("aria-valuenow")).toBe("0");
  });

  it("stays live, with nothing to return to, when Live is pressed while live", async () => {
    await renderWithEvents(3);
    expect(following()).toBe("true");

    fireEvent.click(screen.getByTestId("comm-graph-transport-follow-live"));

    expect(following()).toBe("true");
    expect(
      screen
        .getByTestId("comm-graph-transport-follow-live")
        .getAttribute("data-can-return"),
    ).toBe("false");
  });

  it("does not erase the saved return position when Live is pressed while already live", async () => {
    await renderWithEvents(3);
    const track = screen.getByTestId("comm-graph-transport-track");
    fireEvent.keyDown(track, { key: "Home" });
    fireEvent.keyDown(track, { key: "ArrowRight" });
    await waitFor(() => {
      expect(track.getAttribute("aria-valuenow")).toBe("1");
    });

    fireEvent.click(screen.getByTestId("comm-graph-transport-follow-live"));
    await waitFor(() => {
      expect(following()).toBe("true");
    });
    fireEvent.click(screen.getByTestId("comm-graph-transport-follow-live"));

    await waitFor(() => {
      expect(track.getAttribute("aria-valuenow")).toBe("1");
    });
  });

  /**
   * An empty epic has no positions to be at, so it must not expose a focusable
   * slider at all - one declaring `min=0 max=0 valuenow=-1` would sit in the tab
   * order announcing a value outside its own range and go nowhere when driven.
   */
  it("exposes no focusable out-of-range slider when nothing is captured", async () => {
    await renderTile();
    deliverSnapshot([]);
    deliverSnapshotFrom(HOST_B, []);
    const element = await screen.findByTestId("comm-graph-transport-track");

    expect(element.dataset.empty).toBe("true");
    expect(element.getAttribute("role")).toBeNull();
    expect(element.getAttribute("tabindex")).toBeNull();
    expect(element.getAttribute("aria-valuenow")).toBeNull();
    expect(element.getAttribute("aria-valuemax")).toBeNull();
    expect(element.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByRole("slider")).toBeNull();
    // No playhead either - there is no position for it to mark.
    expect(screen.queryByTestId("comm-graph-transport-playhead")).toBeNull();
  });

  it("restores the slider once the epic captures something", async () => {
    await renderWithEvents(2);
    const element = screen.getByTestId("comm-graph-transport-track");
    expect(element.dataset.empty).toBe("false");
    expect(element.getAttribute("role")).toBe("slider");
    // In range, both ends inclusive: live sits on the last index.
    expect(element.getAttribute("aria-valuemin")).toBe("0");
    expect(element.getAttribute("aria-valuemax")).toBe("1");
    expect(element.getAttribute("aria-valuenow")).toBe("1");
  });

  it("keeps a detached playhead put when a newer row arrives", async () => {
    await renderWithEvents(3);
    fireEvent.keyDown(screen.getByTestId("comm-graph-transport-track"), {
      key: "Home",
    });
    await waitFor(() => {
      expect(following()).toBe("false");
    });

    deliverEventFrom(HOST_A, message({ id: 4, timestamp: 400 }));

    // A new row extends the track; it must not drag the reader forward.
    await waitFor(() => {
      expect(screen.getByTestId(markerTestId(4))).toBeDefined();
    });
    expect(following()).toBe("false");
  });
});

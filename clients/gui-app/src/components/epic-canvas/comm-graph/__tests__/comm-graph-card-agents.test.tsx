import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { placeFixtureTile } from "@/__tests__/posted-transcript-jump";
/**
 * The graph tile over agents its task's chat list does not hold. The held feed
 * stands for the cloud; the task, its chat list and the tile are the real ones.
 */
import type { CommGraphTileFeed } from "@/components/epic-canvas/comm-graph/use-comm-graph-held-feed";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";

const heldFeed = vi.hoisted((): { current: CommGraphHeldFeed | null } => ({
  current: null,
}));

vi.mock("@/components/epic-canvas/comm-graph/use-comm-graph-held-feed", () => ({
  useCommGraphHeldFeed: (): CommGraphTileFeed => {
    const { current } = heldFeed;
    if (current === null) throw new Error("Expected a held graph fixture");
    return {
      ...current,
      readDetails: null,
      pairSource: null,
      selectionScope: null,
    };
  },
}));

// A computer that can be reached, so a panel offers to open its chats.
const hostDirectory = vi.hoisted(() => ({
  findById: (hostId: string) => ({
    hostId,
    label: hostId,
    kind: "local" as const,
    websocketUrl: "ws://127.0.0.1:1/stream",
    version: "2.0.0",
    transportDialability: "dialable" as const,
  }),
  onChange: () => ({ dispose: () => undefined }),
}));

/** The host each agent's hover card was last given, by agent. */
const hovered = vi.hoisted(() => new Map<string, string | null>());

vi.mock("@/components/epic-canvas/sidebar/agent-hover-tooltip", () => ({
  AgentHoverTooltip: (props: {
    readonly trigger: ReactNode;
    readonly nodeId: string;
    readonly hostId: string | null;
  }) => {
    hovered.set(props.nodeId, props.hostId);
    return props.trigger;
  },
}));

const tileNavigation = vi.hoisted(() => ({
  openTileReportingPlacement: vi.fn(
    (intent: Parameters<typeof placeFixtureTile>[0]) =>
      placeFixtureTile(intent),
  ),
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouter: () => null,
}));

vi.mock("@/lib/host", () => ({
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
  useHostDirectory: () => hostDirectory,
  useHostBinding: () => null,
}));

vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({
    resolvedTheme: "light" as const,
    themePreset: "default",
  }),
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-a",
  useDerivedEffectiveHostId: () => "host-a",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

// The node's hover card reads pull requests from a live host.
vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerListPrReferences: () => ({
    references: [],
    isPending: false,
    error: false,
    sendRefresh: () => undefined,
  }),
}));

import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  onTestFinished,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { CommGraphTile } from "@/components/epic-canvas/renderers/comm-graph-tile";
import { TestEpicSessionWrapper } from "@/components/epic-canvas/__tests__/test-epic-session";
import { createEpicSessionTestHarness } from "@/components/epic-canvas/__tests__/test-epic-session-harness";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  commGraphMessageOf,
  heldChatsOf,
  heldFeedOf,
  stretchCardOf,
} from "@/lib/comm-graph/__tests__/held-feed-fixture";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { commGraphCursorForEvent } from "@/lib/comm-graph/comm-graph-timeline";
import { createAppQueryClient } from "@/lib/query-client";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { useCommGraphRowOpenStore } from "@/stores/epics/comm-graph-row-open-store";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const EPIC_ID = "epic-graph-cards";
const LISTED_ID = "chat-listed";
const SECOND_LISTED_ID = "chat-second-listed";
const WORKER_ID = "chat-archived-worker";
const UNKNOWN_ID = "stranger-chat";
const LOCAL_WORKER_ID = "chat-local-worker";

const harness = createEpicSessionTestHarness(EPIC_ID);

const ENTRIES = heldChatsOf(
  EPIC_ID,
  [
    stretchCardOf({
      chatId: WORKER_ID,
      taskId: EPIC_ID,
      title: "Retired fixer",
      kind: "agent",
      parentChatId: LISTED_ID,
      archived: true,
      archivedAt: 5,
      createdAt: 2,
    }),
    { result: "unknown", taskId: EPIC_ID, chatId: UNKNOWN_ID, named: true },
  ],
  () => null,
);

/** A message from `senderAgentId` to the listed chat. */
function toListed(id: number, senderAgentId: string): CommGraphEvent {
  return commGraphMessageOf({ id, senderAgentId, receiverAgentId: LISTED_ID });
}

const LISTED_ROWS = [
  listedRow(LISTED_ID, "Orchestrator", null),
  listedRow(SECOND_LISTED_ID, "Reviewer", null),
  { ...listedRow(LOCAL_WORKER_ID, "Local worker", null), chatKind: "agent" },
] satisfies ReadonlyArray<CompatibleChatRecordSummary>;

function listedRow(
  chatId: string,
  title: string,
  parentChatId: string | null,
): CompatibleChatRecordSummary {
  return listedChatRecord({
    chatId,
    title,
    parentChatId,
    ownerUserId: "user-1",
    originHostId: "host-a",
    docResident: true,
  });
}

beforeEach(() => {
  harness.install(
    { title: "Epic", artifactRecords: [], chats: LISTED_ROWS },
    "owner",
  );
});

afterEach(() => {
  resetNegotiatedManifests();
  harness.teardown();
  cleanup();
  useCommGraphRowOpenStore.setState({ openRowKeysByEpicId: {} });
  useCommGraphTimelineStore.setState({ stateByEpicId: {}, waitingEpicIds: [] });
  hovered.clear();
  tileNavigation.openTileReportingPlacement.mockReset();
  useChatTranscriptJumpStore.setState(
    useChatTranscriptJumpStore.getInitialState(),
    true,
  );
});

interface MountedTile {
  readonly show: (next: Partial<CommGraphHeldFeed>) => void;
}

/**
 * The tile, drawing in `mode`, over a feed holding `ENTRIES` with `parts` in
 * place of its own. `show` hands the same tile the feed with other parts in
 * place.
 */
function mountTileIn(
  mode: "graph" | "office",
  parts: Partial<CommGraphHeldFeed>,
): MountedTile {
  const ref = makeCommGraphTileRef(EPIC_ID);
  const queryClient = createAppQueryClient();
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TestEpicSessionWrapper epicId={EPIC_ID}>
          <CommGraphTile
            node={{ ...ref, view: { ...ref.view, mode } }}
            viewTabId={EPIC_ID}
          />
        </TestEpicSessionWrapper>
      </TooltipProvider>
    </QueryClientProvider>
  );
  heldFeed.current = heldFeedOf({ ...ENTRIES, ...parts });
  const view = render(tree());
  return {
    show: (next) => {
      heldFeed.current = heldFeedOf({ ...ENTRIES, ...next });
      view.rerender(tree());
    },
  };
}

function mountTile(parts: Partial<CommGraphHeldFeed>): MountedTile {
  return mountTileIn("graph", parts);
}

/** `mountTile`, once its listed agent is drawn. */
async function renderTileOver(
  parts: Partial<CommGraphHeldFeed>,
): Promise<void> {
  mountTile(parts);
  await screen.findByTestId(`comm-graph-node-${LISTED_ID}`);
}

function openSession() {
  const session = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (session === null) throw new Error("no session is open");
  return session.store;
}

/** The session's chat list from here on. */
async function listRows(
  rows: ReadonlyArray<CompatibleChatRecordSummary>,
): Promise<void> {
  await act(async () => {
    openSession().getState().applyChatRecords(rows, null);
    await Promise.resolve();
  });
}

/** A message between two tasks, its `foreign` end in the other one. */
function acrossTasks(
  parts: Partial<CommGraphEvent> & {
    readonly id: number;
    readonly senderAgentId: string;
    readonly receiverAgentId: string;
  },
  foreign: "sender" | "receiver",
): Partial<CommGraphHeldFeed> {
  return {
    events: [
      commGraphMessageOf({ peerEpicId: "epic-peer-123456789", ...parts }),
    ],
    endOf: (_event, end) => ({
      isInOtherTask: end === foreign,
      chat: null,
    }),
  };
}

const ROW = "comm-graph-detail-host-a-1";

async function openPanelOf(agentId: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByTestId(`comm-graph-node-${agentId}`));
  return screen.findByTestId("comm-graph-agent-panel");
}

describe("the graph's agents known only by what the messages bring", () => {
  it("draws an archived worker with its name and worker mark while a message names it", async () => {
    await renderTileOver({ events: [toListed(1, WORKER_ID)] });

    const node = screen.getByTestId(`comm-graph-node-${WORKER_ID}`);
    expect(node.textContent).toContain("Retired fixer");
    expect(within(node).getByTestId("worker-mark")).toBeDefined();
  });

  it("has no node for that worker without such a message", async () => {
    await renderTileOver({ events: [toListed(1, UNKNOWN_ID)] });

    expect(screen.queryByTestId(`comm-graph-node-${WORKER_ID}`)).toBeNull();
  });

  it("has no node for a worker named only by a message older than the picture", async () => {
    // The picture reaches back 2000 messages from the position.
    const later = Array.from({ length: 2000 }, (_unused, index) =>
      toListed(index + 2, UNKNOWN_ID),
    );

    await renderTileOver({ events: [toListed(1, WORKER_ID), ...later] });

    expect(screen.queryByTestId(`comm-graph-node-${WORKER_ID}`)).toBeNull();
  });

  it("has no node for a worker whose card is only on a message older than the picture", async () => {
    const older = toListed(1, WORKER_ID);
    // Names the worker in the picture, and brings no card of it.
    const newest = toListed(2002, WORKER_ID);
    const later = Array.from({ length: 2000 }, (_unused, index) =>
      toListed(index + 2, UNKNOWN_ID),
    );

    await renderTileOver({
      events: [older, ...later, newest],
      endOf: (event, end) => ({
        isInOtherTask: false,
        chat: event === newest ? null : ENTRIES.endOf(event, end).chat,
      }),
    });

    expect(screen.queryByTestId(`comm-graph-node-${WORKER_ID}`)).toBeNull();
  });

  it("has no node for an unknown chat, whose message row shows its id", async () => {
    await renderTileOver({ events: [toListed(1, UNKNOWN_ID)] });
    expect(screen.queryByTestId(`comm-graph-node-${UNKNOWN_ID}`)).toBeNull();

    fireEvent.click(screen.getByTestId(`comm-graph-node-${LISTED_ID}`));

    expect(
      (await screen.findByTestId("comm-graph-detail-row-host-a-1")).textContent,
    ).toContain(UNKNOWN_ID);
  });

  it("tells an agent's panel how far the feed reaches and which end is in another task", async () => {
    // Both ids are listed here, so only the feed's answer finds the foreign end.
    await renderTileOver({
      older: "more",
      events: [
        commGraphMessageOf({
          id: 1,
          senderAgentId: SECOND_LISTED_ID,
          receiverAgentId: LISTED_ID,
          peerEpicId: "epic-peer-123456789",
        }),
      ],
      endOf: (_event, end) => ({
        isInOtherTask: end === "sender",
        chat: null,
      }),
    });

    fireEvent.click(screen.getByTestId(`comm-graph-node-${LISTED_ID}`));

    expect(
      (await screen.findByTestId("comm-graph-agent-panel-older-note"))
        .textContent,
    ).toBe("Earlier messages are not loaded");
    expect(
      screen.getByTestId("comm-graph-detail-row-host-a-1").textContent,
    ).toContain("Task epic-pee");
    expect(
      screen.getByTestId("comm-graph-detail-host-a-1-receiver"),
    ).toBeDefined();
    expect(
      screen.queryByTestId("comm-graph-detail-host-a-1-sender"),
    ).toBeNull();
  });

  it("leaves the other task's row out of the panel of the local agent with the same id", async () => {
    const peer = acrossTasks(
      { id: 1, senderAgentId: SECOND_LISTED_ID, receiverAgentId: LISTED_ID },
      "sender",
    );
    await renderTileOver({
      ...peer,
      events: [...(peer.events ?? []), toListed(2, SECOND_LISTED_ID)],
    });

    const panel = await openPanelOf(SECOND_LISTED_ID);

    expect(
      await within(panel).findByTestId("comm-graph-detail-row-host-a-2"),
    ).toBeDefined();
    expect(
      within(panel).queryByTestId("comm-graph-detail-row-host-a-1"),
    ).toBeNull();
  });

  it("links only the local end of a message from another task's chat with that agent's id", async () => {
    const before = useChatTranscriptJumpStore.getState().requestJump;
    const requestJump = vi.fn();
    useChatTranscriptJumpStore.setState({ requestJump });
    onTestFinished(() =>
      useChatTranscriptJumpStore.setState({ requestJump: before }),
    );
    await renderTileOver(
      acrossTasks(
        {
          id: 1,
          senderAgentId: SECOND_LISTED_ID,
          receiverAgentId: SECOND_LISTED_ID,
          originKind: "gui_message",
          originChatId: SECOND_LISTED_ID,
          originRefId: "agent-msg-1",
        },
        "sender",
      ),
    );
    await openPanelOf(SECOND_LISTED_ID);

    const row = await screen.findByTestId("comm-graph-detail-row-host-a-1");
    expect(row.textContent).toContain("Task epic-pee");
    expect(row.textContent).toContain("Reviewer");
    expect(screen.queryByTestId(`${ROW}-sender`)).toBeNull();
    fireEvent.click(screen.getByTestId(`${ROW}-receiver`));

    expect(tileNavigation.openTileReportingPlacement).toHaveBeenCalledTimes(1);
    expect(
      tileNavigation.openTileReportingPlacement.mock.calls[0][0].node.id,
    ).toBe(SECOND_LISTED_ID);
    expect(requestJump).toHaveBeenCalledExactlyOnceWith({
      chatId: SECOND_LISTED_ID,
      tileInstanceId:
        tileNavigation.openTileReportingPlacement.mock.calls[0][0].node
          .instanceId,
      publicId: null,
      target: { kind: "message", messageId: "agent-msg-1" },
    });
  });

  it("does not link a sender to the origin of a message to another task's chat with its id", async () => {
    // A notice has no landing of its own for a sender.
    await renderTileOver(
      acrossTasks(
        {
          id: 1,
          kind: "a2a_notice",
          senderAgentId: SECOND_LISTED_ID,
          receiverAgentId: SECOND_LISTED_ID,
          originKind: "gui_message",
          originChatId: SECOND_LISTED_ID,
          originRefId: "agent-msg-1",
        },
        "receiver",
      ),
    );
    await openPanelOf(SECOND_LISTED_ID);

    const row = await screen.findByTestId("comm-graph-detail-row-host-a-1");

    expect(
      within(row).getByRole("button", { name: "Open Reviewer" }),
    ).toBeDefined();
    expect(within(row).queryByRole("button", { name: /scroll to/ })).toBeNull();
  });

  it("draws no node for a local worker whose id only another task's message carries", async () => {
    await renderTileOver(
      acrossTasks(
        {
          id: 1,
          senderAgentId: LOCAL_WORKER_ID,
          receiverAgentId: LISTED_ID,
        },
        "sender",
      ),
    );

    expect(
      screen.queryByTestId(`comm-graph-node-${LOCAL_WORKER_ID}`),
    ).toBeNull();
  });

  it("keeps one worker and its open panel as its record comes and goes", async () => {
    await renderTileOver({ events: [toListed(1, WORKER_ID)] });
    await openPanelOf(WORKER_ID);

    const expectTheOneWorker = async (): Promise<void> => {
      await waitFor(() => {
        const nodes = screen.getAllByTestId(`comm-graph-node-${WORKER_ID}`);
        expect(nodes).toHaveLength(1);
        expect(nodes[0].textContent).toContain("Retired fixer");
        expect(within(nodes[0]).getByTestId("worker-mark")).toBeDefined();
      });
      expect(hovered.get(WORKER_ID)).toBe("host-a");
      expect(
        screen.getByTestId("comm-graph-agent-panel").textContent,
      ).toContain("Retired fixer");
    };

    await expectTheOneWorker();
    await listRows([
      ...LISTED_ROWS,
      {
        ...listedRow(WORKER_ID, "Retired fixer", LISTED_ID),
        chatKind: "agent",
      },
    ]);
    await waitFor(() => {
      expect(openSession().getState().chats.byId).toHaveProperty([WORKER_ID]);
    });
    await expectTheOneWorker();
    await listRows(LISTED_ROWS);
    await waitFor(() => {
      expect(openSession().getState().chats.byId).not.toHaveProperty([
        WORKER_ID,
      ]);
    });
    await expectTheOneWorker();
  });
});

describe("the graph with nobody to draw", () => {
  beforeEach(() => {
    harness.teardown();
    harness.install({ title: "Epic", artifactRecords: [], chats: [] }, "owner");
  });

  /** A message neither end of which is an agent of this task. */
  const strangers = (id: number): CommGraphEvent =>
    commGraphMessageOf({
      id,
      senderAgentId: UNKNOWN_ID,
      receiverAgentId: "another-stranger",
    });

  it.each<{
    readonly what: string;
    readonly parts: Partial<CommGraphHeldFeed>;
  }>([
    { what: "messages are held", parts: { events: [strangers(1)] } },
    { what: "older ones exist", parts: { events: [], older: "more" } },
    { what: "newer ones exist", parts: { events: [], newer: "more" } },
  ])(
    "says nobody is there at this point, over the transport, while $what",
    async ({ parts }) => {
      mountTile(parts);

      const canvas = await screen.findByTestId("comm-graph-canvas");
      expect(
        within(canvas).getByTestId("comm-graph-quiet-line").textContent,
      ).toBe("No agents to show at this point.");
      expect(screen.queryByTestId("comm-graph-empty")).toBeNull();
      expect(screen.getByTestId("comm-graph-transport")).toBeDefined();
    },
  );

  it("says the task has no agents, with no transport, when there is no message either", async () => {
    recordNegotiatedHostManifest("host-a", {});
    mountTile({ events: [] });

    expect(
      (await screen.findByTestId("comm-graph-empty")).textContent,
    ).toContain("No agents in this task yet.");
    expect(screen.queryByTestId("comm-graph-transport")).toBeNull();
  });

  it("keeps the same transport, still playing, when a drawn picture gives way to such a page", async () => {
    const drawn = Array.from({ length: 10 }, (_unused, index) =>
      commGraphMessageOf({
        id: index + 1,
        timestamp: (index + 1) * 60_000,
        senderAgentId: WORKER_ID,
        receiverAgentId: UNKNOWN_ID,
      }),
    );
    const tile = mountTile({ events: drawn, older: "more" });
    await screen.findByTestId(`comm-graph-node-${WORKER_ID}`);
    expect(screen.queryByTestId("comm-graph-empty")).toBeNull();
    const bar = screen.getByTestId("comm-graph-transport");
    fireEvent.click(screen.getByTestId("comm-graph-transport-play"));
    expect(
      screen.getByRole("button", { name: "Pause playback" }),
    ).toBeDefined();

    tile.show({
      events: drawn.map((event) => strangers(event.id)),
      older: "more",
    });

    expect(screen.queryByTestId(`comm-graph-node-${WORKER_ID}`)).toBeNull();
    expect(screen.getByTestId("comm-graph-transport")).toBe(bar);
    expect(
      screen.getByRole("button", { name: "Pause playback" }),
    ).toBeDefined();
  });

  const DRAWINGS = [
    {
      drawing: "graph",
      mode: "graph",
      canvasId: "comm-graph-canvas",
      agentId: `comm-graph-node-${WORKER_ID}`,
    },
    {
      drawing: "office",
      mode: "office",
      canvasId: "comm-graph-office-canvas",
      agentId: `comm-graph-office-agent-${WORKER_ID}`,
    },
  ] as const;

  /** A message from the worker, which its card makes known. */
  const fromWorker = (id: number): CommGraphEvent =>
    commGraphMessageOf({
      id,
      senderAgentId: WORKER_ID,
      receiverAgentId: UNKNOWN_ID,
    });

  describe.each(DRAWINGS)("in the $drawing", ({ mode, canvasId, agentId }) => {
    beforeEach(() => {
      // jsdom has none, and the office watches whether it is on screen.
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          observe(): void {}
          disconnect(): void {}
        },
      );
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("keeps an open panel over a picture that no longer has its agent", async () => {
      const tile = mountTileIn(mode, { events: [fromWorker(1)] });
      fireEvent.click(await screen.findByTestId(agentId));
      const panel = await screen.findByTestId("comm-graph-agent-panel");
      const canvas = screen.getByTestId(canvasId);

      // The picture reaches back 2000 messages, so not to the worker's.
      tile.show({
        events: [
          fromWorker(1),
          ...Array.from({ length: 2_100 }, (_unused, index) =>
            strangers(index + 2),
          ),
        ],
      });

      expect(screen.queryByTestId(agentId)).toBeNull();
      expect(screen.getByTestId(canvasId)).toBe(canvas);
      expect(screen.getByTestId("comm-graph-agent-panel")).toBe(panel);
      expect(panel.textContent).toContain("Retired fixer");
      expect(
        within(panel).getByTestId("comm-graph-detail-row-host-a-1").textContent,
      ).toContain("hello");
      expect(within(canvas).getByTestId("comm-graph-quiet-line")).toBeDefined();
    });

    it("says nobody is there until the position reaches a message that names an agent", async () => {
      const events = [strangers(1), fromWorker(2)];
      const pausedOn = (event: CommGraphEvent) => {
        const position = commGraphCursorForEvent(event);
        useCommGraphTimelineStore.getState().setCursor(EPIC_ID, position);
        return { events, position };
      };
      const expectNobody = (): void => {
        expect(
          within(screen.getByTestId(canvasId)).getByTestId(
            "comm-graph-quiet-line",
          ),
        ).toBeDefined();
      };
      const tile = mountTileIn(mode, pausedOn(events[0]));
      await screen.findByTestId(canvasId);
      expectNobody();

      act(() => tile.show(pausedOn(events[1])));
      expect(await screen.findByTestId(agentId)).toBeDefined();
      expect(screen.queryByTestId("comm-graph-quiet-line")).toBeNull();

      act(() => tile.show(pausedOn(events[0])));
      expectNobody();
    });
  });
});

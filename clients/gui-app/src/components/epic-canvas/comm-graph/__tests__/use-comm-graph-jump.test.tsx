import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import { CommGraphAgentDetailSurface } from "@/components/epic-canvas/comm-graph/comm-graph-agent-detail-surface";
import { useCommGraphJump } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import {
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { commGraphForeignEndAmong } from "@/lib/comm-graph/comm-graph-model";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";

/**
 * A mutable directory with the surface the jump hook reads: `findById` answers
 * from whatever the entry is NOW, and `onChange` tells subscribers it moved.
 */
const hostDirectory = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const entries = new Map<string, HostDirectoryEntry>();
  return {
    entries,
    findById: (hostId: string): HostDirectoryEntry | null =>
      entries.get(hostId) ?? null,
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    hasConcludedDiscovery: () => true,
    hasFailedDiscovery: () => false,
    emit: () => {
      for (const listener of [...listeners]) listener();
    },
  };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostDirectory: () => hostDirectory,
}));

// One object for the whole file: the real hook memoizes its `openTile`, so the
// jump callbacks only change identity when the hook's own inputs do.
const tileNavigation = vi.hoisted(() => ({
  openTile:
    vi.fn<
      (
        intent: TileOpenIntent,
        provenance: NestedFocusProvenance,
      ) => NestedFocusTarget | null
    >(),
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));

/** Whether the build has Traycer cloud's server pool. */
const build = vi.hoisted(() => ({ pool: false }));

vi.mock(
  import("@traycer-clients/shared/host-client/host-rpc-routing"),
  async (importOriginal) => {
    const actual = await importOriginal();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        build.pool
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);

function localHost(
  transportDialability: HostDirectoryEntry["transportDialability"],
): HostDirectoryEntry {
  return {
    hostId: "host-a",
    label: "host-a",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:1/stream",
    version: "2.0.0",
    transportDialability,
  };
}

function agent(id: string, name: string): CommGraphAgentNode {
  return {
    id,
    kind: "chat",
    name,
    hostId: "host-a",
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 0,
  };
}

const AGENTS = [agent("a", "Orchestrator"), agent("b", "Reviewer")];
const EVENTS: ReadonlyArray<CommGraphEvent> = [
  {
    id: 1,
    timestamp: 10,
    hostId: "host-a",
    kind: "a2a_message",
    senderAgentId: "a",
    receiverAgentId: "b",
    responseId: "r1",
    inReplyTo: null,
    expectReply: false,
    messageText: "hello",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
  },
];

const AGENT_NAMES: ReadonlyMap<string, string> = new Map(
  AGENTS.map((node) => [node.id, node.name]),
);

const FOREIGN_END_OF = commGraphForeignEndAmong(
  new Set(AGENTS.map((node) => node.id)),
);
const HELD = heldFeedOf({});

// Stable, as the compiled graph tile hands them down: a fresh callback per
// render would re-render the surface for a reason the app never has.
function ignoreClose(): void {}

/** The hook feeding the agent detail surface, as the graph tile wires them. */
function JumpSurface() {
  const jump = useCommGraphJump("epic-1", AGENTS, EVENTS);
  return (
    <CommGraphAgentDetailSurface
      agentId="a"
      agents={AGENTS}
      shownAgentIds={new Set(AGENTS.map((node) => node.id))}
      agentNames={AGENT_NAMES}
      events={EVENTS}
      epicId="epic-1"
      foreignEndOf={FOREIGN_END_OF}
      held={HELD}
      initialHistoryCaughtUp
      canOpenAgentForEvent={jump.canOpenAgentForEvent}
      canJump={jump.canJump}
      onJump={jump.jump}
      canJumpToSender={jump.canJumpToSender}
      onJumpToSender={jump.jumpToSender}
      canJumpToCreated={jump.canJumpToCreated}
      onJumpToCreated={jump.jumpToCreated}
      onOpenAgent={jump.openAgent}
      onClose={ignoreClose}
    />
  );
}

afterEach(() => {
  cleanup();
  hostDirectory.entries.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  tileNavigation.openTile.mockReset();
});

describe("useCommGraphJump", () => {
  // The jump callbacks kept their identity when the directory moved, so the
  // compiled surface skipped the panel and the row's endpoints stayed
  // open-agent buttons after the host went offline.
  it("drops a row's open-agent links when its host goes offline", () => {
    hostDirectory.entries.set("host-a", localHost("dialable"));
    render(<JumpSurface />);
    expect(screen.getByRole("button", { name: "Open Reviewer" })).toBeTruthy();

    act(() => {
      hostDirectory.entries.set("host-a", localHost("not-dialable"));
      hostDirectory.emit();
    });

    expect(screen.queryByRole("button", { name: "Open Reviewer" })).toBe(null);
  });

  it("refuses a Communication Graph node click for a pending chat", () => {
    const epicId = "epic-1";
    const chatId = "b";
    hostDirectory.entries.set("host-a", localHost("dialable"));
    const session = newEmptyEpicSessionForUser(
      epicId,
      "host-a",
      "user-1",
    ).handle;
    const pendingRow: CompatibleChatRecordSummary = {
      chatId,
      ownerUserId: "user-1",
      originHostId: "host-a",
      title: "Reviewer",
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 1,
      updatedAt: 2,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 1,
      visibility: "private",
      origin: "own",
      docResident: false,
      evicted: false,
      pendingMove: true,
      ownerEpoch: 0,
    };
    session.store.getState().applyChatRecords([pendingRow], null);
    tileNavigation.openTile.mockImplementation((intent, provenance) =>
      openTileWithNavigation(intent, (_epicId, _tabId, prepare) => prepare(), {
        ...MANUAL_TILE_OPEN,
        provenance,
      }),
    );

    render(<JumpSurface />);
    const tabsBefore = useEpicCanvasStore.getState().openTabOrder;
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Open Reviewer" }));
    });

    expect(tileNavigation.openTile).toHaveBeenCalledTimes(1);
    expect(tileNavigation.openTile.mock.results[0]?.value).toBeNull();
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual(tabsBefore);
  });
});

const SESSION_HOST_ID = "host-session";
const CARD_HOST_ID = "host-card";

/** An agent the chat list does not hold, on a computer of its own. */
const CARD_AGENT: CommGraphAgentNode = {
  ...agent("card-chat", "Fixer"),
  hostId: CARD_HOST_ID,
  card: { kind: "agent", ownerUserId: "user-2" },
};

/** An agent of the chat list on that computer. */
const LISTED_AGENT: CommGraphAgentNode = {
  ...agent("listed-chat", "Planner"),
  hostId: CARD_HOST_ID,
};

const FROM_CARD_AGENT: CommGraphEvent = {
  ...EVENTS[0],
  senderAgentId: CARD_AGENT.id,
  receiverAgentId: "a",
};

describe("what opening an agent opens", () => {
  beforeEach(() => {
    installHostConnectionRegistrySource({
      directory: {
        findById: hostDirectory.findById,
        onDirectoryChanged: hostDirectory.onChange,
      },
      leases: null,
    });
    hostDirectory.entries.set("host-a", localHost("dialable"));
  });

  afterEach(() => {
    build.pool = false;
    resetHostConnectionRegistryForTest();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  /** The graph's jumps in a task whose session is on a computer of its own. */
  function renderJump() {
    newEmptyEpicSessionForUser("epic-1", SESSION_HOST_ID, "user-1");
    const session = __getOpenEpicRegistryForTests().peek("epic-1");
    return renderHook(
      () =>
        useCommGraphJump(
          "epic-1",
          [...AGENTS, CARD_AGENT, LISTED_AGENT],
          [FROM_CARD_AGENT],
        ),
      {
        wrapper: (props: { readonly children: ReactNode }) => (
          <EpicSessionContext.Provider value={session}>
            {props.children}
          </EpicSessionContext.Provider>
        ),
      },
    );
  }

  function openedNode() {
    expect(tileNavigation.openTile).toHaveBeenCalledTimes(1);
    return tileNavigation.openTile.mock.calls[0][0].node;
  }

  function cardHostIsReachable(): void {
    hostDirectory.entries.set(CARD_HOST_ID, {
      ...localHost("dialable"),
      hostId: CARD_HOST_ID,
    });
  }

  it("opens a card agent's chat, with its owner, while its computer is off in a build with a pool", () => {
    build.pool = true;
    const { result } = renderJump();

    act(() => result.current.openAgent(CARD_AGENT));

    expect(openedNode()).toMatchObject({
      type: "chat",
      id: CARD_AGENT.id,
      hostId: CARD_HOST_ID,
      ownerUserId: "user-2",
    });
  });

  it("opens a card agent's copy while its computer is off in a build without a pool", () => {
    const { result } = renderJump();

    act(() => result.current.openAgent(CARD_AGENT));

    expect(openedNode()).toMatchObject({
      type: "published-chat",
      chatId: CARD_AGENT.id,
      ownerUserId: "user-2",
      ownerHostId: CARD_HOST_ID,
      hostId: SESSION_HOST_ID,
    });
  });

  it.each([
    { build: "with", pool: true },
    { build: "without", pool: false },
  ])(
    "opens a card agent's chat on its reachable computer in a build $build a pool",
    ({ pool }) => {
      build.pool = pool;
      cardHostIsReachable();
      const { result } = renderJump();

      act(() => result.current.openAgent(CARD_AGENT));

      expect(openedNode()).toMatchObject({
        type: "chat",
        id: CARD_AGENT.id,
        hostId: CARD_HOST_ID,
      });
    },
  );

  it.each([
    { build: "with", pool: true },
    { build: "without", pool: false },
  ])(
    "opens a listed agent's chat naming no owner while its computer is off, in a build $build a pool",
    ({ pool }) => {
      build.pool = pool;
      const { result } = renderJump();

      act(() => result.current.openAgent(LISTED_AGENT));

      const node = openedNode();
      expect(node).toMatchObject({
        type: "chat",
        id: LISTED_AGENT.id,
        hostId: CARD_HOST_ID,
      });
      expect(node).not.toHaveProperty("ownerUserId");
    },
  );

  it("reuses the tab that was opened for that chat without an owner", () => {
    build.pool = true;
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-1", "Epic");
    tileNavigation.openTile.mockImplementation((intent, provenance) =>
      openTileWithNavigation(intent, (_epicId, _tabId, prepare) => prepare(), {
        ...MANUAL_TILE_OPEN,
        provenance,
      }),
    );
    const { result } = renderJump();
    const tiles = () =>
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      );
    // The same chat as the list's agent: its tab names no owner.
    act(() => result.current.openAgent({ ...CARD_AGENT, card: undefined }));
    expect(tiles()).toHaveLength(1);

    act(() => result.current.openAgent(CARD_AGENT));

    expect(tiles()).toHaveLength(1);
    expect(tiles()[0]).toMatchObject({
      id: CARD_AGENT.id,
      ownerUserId: "user-2",
    });
  });

  it("opens the same tile from a message row's link to a card agent that sent it", () => {
    build.pool = true;
    const { result } = renderJump();

    act(() => result.current.jumpToSender(FROM_CARD_AGENT));

    expect(openedNode()).toMatchObject({
      type: "chat",
      id: CARD_AGENT.id,
      hostId: CARD_HOST_ID,
      ownerUserId: "user-2",
    });
  });
});

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  poolEntry,
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { EFFECTIVE_HOST_POST_SESSION_CEILING_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { v4 } from "uuid";
import { chatOpenPlace } from "@/lib/chats/chat-open-tile-ref";
import {
  clearHostOlderThanDataRefusal,
  recordHostOlderThanDataRefusal,
} from "@/lib/chats/host-older-than-data-refusals";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  forgetListedSandboxStates,
  useListedSandboxStatesStore,
} from "@/stores/sandboxes/listed-sandbox-states-store";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import { CommGraphAgentDetailSurface } from "@/components/epic-canvas/comm-graph/comm-graph-agent-detail-surface";
import { useCommGraphJump } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { commGraphForeignEndAmong } from "@/lib/comm-graph/comm-graph-model";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import {
  build,
  followDirectoryInRegistry,
  hostDirectory,
  jumpSenders,
  localHost,
  resetJumpWorld,
  tileNavigation,
} from "./comm-graph-jump-world";

vi.mock("@/lib/host", async (importOriginal) => {
  const { hostDirectory } = await import("./comm-graph-jump-world");
  return {
    ...(await importOriginal<typeof import("@/lib/host")>()),
    useHostDirectory: () => hostDirectory,
  };
});

// Counted, and otherwise itself.
vi.mock("uuid", async (importOriginal) => {
  const actual = await importOriginal<typeof import("uuid")>();
  return { ...actual, v4: vi.fn(actual.v4) };
});

vi.mock("@/lib/chats/chat-open-tile-ref", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/chats/chat-open-tile-ref")>();
  return { ...actual, chatOpenPlace: vi.fn(actual.chatOpenPlace) };
});

vi.mock("@/hooks/epic/use-epic-tile-navigation", async () => {
  const { tileNavigation } = await import("./comm-graph-jump-world");
  return { useEpicTileNavigation: () => tileNavigation };
});

vi.mock(
  import("@traycer-clients/shared/host-client/host-rpc-routing"),
  async (importOriginal) => {
    const actual = await importOriginal();
    const { build } = await import("./comm-graph-jump-world");
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        build.pool
          ? actual.createHostRpcTierPlan(poolEntry)
          : actual.NO_POOL_HOST_RPC_TIER_PLAN,
    };
  },
);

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

const HELD = heldFeedOf({});

// Stable, as the compiled graph tile hands them down: a fresh callback per
// render would re-render the surface for a reason the app never has.
function ignoreClose(): void {}

interface JumpSurfaceProps {
  readonly agents: ReadonlyArray<CommGraphAgentNode>;
  readonly events: ReadonlyArray<CommGraphEvent>;
  /** The agent whose panel is open. */
  readonly agentId: string;
}

/** The hook feeding the agent detail surface, as the graph tile wires them. */
function JumpSurface(props: JumpSurfaceProps) {
  const { agents, events, agentId } = props;
  const jump = useCommGraphJump("epic-1", agents);
  const ids = new Set(agents.map((node) => node.id));
  return (
    <CommGraphAgentDetailSurface
      agentId={agentId}
      agents={agents}
      shownAgentIds={ids}
      agentNames={new Map(agents.map((node) => [node.id, node.name]))}
      events={events}
      epicId="epic-1"
      foreignEndOf={commGraphForeignEndAmong(ids)}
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

/** A task whose session is on a computer of its own, and what renders in it. */
function taskSession() {
  const { handle } = newEmptyEpicSessionForUser(
    "epic-1",
    SESSION_HOST_ID,
    "user-1",
  );
  const session = __getOpenEpicRegistryForTests().peek("epic-1");
  return {
    store: handle.store,
    wrapper: (props: { readonly children: ReactNode }) => (
      <EpicSessionContext.Provider value={session}>
        {props.children}
      </EpicSessionContext.Provider>
    ),
  };
}

/** No tab was sent to a place in its chat. */
function expectNothingSent(): void {
  expect(jumpSenders.requestTileJump).not.toHaveBeenCalled();
  expect(jumpSenders.requestJump).not.toHaveBeenCalled();
}

/** The tiles the canvas holds, over every tab. */
function canvasTiles() {
  return Object.values(useEpicCanvasStore.getState().canvasByTabId)
    .flatMap((canvas) => Object.values(canvas?.tilesByInstanceId ?? {}))
    .filter((tile) => tile !== undefined);
}

function onlyTile() {
  const tiles = canvasTiles();
  expect(tiles).toHaveLength(1);
  return tiles[0];
}

function click(name: string): void {
  act(() => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  resetJumpWorld();
});

describe("useCommGraphJump", () => {
  // The jump callbacks kept their identity when the directory moved, so the
  // compiled surface skipped the panel and the row's endpoints stayed
  // open-agent buttons after the host went offline.
  it("drops a row's open-agent links when its host goes offline", () => {
    hostDirectory.entries.set("host-a", localHost("dialable"));
    render(<JumpSurface agents={AGENTS} events={EVENTS} agentId="a" />);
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
      ...recordOf(chatId, "host-a"),
      pendingMove: true,
    };
    session.store.getState().applyChatRecords([pendingRow], null);

    render(
      <JumpSurface
        agents={AGENTS}
        events={[
          {
            ...EVENTS[0],
            originKind: "gui_message",
            originChatId: chatId,
            originRefId: "message-1",
          },
        ]}
        agentId="a"
      />,
    );
    const tabsBefore = useEpicCanvasStore.getState().openTabOrder;
    click("Open Reviewer and scroll to this message");

    expect(tileNavigation.openTileReportingPlacement).toHaveBeenCalledTimes(1);
    expect(canvasTiles()).toEqual([]);
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual(tabsBefore);
    expectNothingSent();
  });
});

/** The task's record of a chat on `hostId`. */
function recordOf(chatId: string, hostId: string): CompatibleChatRecordSummary {
  return {
    chatId,
    ownerUserId: "user-1",
    originHostId: hostId,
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
    pendingMove: false,
    ownerEpoch: 0,
  };
}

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

/** The graph's jumps in a task on `SESSION_HOST_ID`. */
function renderJumpOver(agents: ReadonlyArray<CommGraphAgentNode>) {
  return renderHook(() => useCommGraphJump("epic-1", agents), {
    wrapper: taskSession().wrapper,
  });
}

function openedNode() {
  expect(tileNavigation.openTileReportingPlacement).toHaveBeenCalledTimes(1);
  return tileNavigation.openTileReportingPlacement.mock.calls[0][0].node;
}

function reach(
  hostId: string,
  dialability: HostDirectoryEntry["transportDialability"],
): void {
  hostDirectory.entries.set(hostId, { ...localHost(dialability), hostId });
}

describe("what opening an agent opens", () => {
  beforeEach(() => {
    followDirectoryInRegistry();
    hostDirectory.entries.set("host-a", localHost("dialable"));
  });

  function renderJump() {
    return renderJumpOver([...AGENTS, CARD_AGENT, LISTED_AGENT]);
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
      reach(CARD_HOST_ID, "dialable");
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

const MOVED_ID = "moved-chat";
const MESSAGE_HOST_ID = "host-a";
const AGENT_HOST_ID = "host-b";

/** A chat that has moved off the computer its messages came from. */
const MOVED_LISTED: CommGraphAgentNode = {
  ...agent(MOVED_ID, "Moved"),
  hostId: AGENT_HOST_ID,
};
const MOVED_CARD: CommGraphAgentNode = {
  ...MOVED_LISTED,
  card: { kind: "agent", ownerUserId: "user-2" },
};

/** A message of `MESSAGE_HOST_ID`, with `parts` in place of its own. */
function fromMessageHost(parts: Partial<CommGraphEvent>): CommGraphEvent {
  return { ...EVENTS[0], hostId: MESSAGE_HOST_ID, ...parts };
}

/** The four ways a row sends a tab to a place in its chat. */
const WAYS = [
  {
    way: "a block's link",
    event: fromMessageHost({
      receiverAgentId: MOVED_ID,
      originKind: "gui_block",
      originChatId: MOVED_ID,
      originRefId: "block-1",
    }),
    place: "block",
    landing: " and scroll to this message",
  },
  {
    way: "a delivered message's link",
    event: fromMessageHost({
      receiverAgentId: MOVED_ID,
      originKind: "gui_message",
      originChatId: MOVED_ID,
      originRefId: "message-1",
    }),
    place: "message",
    landing: " and scroll to this message",
  },
  {
    way: "the sender's link",
    event: fromMessageHost({ senderAgentId: MOVED_ID }),
    place: "sent-message",
    landing: " and scroll to this message",
  },
  {
    way: "a created agent's link",
    event: fromMessageHost({
      kind: "agent_created",
      receiverAgentId: MOVED_ID,
    }),
    place: "first-message",
    landing: " and scroll to the start",
  },
] as const;

/** The panel of the moved chat, over one row, with the two other agents. */
function renderRow(moved: CommGraphAgentNode, event: CommGraphEvent) {
  const task = taskSession();
  render(
    <JumpSurface
      agents={[...AGENTS, moved]}
      events={[event]}
      agentId={MOVED_ID}
    />,
    { wrapper: task.wrapper },
  );
  return task.store;
}

/** The one tab the canvas holds, and no other, was sent to `place`. */
function expectOpenedTabSentTo(place: string): void {
  const tile = onlyTile();
  expect(jumpSenders.requestTileJump).toHaveBeenCalledExactlyOnceWith(
    tile.hostId,
    MOVED_ID,
    tile.instanceId,
    expect.objectContaining({ kind: place }),
  );
  expect(jumpSenders.requestJump).not.toHaveBeenCalled();
}

/** Any link to the moved chat, whatever it says it does. */
function movedLink() {
  return screen.queryByRole("button", { name: /^Open Moved/ });
}

describe.each(WAYS)("$way", ({ event, place, landing }) => {
  beforeEach(() => {
    followDirectoryInRegistry();
  });

  it.each([
    { known: "by its card", moved: MOVED_CARD },
    { known: "by the chat list", moved: MOVED_LISTED },
  ])(
    "goes to the agent's own computer, the message's being off, its agent known $known",
    ({ moved }) => {
      reach(MESSAGE_HOST_ID, "not-dialable");
      reach(AGENT_HOST_ID, "dialable");
      renderRow(moved, event);

      click(`Open Moved${landing}`);

      expect(onlyTile()).toMatchObject({
        type: "chat",
        hostId: AGENT_HOST_ID,
      });
      expectOpenedTabSentTo(place);
    },
  );

  it("goes to the published copy while both computers are off", () => {
    reach(MESSAGE_HOST_ID, "not-dialable");
    reach(AGENT_HOST_ID, "not-dialable");
    reach(SESSION_HOST_ID, "dialable");
    renderRow(MOVED_CARD, event);

    click(`Open Moved${landing}`);

    expect(onlyTile()).toMatchObject({
      type: "published-chat",
      hostId: SESSION_HOST_ID,
    });
    expectOpenedTabSentTo(place);
  });

  it("is no link while the agent's computer is off, though the message's is on", () => {
    build.pool = true;
    reach(MESSAGE_HOST_ID, "dialable");
    reach(AGENT_HOST_ID, "not-dialable");
    renderRow(MOVED_CARD, event);

    expect(screen.getByTestId(/^comm-graph-detail-kind-/)).toBeTruthy();
    expect(movedLink()).toBe(null);
  });
});

describe("the links of a row", () => {
  beforeEach(() => {
    followDirectoryInRegistry();
  });

  it("decides each end of a row by its own agent's computer", () => {
    reach(MESSAGE_HOST_ID, "not-dialable");
    reach(AGENT_HOST_ID, "dialable");
    renderRow(MOVED_LISTED, WAYS[1].event);
    const otherEnd = () =>
      screen.queryByRole("button", { name: /^Open Orchestrator/ });
    expect(movedLink()).not.toBe(null);
    expect(otherEnd()).toBe(null);

    act(() => {
      reach(MESSAGE_HOST_ID, "dialable");
      hostDirectory.emit();
    });

    expect(movedLink()).not.toBe(null);
    expect(otherEnd()).not.toBe(null);
  });

  it("scrolls the copy inside a listed agent's own tab, found by the copy's computer, while the chat's is off in a build without a pool", () => {
    reach(SESSION_HOST_ID, "dialable");
    const store = renderRow(MOVED_LISTED, WAYS[1].event);
    act(() => {
      store
        .getState()
        .applyChatRecords([recordOf(MOVED_ID, AGENT_HOST_ID)], null);
    });

    click("Open Moved and scroll to this message");

    expect(onlyTile()).toMatchObject({ type: "chat", hostId: AGENT_HOST_ID });
    expect(jumpSenders.requestJump).toHaveBeenCalledExactlyOnceWith(
      SESSION_HOST_ID,
      MOVED_ID,
      { kind: "message", messageId: "message-1" },
    );
    expect(jumpSenders.requestTileJump).not.toHaveBeenCalled();
  });

  it("scrolls a listed agent's chat with a published head while its computer is away, in a build with a pool", () => {
    build.pool = true;
    hostDirectory.entries.set(poolEntry.hostId, poolEntry);
    const store = renderRow(MOVED_LISTED, WAYS[1].event);
    expect(movedLink()).toBe(null);
    act(() => {
      store
        .getState()
        .applyChatRecords([recordOf(MOVED_ID, AGENT_HOST_ID)], null);
      store.setState({
        chatRecordHeads: {
          [chatRecordKey("user-1", AGENT_HOST_ID, MOVED_ID)]: {
            headSha256: "a".repeat(64),
            throughRecordSeq: 3,
            publishedAt: 1_000,
          },
        },
      });
    });

    click("Open Moved and scroll to this message");

    expect(onlyTile()).toMatchObject({ type: "chat", hostId: AGENT_HOST_ID });
    expectOpenedTabSentTo("message");
  });

  it("only opens an agent whose record names no computer", () => {
    reach(SESSION_HOST_ID, "dialable");
    renderRow({ ...MOVED_LISTED, hostId: null }, WAYS[1].event);

    click("Open Moved");

    expect(onlyTile()).toMatchObject({ type: "chat", id: MOVED_ID });
    expectNothingSent();
  });
});

describe("a chat and its fork on one computer", () => {
  beforeEach(() => {
    followDirectoryInRegistry();
  });

  it.each([
    { order: "the chat first", first: "live" },
    { order: "the fork first", first: "fork" },
  ] as const)(
    "sends each tile it opened to its own place, clicked $order",
    ({ first }) => {
      reach(SESSION_HOST_ID, "dialable");
      const chats = {
        live: {
          moved: { ...MOVED_CARD, hostId: SESSION_HOST_ID },
          event: WAYS[1].event,
        },
        // Another owner's chat of the same id, on a computer that is off.
        fork: {
          moved: {
            ...MOVED_CARD,
            hostId: AGENT_HOST_ID,
            card: { kind: "agent", ownerUserId: "user-3" },
          } satisfies CommGraphAgentNode,
          event: WAYS[0].event,
        },
      };
      const surface = (chat: (typeof chats)["live" | "fork"]) => (
        <JumpSurface
          agents={[...AGENTS, chat.moved]}
          events={[chat.event]}
          agentId={MOVED_ID}
        />
      );
      const link = "Open Moved and scroll to this message";
      const second = first === "live" ? "fork" : "live";

      const view = render(surface(chats[first]), {
        wrapper: taskSession().wrapper,
      });
      click(link);
      view.rerender(surface(chats[second]));
      click(link);

      const tiles = canvasTiles();
      const liveTile = tiles.find((tile) => tile.type === "chat");
      const copyTile = tiles.find((tile) => tile.type === "published-chat");
      if (liveTile === undefined || copyTile === undefined) {
        throw new Error("expected a live tile and a copy");
      }
      expect([liveTile.hostId, copyTile.hostId]).toEqual([
        SESSION_HOST_ID,
        SESSION_HOST_ID,
      ]);
      const sent = jumpSenders.requestTileJump.mock.calls;
      expect(sent).toHaveLength(2);
      expect(sent).toContainEqual([
        SESSION_HOST_ID,
        MOVED_ID,
        liveTile.instanceId,
        { kind: "message", messageId: "message-1" },
      ]);
      expect(sent).toContainEqual([
        SESSION_HOST_ID,
        MOVED_ID,
        copyTile.instanceId,
        { kind: "block", blockId: "block-1" },
      ]);
    },
  );
});

const SCROLL_LINK = "Open Moved and scroll to this message";

function scrollLink() {
  return screen.queryByRole("button", { name: SCROLL_LINK });
}

/** The pool's build, with the pool in reach. */
function reachPool(): void {
  build.pool = true;
  hostDirectory.entries.set(poolEntry.hostId, poolEntry);
}

/** A published copy of the moved chat, as the task's record heads name it. */
function headOf(hostId: string) {
  return {
    [chatRecordKey("user-1", hostId, MOVED_ID)]: {
      headSha256: "a".repeat(64),
      throughRecordSeq: 3,
      publishedAt: 1_000,
    },
  };
}

/** Makes the moved chat's computer a sandbox listed in `state`. */
function listSandbox(state: "awake" | "suspended"): void {
  hostDirectory.entries.set(AGENT_HOST_ID, {
    ...remoteEntry(AGENT_HOST_ID, sandboxFacts(null)),
    // Nothing to dial, so only the copy could be read.
    websocketUrl: null,
  });
  onTestFinished(() => forgetListedSandboxStates());
  act(() => {
    useListedSandboxStatesStore.setState({
      byHostId: { [AGENT_HOST_ID]: state },
    });
  });
}

/** The moved chat's row, its record held by the task, on `hostId`. */
function renderRecordedRow(hostId: string) {
  const store = renderRow({ ...MOVED_LISTED, hostId }, WAYS[1].event);
  act(() => {
    store.getState().applyChatRecords([recordOf(MOVED_ID, hostId)], null);
  });
  return store;
}

describe("a link follows the route with nothing else moving", () => {
  beforeEach(() => {
    followDirectoryInRegistry();
  });

  it("comes with the chat's published head, and goes with it", () => {
    reachPool();
    const store = renderRecordedRow(AGENT_HOST_ID);
    expect(scrollLink()).toBe(null);

    act(() => store.setState({ chatRecordHeads: headOf(AGENT_HOST_ID) }));
    expect(scrollLink()).not.toBe(null);

    act(() => store.setState({ chatRecordHeads: {} }));
    expect(scrollLink()).toBe(null);
  });

  it("comes when the session's computer sets the chat aside, and goes when it takes it back", () => {
    reachPool();
    const store = renderRecordedRow(SESSION_HOST_ID);
    expect(scrollLink()).toBe(null);

    act(() => store.setState({ evictedChatIds: new Set([MOVED_ID]) }));
    expect(scrollLink()).not.toBe(null);

    act(() => store.setState({ evictedChatIds: new Set() }));
    expect(scrollLink()).toBe(null);
  });

  it("comes when the owner's computer is found dead, and goes when it is ready again", () => {
    reachPool();
    reach(AGENT_HOST_ID, "not-dialable");
    const authority = mountTestSelectionAuthority({
      hosts: [fleetHost(AGENT_HOST_ID, "remote")],
      readyComputers: [AGENT_HOST_ID],
      pool: "ready",
    });
    renderRow(MOVED_CARD, WAYS[1].event);
    expect(scrollLink()).toBe(null);

    act(() => {
      authority.loseSession(AGENT_HOST_ID);
      authority.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    });
    expect(scrollLink()).not.toBe(null);

    act(() => {
      authority.connectComputer(AGENT_HOST_ID);
    });
    expect(scrollLink()).toBe(null);
  });

  it("comes when the owner's sandbox is listed asleep, and goes when it is awake", () => {
    reachPool();
    listSandbox("awake");
    renderRow(MOVED_CARD, WAYS[1].event);
    expect(scrollLink()).toBe(null);

    listSandbox("suspended");
    expect(scrollLink()).not.toBe(null);

    listSandbox("awake");
    expect(scrollLink()).toBe(null);
  });

  it("goes when its sandbox wakes, first looked at while another chat there had been seen awake", () => {
    reachPool();
    listSandbox("awake");
    const { result } = renderJumpOver([
      MOVED_CARD,
      { ...LISTED_AGENT, hostId: AGENT_HOST_ID },
    ]);
    const other = fromMessageHost({ senderAgentId: LISTED_AGENT.id });
    expect(result.current.canJumpToSender(other)).toBe(false);

    listSandbox("suspended");
    expect(result.current.canJump(WAYS[1].event)).toBe(true);

    listSandbox("awake");
    expect(result.current.canJump(WAYS[1].event)).toBe(false);
  });

  it("goes while the owner's computer refuses the task's store, and comes back", () => {
    reach(AGENT_HOST_ID, "dialable");
    const refusal = { hostId: AGENT_HOST_ID, epicId: "epic-1" };
    onTestFinished(() => clearHostOlderThanDataRefusal(refusal));
    renderRow(MOVED_CARD, WAYS[1].event);
    expect(scrollLink()).not.toBe(null);

    act(() =>
      recordHostOlderThanDataRefusal({
        ...refusal,
        hostVersion: "2.0.0",
        now: Date.now(),
      }),
    );
    expect(scrollLink()).toBe(null);

    act(() => clearHostOlderThanDataRefusal(refusal));
    expect(scrollLink()).not.toBe(null);
  });
});

describe("a click", () => {
  beforeEach(() => {
    followDirectoryInRegistry();
  });

  it("decides the route anew, though nobody was told of a change", () => {
    reach(AGENT_HOST_ID, "dialable");
    renderRow(MOVED_CARD, WAYS[1].event);
    reach(AGENT_HOST_ID, "not-dialable");

    click(SCROLL_LINK);

    expect(onlyTile()).toMatchObject({ type: "published-chat" });
    expectNothingSent();
  });

  it("sends the tab to its place when the copy's computer came in reach, though nobody was told", () => {
    reach(AGENT_HOST_ID, "dialable");
    renderRow(MOVED_CARD, WAYS[1].event);
    reach(AGENT_HOST_ID, "not-dialable");
    reach(SESSION_HOST_ID, "dialable");

    click(SCROLL_LINK);

    expect(onlyTile()).toMatchObject({ type: "published-chat" });
    expectOpenedTabSentTo("message");
  });

  it("sends nothing when the computer the chat is read from went out of reach, though nobody was told", () => {
    reachPool();
    const store = renderRecordedRow(AGENT_HOST_ID);
    act(() => store.setState({ chatRecordHeads: headOf(AGENT_HOST_ID) }));
    hostDirectory.entries.delete(poolEntry.hostId);

    click(SCROLL_LINK);

    expect(onlyTile()).toMatchObject({ type: "chat", hostId: AGENT_HOST_ID });
    expectNothingSent();
  });
});

/** `count` messages from the first agent to the moved chat, each with a place. */
function manyRows(count: number): ReadonlyArray<CommGraphEvent> {
  return Array.from({ length: count }, (_unused, index) => ({
    ...WAYS[1].event,
    id: index + 1,
    timestamp: index + 1,
  }));
}

describe("what looking at the links costs", () => {
  beforeEach(() => {
    followDirectoryInRegistry();
    reach(MESSAGE_HOST_ID, "dialable");
    reach(AGENT_HOST_ID, "dialable");
  });

  const AGENTS_WITH_MOVED = [...AGENTS, MOVED_CARD];
  const panel = (rows: number) => (
    <JumpSurface
      agents={AGENTS_WITH_MOVED}
      events={manyRows(rows)}
      agentId={MOVED_ID}
    />
  );

  it("makes no id until a link is clicked", () => {
    vi.mocked(v4).mockClear();

    const view = render(panel(30), { wrapper: taskSession().wrapper });
    view.rerender(panel(31));

    expect(screen.getAllByRole("button", { name: SCROLL_LINK })).toHaveLength(
      31,
    );
    expect(v4).not.toHaveBeenCalled();

    act(() => {
      fireEvent.click(screen.getAllByRole("button", { name: SCROLL_LINK })[0]);
    });
    expect(v4).toHaveBeenCalled();
  });

  it("decides each agent's route once for all its rows", () => {
    vi.mocked(chatOpenPlace).mockClear();
    const asked = () => vi.mocked(chatOpenPlace).mock.calls.length;

    const view = render(panel(30), { wrapper: taskSession().wrapper });

    // Each of the two agents is decided, then read once more as the hook
    // begins to listen.
    expect(asked()).toBeLessThanOrEqual(4);
    const onceMounted = asked();

    view.rerender(panel(60));

    expect(screen.getAllByRole("button", { name: SCROLL_LINK })).toHaveLength(
      60,
    );
    expect(asked()).toBe(onceMounted);
  });

  it("keeps the same answers through a change that alters none", () => {
    const task = taskSession();
    const { result } = renderHook(
      () => useCommGraphJump("epic-1", AGENTS_WITH_MOVED),
      { wrapper: task.wrapper },
    );
    const { canJump, canOpenAgentForEvent } = result.current;
    expect(canJump(WAYS[1].event)).toBe(true);
    expect(canOpenAgentForEvent(WAYS[1].event, "receiver")).toBe(true);

    act(() => {
      task.store
        .getState()
        .applyChatRecords([recordOf("unrelated", AGENT_HOST_ID)], null);
    });

    expect(result.current.canJump).toBe(canJump);
    expect(result.current.canOpenAgentForEvent).toBe(canOpenAgentForEvent);
  });

  describe("over many agents whose links were looked at", () => {
    /** Twenty chats the task holds a record of on each of the two computers. */
    const MANY = [MESSAGE_HOST_ID, AGENT_HOST_ID].flatMap((hostId) =>
      Array.from({ length: 20 }, (_unused, index) => ({
        ...agent(`${hostId}-chat-${index}`, "Planner"),
        hostId,
      })),
    );
    const RECORDS = MANY.map(({ id, hostId }) => recordOf(id, hostId));

    function lookAtMany() {
      const { store, wrapper } = taskSession();
      act(() => store.getState().applyChatRecords(RECORDS, null));
      const { result } = renderHook(() => useCommGraphJump("epic-1", MANY), {
        wrapper,
      });
      for (const { id } of MANY) {
        result.current.canJump(
          fromMessageHost({
            receiverAgentId: id,
            originKind: "gui_message",
            originChatId: id,
            originRefId: "message-1",
          }),
        );
      }
      expect(chatOpenPlace).toHaveBeenCalled();
      vi.mocked(chatOpenPlace).mockClear();
      return store;
    }

    it("decides none again for a chat it was not asked of", () => {
      reachPool();
      const store = lookAtMany();

      const unrelated = recordOf(MOVED_ID, AGENT_HOST_ID);
      act(() => {
        store.getState().applyChatRecords([...RECORDS, unrelated], null);
      });
      act(() => store.setState({ chatRecordHeads: headOf(AGENT_HOST_ID) }));
      act(() => store.setState({ evictedChatIds: new Set([MOVED_ID]) }));

      expect(chatOpenPlace).not.toHaveBeenCalled();
    });

    it("decides only the one whose record changed", () => {
      const store = lookAtMany();

      const [first, ...others] = RECORDS;
      const renamed = { ...first, title: "Renamed", revision: 2 };
      act(() => store.getState().applyChatRecords([renamed, ...others], null));

      expect(chatOpenPlace).toHaveBeenCalledTimes(1);
    });

    it("decides only the agents of the computer whose state changed", () => {
      reachPool();
      listSandbox("awake");
      lookAtMany();

      listSandbox("suspended");

      const decided = vi
        .mocked(chatOpenPlace)
        .mock.calls.map(([input]) => input.ownerHostId);
      expect(decided).toEqual(Array.from({ length: 20 }, () => AGENT_HOST_ID));
    });
  });
});

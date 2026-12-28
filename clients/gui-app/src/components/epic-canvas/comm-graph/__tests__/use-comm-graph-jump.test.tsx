import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import { CommGraphAgentDetailSurface } from "@/components/epic-canvas/comm-graph/comm-graph-agent-detail-surface";
import { useCommGraphJump } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { newEmptyEpicSessionForUser } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { commGraphForeignEndAmong } from "@/lib/comm-graph/comm-graph-model";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { queryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  build,
  followDirectoryInRegistry,
  hostDirectory,
  jumpSenders,
  localHost,
  resetJumpWorld,
  tileNavigation,
} from "./comm-graph-jump-world";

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
      canJump={jump.canJump}
      onJump={jump.jump}
      canJumpToSender={jump.canJumpToSender}
      onJumpToSender={jump.jumpToSender}
      canJumpToCreated={jump.canJumpToCreated}
      onJumpToCreated={jump.jumpToCreated}
      openerOf={jump.openerOf}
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
  it("keeps a row's open-agent links when its host goes offline", () => {
    followDirectoryInRegistry();
    hostDirectory.entries.set("host-a", localHost("dialable"));
    render(<JumpSurface agents={AGENTS} events={EVENTS} agentId="a" />);

    act(() => {
      hostDirectory.entries.set("host-a", localHost("not-dialable"));
      hostDirectory.emit();
    });

    expect(screen.getByRole("button", { name: "Open Reviewer" })).toBeTruthy();
  });

  it("looks each row's agents up, however many rows are drawn", () => {
    let reads = 0;
    const counted: CommGraphAgentNode = {
      ...agent("counted", "Bystander"),
      get id() {
        reads += 1;
        return "counted";
      },
    };
    // First, so that a search of the list for any other agent reads it.
    const listed = () => [counted, ...AGENTS];
    const readsOnRedraw = (rows: number): number => {
      const events = Array.from({ length: rows }, (_, index) => ({
        ...EVENTS[0],
        id: index + 1,
      }));
      const view = render(
        <JumpSurface agents={listed()} events={events} agentId="a" />,
      );
      reads = 0;
      view.rerender(
        <JumpSurface agents={listed()} events={events} agentId="a" />,
      );
      const read = reads;
      expect(
        screen.getAllByRole("button", { name: "Open Reviewer" }),
      ).toHaveLength(rows);
      view.unmount();
      return read;
    };

    const once = readsOnRedraw(1);

    expect(once).toBeGreaterThan(0);
    expect(readsOnRedraw(50)).toBe(once);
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
const LISTED_HOST_ID = "host-listed";

/** An agent of the chat list, on a computer of its own. */
const LISTED_AGENT: CommGraphAgentNode = {
  ...agent("listed-chat", "Planner"),
  hostId: LISTED_HOST_ID,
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

describe("an agent whose public id only the cloud's list states", () => {
  const listKey = cloudChatListQueryKey({
    hostId: "host-a",
    viewerUserId: "user-1",
    taskId: "epic-1",
  });
  const auth = useAuthStore.getState();

  beforeEach(() => {
    followDirectoryInRegistry();
    hostDirectory.entries.set("host-a", localHost("dialable"));
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "U" },
    });
    queryClient.setQueryData(listKey, {
      chats: [
        {
          ...cloudRowOwnedBy({
            taskId: "epic-1",
            chatId: "b",
            ownerHostId: "host-a",
            ownerUserId: "user-1",
            isOwnedByViewer: true,
          }),
          publicId: "agt-reviewer",
        },
      ],
    });
  });

  afterEach(() => {
    queryClient.removeQueries({ queryKey: listKey });
    useAuthStore.setState(auth, true);
  });

  it.each([
    { tab: "another chat's of the same id", publicId: "agt-fork", tabs: 2 },
    { tab: "its own", publicId: "agt-reviewer", tabs: 1 },
  ])("opens beside or on $tab", ({ publicId, tabs }) => {
    const task = taskSession();
    task.store.getState().applyChatRecords([recordOf("b", "host-a")], null);
    const { result } = renderHook(() => useCommGraphJump("epic-1", AGENTS), {
      wrapper: task.wrapper,
    });
    const open = {
      id: "b",
      publicId,
      instanceId: "open-tab",
      type: "chat" as const,
      name: "Open",
      hostId: "host-a",
    };
    act(() => {
      tileNavigation.openTileReportingPlacement(
        tileIntent(open, { epicId: "epic-1" }, "explicit", "direct_ui"),
        "user",
      );
    });

    act(() => result.current.openerOf("b")?.());

    expect(canvasTiles()).toHaveLength(tabs);
    expect(
      tileNavigation.openTileReportingPlacement.mock.lastCall?.[0].node,
    ).toMatchObject({ id: "b", publicId: "agt-reviewer" });
  });
});

describe("what opening an agent opens", () => {
  beforeEach(() => {
    followDirectoryInRegistry();
    hostDirectory.entries.set("host-a", localHost("dialable"));
  });

  it.each([
    { build: "with", pool: true },
    { build: "without", pool: false },
  ])(
    "opens a listed agent's chat naming no owner while its computer is off, in a build $build a pool",
    ({ pool }) => {
      build.pool = pool;
      const { result } = renderJumpOver([...AGENTS, LISTED_AGENT]);

      act(() => result.current.openerOf(LISTED_AGENT.id)?.());

      const node = openedNode();
      expect(node).toMatchObject({
        type: "chat",
        id: LISTED_AGENT.id,
        hostId: LISTED_HOST_ID,
      });
      expect(node).not.toHaveProperty("ownerUserId");
    },
  );
});

const MOVED_ID = "moved-chat";
const MESSAGE_HOST_ID = "host-a";
const AGENT_HOST_ID = "host-b";

/** A chat that has moved off the computer its messages came from. */
const MOVED_LISTED: CommGraphAgentNode = {
  ...agent(MOVED_ID, "Moved"),
  hostId: AGENT_HOST_ID,
};
/** The same chat where the task holds no record of it. */
const MOVED_CARD: CommGraphAgentNode = {
  ...MOVED_LISTED,
  card: { kind: "agent" },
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

const SCROLL_LINK = "Open Moved and scroll to this message";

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

describe.each(WAYS)("$way", ({ event, place, landing }) => {
  beforeEach(() => {
    followDirectoryInRegistry();
  });

  it("goes to the agent's own computer, the message's being off", () => {
    reach(MESSAGE_HOST_ID, "not-dialable");
    reach(AGENT_HOST_ID, "dialable");
    renderRow(MOVED_LISTED, event);

    click(`Open Moved${landing}`);

    expect(onlyTile()).toMatchObject({ type: "chat", hostId: AGENT_HOST_ID });
    expectOpenedTabSentTo(place);
  });

  it("is no link for an agent known only by its card, whose name stays", () => {
    reach(AGENT_HOST_ID, "dialable");
    renderRow(MOVED_CARD, event);

    const panel = screen.getByTestId("comm-graph-agent-panel");
    const row = within(panel).getByTestId(/^comm-graph-detail-row-/u);
    expect(within(row).getByText("Moved")).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: /Moved/u })).toBeNull();
    expect(
      within(panel).queryByTestId("comm-graph-agent-panel-open"),
    ).toBeNull();
    // The other end has a record, so the row still links to it.
    expect(
      within(row).getByRole("button", {
        name: /^Open (Orchestrator|Reviewer)/u,
      }),
    ).toBeTruthy();
  });
});

describe("an agent the task holds a record of", () => {
  beforeEach(() => {
    followDirectoryInRegistry();
  });

  it.each([
    { build: "with", pool: true },
    { build: "without", pool: false },
  ])(
    "opens in its own tab, sent to its place, while its computer is off, in a build $build a pool",
    ({ pool }) => {
      build.pool = pool;
      const store = renderRow(MOVED_LISTED, WAYS[1].event);
      act(() => {
        store
          .getState()
          .applyChatRecords([recordOf(MOVED_ID, AGENT_HOST_ID)], null);
      });

      click(SCROLL_LINK);

      expect(onlyTile()).toMatchObject({ type: "chat", hostId: AGENT_HOST_ID });
      expectOpenedTabSentTo("message");
    },
  );

  it("opens on the task's computer when its record names none", () => {
    renderRow({ ...MOVED_LISTED, hostId: null }, WAYS[1].event);

    click(SCROLL_LINK);

    expect(onlyTile()).toMatchObject({ type: "chat", hostId: SESSION_HOST_ID });
    expectOpenedTabSentTo("message");
  });
});

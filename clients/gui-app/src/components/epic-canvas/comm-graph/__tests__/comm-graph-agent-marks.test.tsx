/**
 * The chat marks on the communication graph: a chat agent's node and its
 * detail panel header wear the bot's saved mascot, the thread mark or the
 * worker mark, and a peer-task stand-in keeps its caption. The detail panel's
 * words name the chat by its kind. The task, its stores and the mark deciders are the real
 * ones; only the hover card (which reads sandbox and host queries) and the
 * host reachability probe are stubbed.
 */
/** What the node last gave its hover card. */
const hoverCard = vi.hoisted(
  (): {
    given: {
      readonly hostId: string | null;
      readonly ownerKind: string | null;
    } | null;
  } => ({ given: null }),
);

vi.mock("@/components/epic-canvas/sidebar/agent-hover-tooltip", () => ({
  AgentHoverTooltip: (props: {
    readonly trigger: ReactElement;
    readonly hostId: string | null;
    readonly ownerKind: string | null;
  }) => {
    hoverCard.given = { hostId: props.hostId, ownerKind: props.ownerKind };
    return props.trigger;
  },
}));
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useHostReachability: () => ({ status: "reachable" }),
}));

import type { ReactElement, ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReactFlowProvider, type NodeProps } from "@xyflow/react";
import {
  COMM_GRAPH_AGENT_NODE_TYPE,
  CommGraphAgentNodeView,
  type CommGraphAgentFlowNode,
  type CommGraphLocalAgentNodeData,
  type CommGraphPeerTaskNodeData,
} from "@/components/epic-canvas/comm-graph/comm-graph-agent-node";
import { CommGraphAgentDetailPanel } from "@/components/epic-canvas/comm-graph/comm-graph-agent-detail-panel";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BOT_ID,
  BOT_MARK,
  expectSavedLook,
  markCounts,
  mascotMarkup,
  MARK_HOST_ID,
  NO_MARK,
  THREAD_ID,
  THREAD_MARK,
  warmMarkTask,
  WORKER_ID,
  WORKER_MARK,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { MarkTask } from "@/components/task-bots/__tests__/mark-task";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import {
  commGraphForeignEndAmong,
  type CommGraphAgentNode,
} from "@/lib/comm-graph/comm-graph-model";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";

const EPIC_ID = "epic-graph-marks";
/** A chat the task holds no record of. */
const CARD_ID = "chat-known-by-card";

/** What an agent with no record wears, by the kind its card states. */
const CARD_MARKS = [
  {
    cardKind: "bot",
    wears: "the bot's mascot",
    marks: { ...NO_MARK, mascots: [`bot-mascot-${CARD_ID}`] },
  },
  { cardKind: "thread", wears: "the thread mark", marks: THREAD_MARK },
  { cardKind: "agent", wears: "the worker mark", marks: WORKER_MARK },
  { cardKind: "unstated", wears: "no mark", marks: NO_MARK },
] as const;

/** A bot's card has no look of its own, so its id alone gives the figure. */
function expectMascotOfTheId(root: HTMLElement): void {
  const drawn = root.querySelector('svg[data-slot="bot-mascot"]')?.innerHTML;
  expect(drawn).toBe(mascotMarkup(CARD_ID, null, 14));
}

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function nodeProps(
  data: CommGraphLocalAgentNodeData | CommGraphPeerTaskNodeData,
): NodeProps<CommGraphAgentFlowNode> {
  return {
    id: data.variant === "agent" ? data.agentId : data.nodeId,
    data,
    type: COMM_GRAPH_AGENT_NODE_TYPE,
    dragging: false,
    zIndex: 0,
    selectable: false,
    deletable: false,
    selected: false,
    draggable: false,
    isConnectable: false,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
  };
}

function localData(agentId: string): CommGraphLocalAgentNodeData {
  return {
    variant: "agent",
    epicId: EPIC_ID,
    agentId,
    kind: "chat",
    name: "Agent",
    hostId: MARK_HOST_ID,
    cardKind: null,
    archived: false,
    hostStatus: "live",
    activityTier: null,
    searchMatched: false,
    searchHighlightNonce: 0,
    pulsing: false,
    onSelect: () => undefined,
  };
}

function renderNode(
  data: CommGraphLocalAgentNodeData | CommGraphPeerTaskNodeData,
): HTMLElement {
  const handle = warmMarkTask(EPIC_ID, MARK_HOST_ID);
  return render(
    <WithTestQueryClient>
      <MarkTask handle={handle}>
        <ReactFlowProvider>
          <CommGraphAgentNodeView {...nodeProps(data)} />
        </ReactFlowProvider>
      </MarkTask>
    </WithTestQueryClient>,
  ).container;
}

describe("a graph node of a chat agent", () => {
  it("wears the bot's saved mascot for a bot", () => {
    const root = renderNode(localData(BOT_ID));

    expect(markCounts(root)).toEqual(BOT_MARK);
    expectSavedLook(root, 14);
  });

  it("wears the thread mark for a thread", () => {
    expect(markCounts(renderNode(localData(THREAD_ID)))).toEqual(THREAD_MARK);
  });

  it("wears the worker mark for a worker at rest", () => {
    expect(markCounts(renderNode(localData(WORKER_ID)))).toEqual(WORKER_MARK);
  });

  it.each(CARD_MARKS)(
    "wears $wears for a chat with no record and a card kind of $cardKind",
    ({ cardKind, marks }) => {
      const root = renderNode({ ...localData(CARD_ID), cardKind });

      expect(markCounts(root)).toEqual(marks);
      if (cardKind === "bot") expectMascotOfTheId(root);
    },
  );

  it("gives its hover card the computer it was drawn with, with no record", () => {
    renderNode({ ...localData(CARD_ID), hostId: "host-card" });

    expect(hoverCard.given).toEqual({
      hostId: "host-card",
      ownerKind: null,
    });
  });

  it("leaves the peer-task stand-in with its caption and no mark", () => {
    const root = renderNode({
      variant: "peer-task",
      nodeId: "foreign-agent",
      peerEpicId: "epic-peer-123456789",
      name: "Task epic-pee",
      searchMatched: false,
      searchHighlightNonce: 0,
      pulsing: false,
    });

    expect(markCounts(root)).toEqual(NO_MARK);
    expect(root.textContent).toContain("Other task");
  });
});

function agent(id: string): CommGraphAgentNode {
  return {
    id,
    kind: "chat",
    name: "Agent",
    hostId: MARK_HOST_ID,
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 1,
  };
}

/** The detail panel of `subject`, with nothing to list. */
function panelElement(subject: CommGraphAgentNode): ReactElement {
  const none = (): boolean => false;
  const nothing = (): void => undefined;
  return (
    <CommGraphAgentDetailPanel
      agent={subject}
      epicId={EPIC_ID}
      agentNames={new Map()}
      foreignEndOf={commGraphForeignEndAmong(new Set())}
      held={heldFeedOf({})}
      events={[]}
      initialHistoryCaughtUp
      canOpenAgentForEvent={none}
      canJump={none}
      onJump={nothing}
      canJumpToSender={none}
      onJumpToSender={nothing}
      canJumpToCreated={none}
      onJumpToCreated={nothing}
      onOpenAgentId={nothing}
      onOpenAgent={nothing}
      onClose={nothing}
    />
  );
}

function renderPanel(subject: CommGraphAgentNode): HTMLElement {
  const handle = warmMarkTask(EPIC_ID, MARK_HOST_ID);
  function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return (
      <WithTestQueryClient>
        <TooltipProvider>
          <MarkTask handle={handle}>{props.children}</MarkTask>
        </TooltipProvider>
      </WithTestQueryClient>
    );
  }
  return render(panelElement(subject), { wrapper: Wrapper }).container;
}

describe("the detail panel header of a chat agent", () => {
  it("wears the bot's saved mascot for a bot", () => {
    const root = renderPanel(agent(BOT_ID));

    expect(markCounts(root)).toEqual(BOT_MARK);
    expectSavedLook(root, 14);
  });

  it("wears the thread mark for a thread", () => {
    expect(markCounts(renderPanel(agent(THREAD_ID)))).toEqual(THREAD_MARK);
  });

  it("wears the worker mark for a worker at rest", () => {
    expect(markCounts(renderPanel(agent(WORKER_ID)))).toEqual(WORKER_MARK);
  });

  it.each(CARD_MARKS)(
    "wears $wears for a chat with no record and a card kind of $cardKind",
    ({ cardKind, marks }) => {
      const root = renderPanel({
        ...agent(CARD_ID),
        card: {
          kind: cardKind === "unstated" ? null : cardKind,
          ownerUserId: "user-1",
        },
      });

      expect(markCounts(root)).toEqual(marks);
      if (cardKind === "bot") expectMascotOfTheId(root);
    },
  );
});

describe("a card agent beside another owner's bot of the same id", () => {
  const WORKER_CARD = { kind: "agent", ownerUserId: "user-1" } as const;

  /**
   * The cloud's list of the task's chats, cached with that bot on the card's
   * computer, and how often its rows have been read.
   */
  function cloudListWithTheBot() {
    let reads = 0;
    const rows = new Proxy(
      [
        {
          ...cloudRowOwnedBy({
            taskId: EPIC_ID,
            chatId: CARD_ID,
            ownerUserId: "user-2",
            isOwnedByViewer: false,
            ownerHostId: MARK_HOST_ID,
          }),
          chatKind: "bot",
        },
      ],
      {
        get: (target, key, receiver) => {
          reads += 1;
          const value: unknown = Reflect.get(target, key, receiver);
          return value;
        },
      },
    );
    const client = new QueryClient();
    client.setQueryData(
      cloudChatListQueryKey({
        hostId: MARK_HOST_ID,
        viewerUserId: "",
        taskId: EPIC_ID,
      }),
      { chats: rows },
    );
    reads = 0;
    return { client, reads: () => reads };
  }

  function renderBeside(client: QueryClient, surface: ReactElement) {
    const handle = warmMarkTask(EPIC_ID, MARK_HOST_ID);
    const { container } = render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <MarkTask handle={handle}>{surface}</MarkTask>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    return { handle, container };
  }

  const node = () => (
    <ReactFlowProvider>
      <CommGraphAgentNodeView
        {...nodeProps({ ...localData(CARD_ID), cardKind: "agent" })}
      />
    </ReactFlowProvider>
  );

  it("wears the worker mark on its node", () => {
    const { container } = renderBeside(cloudListWithTheBot().client, node());

    expect(markCounts(container)).toEqual(WORKER_MARK);
  });

  it("wears the worker mark in the panel's header, which offers to open a worker", () => {
    const { container } = renderBeside(
      cloudListWithTheBot().client,
      panelElement({ ...agent(CARD_ID), card: WORKER_CARD }),
    );

    expect(markCounts(container)).toEqual(WORKER_MARK);
    expect(screen.getByRole("button", { name: "Open worker" })).toBeTruthy();
  });

  it("never reads that list for its node, through a rename of another chat", () => {
    const list = cloudListWithTheBot();
    const { handle } = renderBeside(list.client, node());

    act(() => {
      handle.store.setState(({ chats }) => ({
        chats: {
          allIds: chats.allIds,
          byId: {
            ...chats.byId,
            [WORKER_ID]: { ...chats.byId[WORKER_ID], title: "Renamed" },
          },
        },
      }));
    });

    expect(list.reads()).toBe(0);
  });
});

describe("the detail panel's words name the chat by its kind", () => {
  it.each([
    [BOT_ID, "bot"],
    [THREAD_ID, "thread"],
    [WORKER_ID, "worker"],
    ["chat-the-task-does-not-hold", "agent"],
  ])("for %s: a %s", (chatId, noun) => {
    renderPanel(agent(chatId));

    const open = screen.getByRole("button", { name: `Open ${noun}` });
    expect(tooltipTextNear(open)).toBe(`Open ${noun}`);
    expect(screen.getByTestId("comm-graph-agent-panel-empty").textContent).toBe(
      `No captured activity for this ${noun} yet. The graph records messages between agents and broker notices.`,
    );
  });
});

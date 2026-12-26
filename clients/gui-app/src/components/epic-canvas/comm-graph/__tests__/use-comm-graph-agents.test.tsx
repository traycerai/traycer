const hostDirectoryMock = vi.hoisted(() => ({
  findById: (hostId: string) => ({
    hostId,
    label: hostId,
    kind: "remote" as const,
    websocketUrl: `wss://${hostId}.example/stream`,
    version: "1.0.0",
    transportDialability: "dialable" as const,
  }),
  onChange: () => ({ dispose: () => undefined }),
}));

vi.mock("@/lib/host", () => ({
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
  useHostDirectory: () => hostDirectoryMock,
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

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-a",
  useDerivedEffectiveHostId: () => "host-a",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  useCommGraphAgents,
  useCommGraphKnownAgents,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import {
  useCommGraphPictureRows,
  useCommGraphTimelineProjection,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-timeline";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { commGraphCursorForEvent } from "@/lib/comm-graph/comm-graph-timeline";
import { useAgentsOfChatList } from "@/components/epic-canvas/comm-graph/__tests__/use-agents-of-chat-list";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import type { StretchChat } from "@/lib/comm-graph/held-stretch";
import {
  commGraphMessageOf,
  heldChatsOf,
  heldFeedOf,
  stretchCardOf,
} from "@/lib/comm-graph/__tests__/held-feed-fixture";
import { TestEpicSessionWrapper } from "@/components/epic-canvas/__tests__/test-epic-session";
import {
  createEpicSessionTestHarness,
  type EpicHarnessSeed,
} from "@/components/epic-canvas/__tests__/test-epic-session-harness";
import { createAppQueryClient } from "@/lib/query-client";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const EPIC_ID = "epic-comm-graph-agents";
const ORCHESTRATOR_CHAT_ID = "chat-orchestrator";
const BARE_CHAT_ID = "chat-bare";
const WORKER_CHAT_ID = "chat-worker";
const HOST_A = "host-a";

const harness = createEpicSessionTestHarness(EPIC_ID);

const SEED: EpicHarnessSeed = {
  title: "Epic",
  artifactRecords: [],
  chats: [
    {
      ...listedChatRecord({
        chatId: WORKER_CHAT_ID,
        title: "Worker",
        parentChatId: ORCHESTRATOR_CHAT_ID,
        ownerUserId: "user-1",
        originHostId: HOST_A,
        docResident: true,
      }),
      chatKind: "agent",
    },
    listedChatRecord({
      chatId: ORCHESTRATOR_CHAT_ID,
      title: "Orchestrator",
      parentChatId: null,
      ownerUserId: "user-1",
      originHostId: HOST_A,
      docResident: true,
    }),
    listedChatRecord({
      chatId: BARE_CHAT_ID,
      title: "Fresh",
      parentChatId: null,
      ownerUserId: "user-1",
      originHostId: HOST_A,
      docResident: true,
    }),
  ],
};

function wrapper(props: { readonly children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <TestEpicSessionWrapper epicId={EPIC_ID}>
        {props.children}
      </TestEpicSessionWrapper>
    </QueryClientProvider>
  );
}

let queryClient = createAppQueryClient();

beforeEach(() => {
  queryClient = createAppQueryClient();
  harness.install(SEED, "owner");
});

afterEach(() => {
  harness.teardown();
  cleanup();
});

/** Says what a chat the session holds is, as a later record of it would. */
function setChatKind(chatId: string, chatKind: "agent" | "thread"): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the session did not open");
  handle.store.setState((state) => ({
    chats: {
      ...state.chats,
      byId: {
        ...state.chats.byId,
        [chatId]: { ...state.chats.byId[chatId], chatKind },
      },
    },
  }));
}

/**
 * The office draws a harness logo on every desk and names the model on hover,
 * so both have to reach the canvas as facts about the AGENT. A chat's
 * persisted run settings are flattened into that one shape here.
 */
describe("useCommGraphKnownAgents harness and model", () => {
  it("leaves both unresolved for a chat with no run settings", async () => {
    const { result } = renderHook(() => useAgentsOfChatList(false), {
      wrapper,
    });

    // The worker has no node while no message names it.
    await waitFor(() => {
      expect(result.current.nodes.length).toBe(2);
    });
    const bare = result.current.nodes.find((node) => node.id === BARE_CHAT_ID);
    // Not guessed at from a default: a chat that has never been configured has
    // no harness, and the floor draws no logo rather than the wrong one.
    expect(bare?.harnessId).toBeNull();
    expect(bare?.model).toBeNull();
  });
});

/** Retitles a chat the session holds, as a later record of it would. */
function renameChat(chatId: string, title: string): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the session did not open");
  handle.store.setState((state) => ({
    chats: {
      ...state.chats,
      byId: {
        ...state.chats.byId,
        [chatId]: { ...state.chats.byId[chatId], title },
      },
    },
  }));
}

/** A held feed with a message from the orchestrator to each seeded chat. */
const NAMING_SEEDED: Pick<CommGraphHeldFeed, "chatOf" | "endOf" | "events"> = {
  ...heldChatsOf(EPIC_ID, [], () => null),
  events: [WORKER_CHAT_ID, BARE_CHAT_ID].map((receiverAgentId, index) =>
    commGraphMessageOf({
      id: index + 1,
      senderAgentId: ORCHESTRATOR_CHAT_ID,
      receiverAgentId,
    }),
  ),
};

describe("useCommGraphKnownAgents workers", () => {
  it("names as workers the chats whose record says so, and no other", async () => {
    const { result, rerender } = await renderKnownAgents(NAMING_SEEDED);

    await waitFor(() => {
      expect(result.current.nodes.length).toBe(3);
    });
    const workers = result.current.namedOnlyIds;
    expect([...workers]).toEqual([WORKER_CHAT_ID]);

    rerender(NAMING_SEEDED);
    act(() => {
      renameChat(BARE_CHAT_ID, "Renamed");
    });
    await waitFor(() => {
      expect(result.current.nodes.map((node) => node.name)).toContain(
        "Renamed",
      );
    });
    expect(result.current.namedOnlyIds).toBe(workers);

    // One worker for another: as many as before.
    act(() => {
      setChatKind(WORKER_CHAT_ID, "thread");
      setChatKind(BARE_CHAT_ID, "agent");
    });
    await waitFor(() => {
      expect([...result.current.namedOnlyIds]).toEqual([BARE_CHAT_ID]);
    });
  });
});

/** A card of a chat in this task, on the listed chats' computer. */
function cardIn(chatId: string, kind: "agent" | "bot" | "thread" | null) {
  return stretchCardOf({ chatId, taskId: EPIC_ID, kind, title: "Carded" });
}

/** A held feed with one message from each of `entries` to the orchestrator. */
function heldNaming(
  entries: ReadonlyArray<StretchChat>,
): Pick<CommGraphHeldFeed, "chatOf" | "endOf" | "events"> {
  return {
    ...heldChatsOf(EPIC_ID, entries, () => null),
    events: entries.map((entry, index) =>
      commGraphMessageOf({
        id: index + 1,
        senderAgentId: entry.chatId,
        receiverAgentId: ORCHESTRATOR_CHAT_ID,
      }),
    ),
  };
}

async function renderKnownAgents(
  held: Pick<CommGraphHeldFeed, "chatOf" | "endOf" | "events">,
) {
  const rendered = renderHook(
    (feed: Pick<CommGraphHeldFeed, "chatOf" | "endOf" | "events">) =>
      useCommGraphKnownAgents(useCommGraphAgents(), feed, {
        placedEvents: feed.events,
        readsModels: false,
      }),
    { wrapper, initialProps: held },
  );
  await waitFor(() => {
    expect(rendered.result.current.nodes.map((node) => node.name)).toContain(
      "Orchestrator",
    );
  });
  return rendered;
}

describe("useCommGraphKnownAgents", () => {
  it.each([
    ["one order", ["b", "c", "a"]],
    ["the other", ["a", "c", "b"]],
  ])(
    "orders agents by creation, then id, with the messages in %s",
    async (_order, senders) => {
      const createdAt = new Map([
        ["a", 2],
        ["b", 2],
        ["c", 1],
      ]);
      const { result } = await renderKnownAgents(
        heldNaming(
          senders.map((chatId) =>
            stretchCardOf({
              chatId,
              taskId: EPIC_ID,
              createdAt: createdAt.get(chatId),
            }),
          ),
        ),
      );

      expect(
        result.current.nodes
          .filter((node) => node.card !== undefined)
          .map((node) => node.id),
      ).toEqual(["c", "a", "b"]);
    },
  );

  it("keeps the list's record over a card of the same chat", async () => {
    const { result } = await renderKnownAgents(
      heldNaming([cardIn(BARE_CHAT_ID, null)]),
    );

    expect(
      result.current.nodes
        .filter((node) => node.id === BARE_CHAT_ID)
        .map((node) => node.name),
    ).toEqual(["Fresh"]);
  });

  it("shows only while a message names it: every agent known by its card, a bot too, and of the listed ones the workers", async () => {
    const { result } = await renderKnownAgents(
      heldNaming([
        cardIn("card-bot", "bot"),
        cardIn("card-worker", "agent"),
        cardIn(BARE_CHAT_ID, null),
        cardIn(WORKER_CHAT_ID, "agent"),
      ]),
    );

    expect([...result.current.namedOnlyIds].sort()).toEqual([
      "card-bot",
      "card-worker",
      WORKER_CHAT_ID,
    ]);
  });

  it("gives the same agents back while other messages bring the same cards", async () => {
    const card = cardIn("card-bot", "bot");
    const held = heldNaming([card]);
    const { result, rerender } = await renderKnownAgents(held);
    const { nodes, namedOnlyIds } = result.current;

    rerender({
      ...heldNaming([card]),
      events: [
        ...held.events,
        commGraphMessageOf({
          id: 2,
          senderAgentId: card.chatId,
          receiverAgentId: ORCHESTRATOR_CHAT_ID,
        }),
      ],
    });

    expect(result.current.nodes).toBe(nodes);
    expect(result.current.namedOnlyIds).toBe(namedOnlyIds);
  });

  it("takes a card that has since learned what its chat is, naming the same agents", async () => {
    const { result, rerender } = await renderKnownAgents(
      heldNaming([cardIn("card-chat", null)]),
    );

    const { namedOnlyIds } = result.current;

    rerender(heldNaming([cardIn("card-chat", "agent")]));

    expect(
      result.current.nodes.find((node) => node.id === "card-chat")?.card?.kind,
    ).toBe("agent");
    expect(result.current.namedOnlyIds).toBe(namedOnlyIds);
  });

  // Neither end of the first message is told, and its entries name no task.
  const UNDECIDED = commGraphMessageOf({
    id: 1,
    senderAgentId: "card-chat",
    receiverAgentId: "far-away",
    peerEpicId: "epic-peer",
  });
  const NAMING_THE_CARD = commGraphMessageOf({
    id: 2,
    senderAgentId: "card-chat",
    receiverAgentId: ORCHESTRATOR_CHAT_ID,
  });

  it.each([
    {
      where: "in the picture",
      placedEvents: [UNDECIDED, NAMING_THE_CARD],
      foreign: "receiver",
    },
    {
      where: "held outside the picture",
      placedEvents: [UNDECIDED],
      foreign: null,
    },
  ])(
    "settles an untold end by a card agent that another message $where names",
    async ({ placedEvents, foreign }) => {
      const held = {
        ...heldChatsOf(EPIC_ID, [cardIn("card-chat", null)], () => null),
        events: [UNDECIDED, NAMING_THE_CARD],
      };
      const { result } = renderHook(
        () =>
          useCommGraphKnownAgents(useCommGraphAgents(), held, {
            placedEvents,
            readsModels: false,
          }),
        { wrapper },
      );
      await waitFor(() => {
        expect(result.current.nodes.map((node) => node.id)).toContain(
          "card-chat",
        );
      });

      expect(result.current.foreignEndOf(UNDECIDED)).toBe(foreign);
    },
  );

  it("puts a card's thread under the bot of the listed thread it is under", async () => {
    const { result } = await renderKnownAgents(
      heldNaming([
        stretchCardOf({
          chatId: "card-thread",
          taskId: EPIC_ID,
          kind: "thread",
          parentChatId: BARE_CHAT_ID,
        }),
      ]),
    );
    const parentOfCard = () =>
      result.current.nodes.find((node) => node.id === "card-thread")?.parentId;
    expect(parentOfCard()).toBe(BARE_CHAT_ID);

    act(() => {
      setThreadOf(BARE_CHAT_ID, ORCHESTRATOR_CHAT_ID);
    });

    await waitFor(() => {
      expect(parentOfCard()).toBe(ORCHESTRATOR_CHAT_ID);
    });
  });
});

/** Makes a chat the session holds a thread of `botId`. */
function setThreadOf(chatId: string, botId: string): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the session did not open");
  handle.store.setState((state) => ({
    chats: {
      ...state.chats,
      byId: {
        ...state.chats.byId,
        [chatId]: { ...state.chats.byId[chatId], threadOf: botId },
      },
    },
  }));
}

/** The agents and the picture of them, composed as the tile composes them. */
function useTilePicture(held: CommGraphHeldFeed) {
  const rows = useCommGraphPictureRows(held);
  const known = useCommGraphKnownAgents(useCommGraphAgents(), held, {
    placedEvents: rows.placedEvents,
    readsModels: false,
  });
  const projection = useCommGraphTimelineProjection(EPIC_ID, held, rows, {
    nodes: known.placeableNodes,
    namedOnlyIds: known.namedOnlyIds,
    foreignEndOf: known.foreignEndOf,
  });
  return { rows, known, projection };
}

describe("the picture of a long feed", () => {
  const CARD_ID = "card-chat";

  /** A message to another task, of which neither end is told. */
  function across(id: number): CommGraphEvent {
    return commGraphMessageOf({
      id,
      senderAgentId: CARD_ID,
      receiverAgentId: "far-away",
      peerEpicId: "epic-peer",
    });
  }
  const OLDEST = across(1);
  const AT_POSITION = across(5_000);
  // More than a picture is drawn from, so it starts after the oldest of these.
  const HELD_WITHOUT_OLDEST = [
    ...Array.from({ length: 2_200 }, (_unused, index) =>
      commGraphMessageOf({
        id: index + 2,
        senderAgentId: "stranger",
        receiverAgentId: "other-stranger",
      }),
    ),
    AT_POSITION,
  ];

  /**
   * The picture paused on `AT_POSITION`, over `events`, the sender's card
   * being on the messages of `carded` alone.
   */
  async function pictureOver(
    events: ReadonlyArray<CommGraphEvent>,
    carded: ReadonlyArray<CommGraphEvent>,
  ) {
    const card = stretchCardOf({
      chatId: CARD_ID,
      taskId: EPIC_ID,
      title: "Carded",
    });
    const held = heldFeedOf({
      events,
      position: commGraphCursorForEvent(AT_POSITION),
      endOf: (event, end) => ({
        isInOtherTask: null,
        chat: end === "sender" && carded.includes(event) ? card : null,
      }),
    });
    const { result, unmount } = renderHook(() => useTilePicture(held), {
      wrapper,
    });
    await waitFor(() => {
      expect(result.current.projection.placedAgents.length).toBeGreaterThan(1);
    });
    const picture = {
      placed: result.current.projection.placedAgents
        .map((agent) => agent.id)
        .sort(),
      visible: [...result.current.projection.visibleAgentIds].sort(),
      carded: result.current.known.nodes.find((node) => node.id === CARD_ID),
      drawn: result.current.rows.drawnEvents,
    };
    unmount();
    return picture;
  }

  it("shows and places the same agents once an older message brings a card", async () => {
    const without = await pictureOver(HELD_WITHOUT_OLDEST, [OLDEST]);
    const withOlder = await pictureOver(
      [OLDEST, ...HELD_WITHOUT_OLDEST],
      [OLDEST],
    );

    // The position has not moved, and the older message is before its Start.
    expect(withOlder.drawn).toEqual(without.drawn);
    expect(withOlder.drawn).not.toContain(OLDEST);
    expect(withOlder.placed).toEqual(without.placed);
    expect(withOlder.visible).toEqual(without.visible);
    expect(without.placed).not.toContain(CARD_ID);
    expect(withOlder.carded?.name).toBe("Carded");
  });

  it("places an agent whose card is on a message of the picture, older ones held or not", async () => {
    const without = await pictureOver(HELD_WITHOUT_OLDEST, [AT_POSITION]);
    const withOlder = await pictureOver(
      [OLDEST, ...HELD_WITHOUT_OLDEST],
      [OLDEST, AT_POSITION],
    );

    expect(without.placed).toContain(CARD_ID);
    expect(without.visible).toContain(CARD_ID);
    expect(withOlder.placed).toEqual(without.placed);
    expect(withOlder.visible).toEqual(without.visible);
  });
});

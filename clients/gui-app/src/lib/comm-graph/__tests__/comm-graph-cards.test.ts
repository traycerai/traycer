import { describe, expect, it } from "vitest";
import {
  commGraphCardAgents,
  commGraphForeignEnds,
  commGraphLocalCards,
} from "@/lib/comm-graph/comm-graph-cards";
import {
  commGraphAgentAt,
  type CommGraphEnd,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import type { StretchChat } from "@/lib/comm-graph/held-stretch";
import {
  commGraphMessageOf,
  heldChatsOf,
  stretchCardOf,
} from "@/lib/comm-graph/__tests__/held-feed-fixture";

const TASK = "epic-own";
const PEER = "epic-peer";

/** A message between `a` and `b` of which one is in the task `PEER`. */
const CROSS = commGraphMessageOf({ id: 1, peerEpicId: PEER });

/** An `endOf` that tells what `told` says of each end, and holds no entry. */
function toldEnds(
  sender: boolean | null,
  receiver: boolean | null,
): CommGraphHeldFeed["endOf"] {
  return (_event, end) => ({
    isInOtherTask: end === "sender" ? sender : receiver,
    chat: null,
  });
}

/**
 * The `endOf` and `chatOf` of a feed holding `entries`, one to an id, whose
 * messages do not say which end is in another task.
 */
function untoldEnds(
  entries: ReadonlyArray<StretchChat>,
): Pick<CommGraphHeldFeed, "chatOf" | "endOf"> {
  const held = heldChatsOf(TASK, entries, () => null);
  return {
    ...held,
    endOf: (event, end) => ({
      isInOtherTask: event.peerEpicId === null ? false : null,
      chat:
        entries.find(
          (entry) => entry.chatId === commGraphAgentAt(event, end),
        ) ?? null,
    }),
  };
}

function card(chatId: string, taskId: string): StretchChat {
  return stretchCardOf({ chatId, taskId });
}

function unknown(chatId: string, taskId: string | null): StretchChat {
  return { result: "unknown", chatId, taskId, named: true };
}

describe("commGraphForeignEnds", () => {
  it.each<{
    readonly sender: boolean | null;
    readonly receiver: boolean | null;
    readonly foreign: CommGraphEnd;
  }>([
    { sender: true, receiver: false, foreign: "sender" },
    { sender: false, receiver: true, foreign: "receiver" },
    { sender: true, receiver: null, foreign: "sender" },
    { sender: null, receiver: true, foreign: "receiver" },
    { sender: false, receiver: null, foreign: "receiver" },
    { sender: null, receiver: false, foreign: "sender" },
  ])(
    "takes the $foreign from a message telling sender $sender, receiver $receiver",
    ({ sender, receiver, foreign }) => {
      const foreignEndOf = commGraphForeignEnds(
        toldEnds(sender, receiver),
        new Set(),
      );

      expect(foreignEndOf(CROSS)).toBe(foreign);
    },
  );

  it("believes a told end over a listed agent with the same id", () => {
    const foreignEndOf = commGraphForeignEnds(
      toldEnds(true, false),
      new Set(["a"]),
    );

    expect(foreignEndOf(CROSS)).toBe("sender");
  });

  it.each<{
    readonly what: string;
    readonly entry: StretchChat;
    readonly foreign: CommGraphEnd;
  }>([
    {
      what: "the sender's card is of the other task",
      entry: card("a", PEER),
      foreign: "sender",
    },
    {
      what: "the sender's card is of this task",
      entry: card("a", TASK),
      foreign: "receiver",
    },
    {
      what: "the receiver is unknown, of the other task",
      entry: unknown("b", PEER),
      foreign: "receiver",
    },
    {
      what: "the receiver is unknown, of this task",
      entry: unknown("b", TASK),
      foreign: "sender",
    },
  ])("reads the end off the entry where $what", ({ entry, foreign }) => {
    const foreignEndOf = commGraphForeignEnds(
      untoldEnds([entry]).endOf,
      new Set(),
    );

    expect(foreignEndOf(CROSS)).toBe(foreign);
  });

  it.each<{
    readonly what: string;
    readonly entries: ReadonlyArray<StretchChat>;
    readonly listed: ReadonlyArray<string>;
    readonly foreign: CommGraphEnd | null;
  }>([
    {
      what: "the sender alone is listed",
      entries: [],
      listed: ["a"],
      foreign: "receiver",
    },
    {
      what: "the receiver alone is listed",
      entries: [unknown("a", null)],
      listed: ["b"],
      foreign: "sender",
    },
    { what: "neither end is listed", entries: [], listed: [], foreign: null },
    {
      what: "both ends are listed",
      entries: [],
      listed: ["a", "b"],
      foreign: null,
    },
    {
      what: "both entries are of one task and one end is listed",
      entries: [card("a", TASK), card("b", TASK)],
      listed: ["a"],
      foreign: "receiver",
    },
  ])(
    "goes by the chat list where nothing tells and $what",
    ({ entries, listed, foreign }) => {
      const foreignEndOf = commGraphForeignEnds(
        untoldEnds(entries).endOf,
        new Set(listed),
      );

      expect(foreignEndOf(CROSS)).toBe(foreign);
    },
  );

  it("believes a told end over the entries' tasks, though the sender is local by id", () => {
    const foreignEndOf = commGraphForeignEnds(
      (_event, end) =>
        end === "sender"
          ? { isInOtherTask: true, chat: null }
          : { isInOtherTask: null, chat: card("b", PEER) },
      new Set(["a"]),
    );

    expect(foreignEndOf(CROSS)).toBe("sender");
  });

  it("finds no foreign end on a message that names no other task", () => {
    const foreignEndOf = commGraphForeignEnds(
      toldEnds(true, false),
      new Set(["a"]),
    );

    expect(foreignEndOf(commGraphMessageOf({ id: 2 }))).toBeNull();
  });
});

/** What the app holds records of. */
interface Recorded {
  readonly agentIds: ReadonlySet<string>;
  /** The bot of each thread, by the thread's id. */
  readonly botIdByThreadId: ReadonlyMap<string, string>;
}

const NONE_LISTED: Recorded = {
  agentIds: new Set(),
  botIdByThreadId: new Map(),
};

/** The agents of the cards `events` name, over a feed holding `entries`. */
function cardAgents(
  entries: ReadonlyArray<StretchChat>,
  events: ReadonlyArray<CommGraphEvent>,
  listed: Recorded,
) {
  const { chatOf, endOf } = untoldEnds(entries);
  return commGraphCardAgents(
    commGraphLocalCards(events, endOf, listed.agentIds),
    chatOf,
    listed.botIdByThreadId,
  );
}

/** A message from `senderAgentId` to the listed agent `listed`. */
function toListed(id: number, senderAgentId: string): CommGraphEvent {
  return commGraphMessageOf({
    id,
    senderAgentId,
    receiverAgentId: "listed",
  });
}

describe("commGraphCardAgents", () => {
  it("makes an agent of a card at either end, and of nothing else", () => {
    const entries = [
      card("card-sender", TASK),
      card("card-receiver", TASK),
      card("listed", TASK),
      unknown("unknown", TASK),
      card("foreign", PEER),
    ];
    const events = [
      toListed(1, "card-sender"),
      commGraphMessageOf({
        id: 2,
        senderAgentId: "listed",
        receiverAgentId: "card-receiver",
      }),
      toListed(3, "unknown"),
      commGraphMessageOf({
        id: 4,
        senderAgentId: "foreign",
        receiverAgentId: "listed",
        peerEpicId: PEER,
      }),
    ];

    const agents = cardAgents(entries, events, {
      agentIds: new Set(["listed"]),
      botIdByThreadId: new Map(),
    });

    expect(agents.map(({ id }) => id).sort()).toEqual([
      "card-receiver",
      "card-sender",
    ]);
  });

  it("goes by the card's own task where the message does not say which end is where", () => {
    const events = [
      commGraphMessageOf({
        id: 1,
        senderAgentId: "here",
        receiverAgentId: "there",
        peerEpicId: PEER,
      }),
    ];

    const agents = cardAgents(
      [card("here", TASK), card("there", PEER)],
      events,
      NONE_LISTED,
    );

    expect(agents.map(({ id }) => id)).toEqual(["here"]);
  });

  it("makes one agent of a chat that many messages name", () => {
    const agents = cardAgents(
      [card("sender", TASK)],
      [toListed(1, "sender"), toListed(2, "sender")],
      NONE_LISTED,
    );

    expect(agents.map(({ id }) => id)).toEqual(["sender"]);
  });

  it("takes the agent's facts from its card", () => {
    const entries = [
      stretchCardOf({
        chatId: "worker",
        taskId: TASK,
        kind: "agent",
        title: null,
        hostId: "host-b",
        harnessId: "no-such-harness",
        archived: true,
        archivedAt: 50,
        createdAt: 1,
      }),
      stretchCardOf({
        chatId: "titled",
        taskId: TASK,
        title: "Fix the build",
        harnessId: "claude",
        createdAt: 2,
      }),
    ];

    const agents = cardAgents(
      entries,
      [toListed(1, "worker"), toListed(2, "titled")],
      NONE_LISTED,
    );

    expect(agents).toEqual([
      {
        id: "worker",
        kind: "chat",
        name: "Untitled worker",
        hostId: "host-b",
        parentId: null,
        harnessId: null,
        model: null,
        archived: true,
        archivedAt: 50,
        createdAt: 1,
        card: { kind: "agent", ownerUserId: "user-1" },
      },
      {
        id: "titled",
        kind: "chat",
        name: "Fix the build",
        hostId: "host-a",
        parentId: null,
        harnessId: "claude",
        model: null,
        archived: false,
        archivedAt: null,
        createdAt: 2,
        card: { kind: null, ownerUserId: "user-1" },
      },
    ]);
  });

  const LISTED_THREAD: Recorded = {
    agentIds: new Set(["listed", "listed-thread"]),
    botIdByThreadId: new Map([["listed-thread", "bot"]]),
  };

  function thread(chatId: string, parentChatId: string): StretchChat {
    return stretchCardOf({
      chatId,
      taskId: TASK,
      kind: "thread",
      parentChatId,
    });
  }

  it.each<{
    readonly what: string;
    readonly entries: ReadonlyArray<StretchChat>;
    readonly parentId: string;
  }>([
    {
      what: "a worker's is the chat that started it, a thread or not",
      entries: [
        stretchCardOf({
          chatId: "child",
          taskId: TASK,
          kind: "agent",
          parentChatId: "listed-thread",
        }),
      ],
      parentId: "listed-thread",
    },
    {
      what: "a thread's under a listed thread is that thread's bot",
      entries: [thread("child", "listed-thread")],
      parentId: "bot",
    },
    {
      what: "a thread's goes on through a thread known only by its card",
      entries: [
        thread("child", "card-thread"),
        thread("card-thread", "listed-thread"),
      ],
      parentId: "bot",
    },
    {
      what: "a thread's ends at the first chat above it that is no thread",
      entries: [
        thread("child", "card-thread"),
        thread("card-thread", "card-bot"),
        stretchCardOf({
          chatId: "card-bot",
          taskId: TASK,
          kind: "bot",
          parentChatId: "further-up",
        }),
      ],
      parentId: "card-bot",
    },
  ])("finds the parent: $what", ({ entries, parentId }) => {
    const agents = cardAgents(entries, [toListed(1, "child")], LISTED_THREAD);

    expect(agents.map((agent) => agent.parentId)).toEqual([parentId]);
  });

  it("goes once round two threads that name each other", () => {
    const held = untoldEnds([
      thread("child", "other"),
      thread("other", "child"),
    ]);
    const asked: string[] = [];
    // Answering only so often lets a walk that does not stop by itself end.
    const chatOf: CommGraphHeldFeed["chatOf"] = (taskId, chatId) => {
      asked.push(chatId);
      return asked.length > 10 ? null : held.chatOf(taskId, chatId);
    };

    const agents = commGraphCardAgents(
      commGraphLocalCards(
        [toListed(1, "child")],
        held.endOf,
        LISTED_THREAD.agentIds,
      ),
      chatOf,
      LISTED_THREAD.botIdByThreadId,
    );

    expect(asked).toEqual(["other", "child"]);
    expect(agents.map((agent) => agent.parentId)).toEqual(["other"]);
  });
});

describe("commGraphLocalCards", () => {
  it("never takes a card of the other task, though the message calls its end local", () => {
    const cards = commGraphLocalCards(
      [CROSS],
      (_event, end) =>
        end === "sender"
          ? { isInOtherTask: false, chat: card("a", PEER) }
          : { isInOtherTask: null, chat: null },
      new Set(),
    );

    expect([...cards.keys()]).toEqual([]);
  });
});

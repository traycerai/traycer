import { describe, expect, it } from "vitest";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import {
  assistantRowTurnKey,
  projectTranscriptRows,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/chat-events";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import {
  laidInto,
  workerChange,
} from "@/components/chat/__tests__/worker-skill-change-fixture";
import { personReactionOfRow } from "@/lib/chat/person-reaction-rows";
import { withholdPersonReactionRows } from "@/components/chat/chat-special-segment";
import { courierSkillChangesOf } from "@/components/courier/courier-skills";
import {
  courierRowsAdjacent,
  joinCourierLinesAcrossRows,
  projectCourierTranscript,
  withoutRowsLeftOut,
} from "@/components/courier/courier-transcript-projection";
import {
  skeletonEntry,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import {
  focusedIndexLeavesOut,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  agentMessage,
  assistant,
  call,
  CHAT_ID,
  completed,
  doc,
  personMessage,
  reachedSend,
  reduceChat,
  renderedRows,
  sendToPerson,
  skillCard,
  steerBlock,
  WORKER,
  type Raw,
} from "./support/focused-turn-fixtures";

interface Chat {
  readonly name: string;
  readonly messages: readonly Message[];
  readonly events: readonly ChatEvent[];
  /** When the bot's worker changed a skill. */
  readonly changedAt: readonly number[];
}

const person = (id: string, at: number): Message =>
  personMessage(id, doc(id), at);

const workerSteer = (id: string, at: number) =>
  steerBlock({
    blockId: `steer-${id}`,
    at,
    messageId: id,
    senderAgentId: WORKER,
    words: "Report",
  });

const CHATS: readonly Chat[] = [
  {
    name: "in a turn that draws, between its sends",
    messages: [
      person("m-1", 10),
      assistant(
        "t-a",
        [
          call("first", 80, {}),
          sendToPerson("a-1", 100, {}),
          call("read", 110, {}),
          sendToPerson("a-2", 120, {}),
        ],
        130,
      ),
    ],
    events: [completed("t-a", 131)],
    changedAt: [90, 115, 140],
  },
  {
    name: "in a silent turn a worker's message woke, after a turn that draws",
    messages: [
      person("m-1", 10),
      assistant("t-a", [sendToPerson("a-1", 100, {})], 105),
      agentMessage("w-1", WORKER, "Report", 200),
      assistant("t-s", [call("read", 210, {})], 220),
      person("m-2", 300),
      assistant("t-b", [sendToPerson("b-1", 310, {})], 320),
    ],
    events: [
      completed("t-a", 106),
      completed("t-s", 221),
      completed("t-b", 321),
    ],
    changedAt: [215],
  },
  {
    name: "in a silent turn the person's message started",
    messages: [
      person("m-1", 10),
      assistant("t-a", [sendToPerson("a-1", 100, {})], 105),
      person("m-2", 200),
      assistant("t-s", [call("read", 210, {})], 220),
      person("m-3", 300),
      assistant("t-b", [sendToPerson("b-1", 310, {})], 320),
    ],
    events: [
      completed("t-a", 106),
      completed("t-s", 221),
      completed("t-b", 321),
    ],
    changedAt: [215],
  },
  {
    name: "in a silent turn that is the chat's first",
    messages: [
      person("m-1", 10),
      assistant("t-s", [call("read", 210, {})], 220),
      person("m-3", 300),
      assistant("t-b", [sendToPerson("b-1", 310, {})], 320),
    ],
    events: [completed("t-s", 221), completed("t-b", 321)],
    changedAt: [215],
  },
  {
    name: "in a turn that only messaged a worker",
    messages: [
      person("m-1", 10),
      assistant("t-a", [sendToPerson("a-1", 100, {})], 105),
      person("m-2", 200),
      assistant("t-s", [reachedSend("to-worker", 210, WORKER)], 220),
    ],
    events: [completed("t-a", 106), completed("t-s", 221)],
    changedAt: [215],
  },
  {
    name: "early in a turn a worker's messages cut",
    messages: [
      person("m-1", 10),
      agentMessage("w-1", WORKER, "Report", 150),
      agentMessage("w-2", WORKER, "Report", 250),
      assistant(
        "t-a",
        [
          call("first", 80, {}),
          sendToPerson("a-1", 100, {}),
          workerSteer("w-1", 150),
          sendToPerson("a-2", 200, {}),
          workerSteer("w-2", 250),
          sendToPerson("a-3", 300, {}),
        ],
        310,
      ),
    ],
    events: [completed("t-a", 311)],
    changedAt: [90, 120, 220],
  },
];

const withSilentTurn = (rest: Pick<Chat, "messages" | "events">) => ({
  messages: [
    person("m-1", 10),
    assistant("t-a", [sendToPerson("a-1", 100, {})], 105),
    person("m-2", 200),
    assistant("t-s", [call("read", 210, {})], 220),
    ...rest.messages,
  ],
  events: [completed("t-a", 106), completed("t-s", 221), ...rest.events],
  changedAt: [102, 215, 230],
});

const MORE_CHATS: readonly Chat[] = [
  {
    name: "in the newest turn, a silent one the person's message started",
    ...withSilentTurn({ messages: [], events: [] }),
  },
  {
    name: "in a silent turn before one a worker's message woke",
    ...withSilentTurn({
      messages: [
        agentMessage("w-1", WORKER, "Report", 300),
        assistant("t-b", [sendToPerson("b-1", 310, {})], 320),
      ],
      events: [completed("t-b", 321)],
    }),
  },
  {
    name: "in silent turns beside the bot's own skill changes",
    ...withSilentTurn({
      messages: [
        agentMessage("w-1", WORKER, "Report", 300),
        assistant(
          "t-b",
          [skillCard("b-skill", 310, "save", {}), sendToPerson("b-1", 320, {})],
          330,
        ),
        agentMessage("w-2", WORKER, "Report", 400),
        assistant("t-c", [skillCard("c-skill", 410, "save", {})], 420),
        agentMessage("w-3", WORKER, "Report", 500),
        assistant("t-s-2", [call("read-2", 510, {})], 520),
      ],
      events: [
        completed("t-b", 331),
        completed("t-c", 421),
        completed("t-s-2", 521),
      ],
    }),
    changedAt: [215, 515],
  },
  {
    name: "around a message that steered a turn the bot then ended silently",
    messages: [
      person("m-1", 10),
      person("m-2", 150),
      assistant(
        "t-a",
        [
          call("first", 80, {}),
          sendToPerson("a-1", 100, {}),
          steerBlock({
            blockId: "steer-m-2",
            at: 150,
            messageId: "m-2",
            senderAgentId: null,
            words: "m-2",
          }),
          call("read", 160, {}),
        ],
        180,
      ),
    ],
    events: [completed("t-a", 181)],
    changedAt: [90, 120, 170],
  },
];

const NO_PEERS = new Map<string, string>();

const REACTION = personReactionContent({
  onMessageId: "m-t-a",
  onBlockId: "a-1",
  emoji: "\u{1F44D}",
});

const personSteer = (id: string, at: number) =>
  steerBlock({
    blockId: `steer-${id}`,
    at,
    messageId: id,
    senderAgentId: null,
    words: id,
  });

/** One turn `m-2` and `m-3` steered, each a worker's or the person's. */
const steeredTwice = (input: {
  readonly first: Raw;
  readonly last: Raw;
  readonly fromWorker: "m-2" | "m-3" | null;
}): Pick<Chat, "messages" | "events"> => {
  const message = (id: string, at: number) =>
    id === input.fromWorker
      ? agentMessage(id, WORKER, "Report", at)
      : person(id, at);
  const steer = (id: string, at: number) =>
    id === input.fromWorker ? workerSteer(id, at) : personSteer(id, at);
  return {
    messages: [
      person("m-1", 10),
      message("m-2", 150),
      message("m-3", 250),
      assistant(
        "t-a",
        [
          call("first", 80, {}),
          input.first,
          steer("m-2", 150),
          call("between", 160, {}),
          steer("m-3", 250),
          input.last,
        ],
        320,
      ),
    ],
    events: [completed("t-a", 321)],
  };
};

const STEERED_CHATS: readonly Chat[] = [
  {
    name: "between two messages that steered a turn, which then draws",
    ...steeredTwice({
      first: sendToPerson("a-1", 100, {}),
      last: sendToPerson("a-3", 300, {}),
      fromWorker: null,
    }),
    changedAt: [120, 200, 270, 310],
  },
  {
    name: "between two messages that steered a turn, silent to its end",
    ...steeredTwice({
      first: sendToPerson("a-1", 100, {}),
      last: call("last", 300, {}),
      fromWorker: null,
    }),
    changedAt: [120, 200, 270],
  },
  {
    name: "before the messages that steered a turn, silent until then",
    ...steeredTwice({
      first: call("quiet", 100, {}),
      last: sendToPerson("a-3", 300, {}),
      fromWorker: null,
    }),
    changedAt: [120, 200, 270],
  },
  {
    name: "around a worker's message and then the person's in one turn",
    ...steeredTwice({
      first: sendToPerson("a-1", 100, {}),
      last: sendToPerson("a-3", 300, {}),
      fromWorker: "m-2",
    }),
    changedAt: [120, 200, 270, 310],
  },
  {
    name: "around the person's message and then a worker's in one turn",
    ...steeredTwice({
      first: sendToPerson("a-1", 100, {}),
      last: sendToPerson("a-3", 300, {}),
      fromWorker: "m-3",
    }),
    changedAt: [120, 200, 270, 310],
  },
  {
    name: "after a message the bot took up only after more work",
    messages: [
      person("m-1", 10),
      person("m-2", 150),
      assistant(
        "t-a",
        [
          sendToPerson("a-1", 100, {}),
          sendToPerson("a-late", 170, {}),
          personSteer("m-2", 180),
          sendToPerson("a-2", 200, {}),
        ],
        210,
      ),
    ],
    events: [completed("t-a", 211)],
    changedAt: [160, 190],
  },
  {
    name: "between the person's reaction and their message in one turn",
    messages: [
      person("m-1", 10),
      personMessage("m-2", REACTION, 150),
      person("m-3", 250),
      assistant(
        "t-a",
        [
          sendToPerson("a-1", 100, {}),
          { ...personSteer("m-2", 150), content: REACTION },
          call("between", 160, {}),
          personSteer("m-3", 250),
          sendToPerson("a-3", 300, {}),
        ],
        320,
      ),
    ],
    events: [completed("t-a", 321)],
    changedAt: [120, 200, 270],
  },
];

/** A worker's message starts the chat, with a silent turn. */
const openedSilently = (
  rest: Pick<Chat, "messages" | "events">,
): Pick<Chat, "messages" | "events"> => ({
  messages: [
    agentMessage("w-1", WORKER, "Report", 10),
    assistant("t-s", [call("read", 20, {})], 30),
    ...rest.messages,
  ],
  events: [completed("t-s", 31), ...rest.events],
});

const OPENED_SILENTLY = openedSilently({
  messages: [
    person("m-1", 100),
    assistant("t-a", [sendToPerson("a-1", 110, {})], 120),
  ],
  events: [completed("t-a", 121)],
});

const FIRST_TURN_CHATS: readonly Chat[] = [
  {
    name: "in a silent first turn, before the person's first message",
    ...OPENED_SILENTLY,
    changedAt: [25, 35, 115],
  },
  {
    name: "in a silent first turn, before one that draws",
    ...openedSilently({
      messages: [
        agentMessage("w-2", WORKER, "Report", 100),
        assistant("t-a", [sendToPerson("a-1", 110, {})], 120),
      ],
      events: [completed("t-a", 121)],
    }),
    changedAt: [25, 35, 115],
  },
  {
    name: "in the first turn, silent until the person's message steered it",
    messages: [
      agentMessage("w-1", WORKER, "Report", 10),
      person("m-1", 50),
      assistant(
        "t-a",
        [
          call("read", 20, {}),
          personSteer("m-1", 50),
          sendToPerson("a-1", 60, {}),
        ],
        70,
      ),
    ],
    events: [completed("t-a", 71)],
    changedAt: [25, 55],
  },
  {
    name: "in the only turn, a silent one",
    ...openedSilently({ messages: [], events: [] }),
    changedAt: [25, 35],
  },
];

/** What the Focused view shows down the chat: each row's bubbles and lines. */
function shown(
  rows: readonly ChatMessage[],
  window: TranscriptWindow | null,
): readonly unknown[] {
  const drawn = joinCourierLinesAcrossRows(
    withoutRowsLeftOut(
      projectCourierTranscript({
        exchangePeers: NO_PEERS,
        messages: rows,
        judgingApprovalIds: new Set(),
      }),
      window,
    ),
    courierRowsAdjacent(rows, window, NO_PEERS),
  );
  return transcriptListRows({
    window,
    rendered: withholdPersonReactionRows(drawn),
    projected: rows,
    splitLongTurns: false,
    oldHistory: null,
  }).flatMap((row): readonly unknown[] => {
    if (row.kind !== "hydrated") return [];
    if (row.model.role === "user") return [row.model.id];
    return row.model.segments.map(
      (segment) =>
        courierSkillChangesOf(segment)?.map(({ version }) => version) ??
        segment.id,
    );
  });
}

/**
 * What the app holds of a chat: the rows the Focused view draws, every row its
 * index lists, or also those it does not list, from when they were made.
 */
type Held = "drawn" | "listed" | "everything";

/** The chat as the Focused index gives it, with `held` of it loaded. */
function focused(chat: Chat, held: Held) {
  const rows = projectTranscriptRows({
    messages: chat.messages,
    events: chat.events,
    activeTurnId: null,
    chatId: CHAT_ID,
  });
  const { classes, exchangeAgentIds } = focusedRowClasses(
    rows,
    chat.messages,
    chat.events,
    null,
  );
  const reduced = reduceChat(chat.messages, chat.events, null);
  const rendered = renderedRows(reduced.messages, reduced.events);
  const reactions = new Set(
    rendered
      .filter((row) => personReactionOfRow(row) !== null)
      .map((row) => row.id),
  );
  const index = rows.flatMap((row, at): RowSkeletonEntry[] => {
    const focusedClass = classes[at];
    if (focusedClass === "none") return [];
    const ids = exchangeAgentIds[at];
    return [
      {
        ...skeletonEntry(row.rowId),
        role: assistantRowTurnKey(row.rowId) === null ? "user" : "assistant",
        createdAt: row.createdAt,
        focusedClass,
        ...(reactions.has(row.rowId) ? { personReaction: true } : {}),
        ...(ids === null ? {} : { focusedExchangeAgentIds: [...ids] }),
      },
    ];
  });
  const loaded = new Set(
    index
      .filter(
        (entry) => held !== "drawn" || !focusedIndexLeavesOut(entry, NO_PEERS),
      )
      .map((entry) => entry.rowId),
  );
  return {
    rows:
      held === "everything"
        ? renderedRows(chat.messages, chat.events)
        : rendered.filter((row) => loaded.has(row.id)),
    window: {
      ...windowOf({
        rowCount: index.length,
        spans: index.flatMap(({ rowId }, ordinal) =>
          loaded.has(rowId) ? [{ fromOrdinal: ordinal, rowIds: [rowId] }] : [],
        ),
        skeleton: index,
        skeletonComplete: true,
        invalidated: false,
      }),
      focused: { ruleVersion: 1 },
    },
  };
}

describe.each([...CHATS, ...MORE_CHATS, ...STEERED_CHATS, ...FIRST_TURN_CHATS])(
  "a worker's skill change $name",
  (chat) => {
    const changes = chat.changedAt.map((at) =>
      workerChange(`skill-${String(at)}`, at),
    );

    it.each([
      { name: "every listed row loaded", held: "listed" as const },
      { name: "only the drawn rows loaded", held: "drawn" as const },
      { name: "every row held", held: "everything" as const },
    ])("stands in Focused where the whole chat has it: $name", ({ held }) => {
      const whole = laidInto(
        renderedRows(chat.messages, chat.events),
        changes,
        null,
      );
      const { rows, window } = focused(chat, held);

      expect(shown(laidInto(rows, changes, window), window)).toEqual(
        shown(whole, null),
      );
    });
  },
);

describe("a worker's skill change in a turn the Focused index does not name yet", () => {
  const changes = [workerChange("notes", 215)];
  const { rows, window } = focused(
    {
      name: "answered twice",
      messages: [
        person("m-1", 10),
        assistant("t-a", [sendToPerson("a-1", 100, {})], 105),
        person("m-2", 200),
        assistant("t-b", [sendToPerson("b-1", 210, {})], 220),
      ],
      events: [completed("t-a", 106), completed("t-b", 221)],
      changedAt: [215],
    },
    "drawn",
  );
  const newest = window.rowCount - 1;

  it("stands in the turn while it runs", () => {
    const running = rows.map((row, at): ChatMessage =>
      at === newest ? { ...row, runState: "running" } : row,
    );
    const unlisted = {
      ...window,
      rowCount: newest,
      skeleton: window.skeleton.slice(0, newest),
      spans: window.spans.slice(0, newest),
    };

    expect(shown(laidInto(running, changes, unlisted), unlisted)).toEqual([
      "m-1",
      "a-1",
      "m-2",
      "b-1",
      ["notes-215"],
    ]);
  });

  it("stands in the turn when a loaded block names it", () => {
    const partly = {
      ...window,
      skeleton: window.skeleton.slice(0, newest),
      skeletonComplete: false,
    };

    expect(shown(laidInto(rows, changes, partly), partly)).toEqual([
      "m-1",
      "a-1",
      "m-2",
      "b-1",
      ["notes-215"],
    ]);
  });
});

describe("a worker's skill change from before the first row Focused draws", () => {
  const chat: Chat = {
    name: "opened silently",
    ...OPENED_SILENTLY,
    changedAt: [25],
  };
  const changes = [workerChange("notes", 25)];

  it("does not jump to the top while the index does not name the oldest rows", () => {
    const { rows, window } = focused(
      {
        name: "opened by the person",
        messages: [
          person("m-1", 10),
          assistant("t-a", [sendToPerson("a-1", 20, {})], 30),
          agentMessage("w-1", WORKER, "Report", 40),
          assistant("t-s", [call("read", 50, {})], 60),
          person("m-2", 100),
        ],
        events: [completed("t-a", 31), completed("t-s", 61)],
        changedAt: [55],
      },
      "drawn",
    );
    const newest = rows.filter(({ id }) => id === "m-2");
    const partly = {
      ...window,
      skeleton: window.skeleton.map((entry, ordinal) =>
        ordinal < 2 ? undefined : entry,
      ),
      skeletonComplete: false,
    };

    expect(partly.skeleton.map((entry) => entry?.rowId)).toEqual([
      undefined,
      undefined,
      "w-1",
      "m-2",
    ]);
    expect(laidInto(newest, [workerChange("notes", 55)], partly)).toBe(newest);
  });

  it("comes with that row", () => {
    const { rows, window } = focused(chat, "drawn");
    const later = rows.filter(({ id }) => id !== "m-1");

    expect(laidInto(later, changes, window)).toBe(later);
  });

  it("is not drawn when it was made before the chat began", () => {
    const { rows, window } = focused(chat, "drawn");

    expect(laidInto(rows, [workerChange("notes", 5)], window)).toBe(rows);
  });
});

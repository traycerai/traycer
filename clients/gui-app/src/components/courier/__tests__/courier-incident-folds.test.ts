import { describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import {
  INCIDENT,
  incidentMessage,
} from "@/components/chat/__tests__/incident-fixtures";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import { joinIncidentsAcrossRows } from "@/components/courier/courier-incidents";
import {
  foldOutsideExchanges,
  waitingOutsideEvents,
  type DrawnIssues,
  type FoldedOutsideRows,
} from "@/components/courier/courier-outside-folds";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import type { ChatMessage } from "@/stores/composer/chat-store";

const MINUTE = 60_000;
const START = new Date(2026, 11, 25, 14, 22).getTime();

type Kind = "triggered" | "acknowledged" | "resolved" | "reopened";

/** What PagerDuty tells of incident `number`, `minute` minutes in, as message `index`. */
function told(
  index: number,
  number: number,
  kind: Kind,
  minute: number,
): ChatMessage {
  const [, ...about] = INCIDENT.facts;
  return incidentMessage(index, START + minute * MINUTE, {
    ...INCIDENT,
    title: `Incident ${String(number)}`,
    url: `https://acme.pagerduty.com/incidents/Q${String(number)}`,
    reference: `#${String(number)}`,
    facts: [`Incident ${kind}`, ...about],
  });
}

/** A turn of the bot, over at `minute`, with a message to the person that names message `about`. */
function answer(
  turn: string,
  about: number | null,
  minute: number,
): ChatMessage {
  const at = START + minute * MINUTE;
  return {
    ...makeMessageAt(0, "assistant", at),
    id: `assistant:${turn}`,
    completedAt: at,
    segments: [
      {
        ...sendTool(`${turn}-send`, `Words of ${turn}`),
        ...(about === null
          ? {}
          : { answersEvent: { messageId: `message-${String(about)}` } }),
      },
    ],
  };
}

function running(message: ChatMessage): ChatMessage {
  return { ...message, completedAt: null, runState: "running" };
}

/** A turn in which the bot sent and showed nothing. */
function quiet(turn: string, minute: number): ChatMessage {
  return { ...answer(turn, null, minute), segments: [] };
}

function owner(index: number, minute: number): ChatMessage {
  return makeMessageAt(index, "user", START + minute * MINUTE);
}

interface Seen {
  readonly before: DrawnIssues | null;
  readonly onScreen: boolean;
}

/** The list of a bot's conversation, by the steps `ChatMessages` takes. */
function drawn(
  messages: ReadonlyArray<ChatMessage>,
  { before, onScreen }: Seen,
): FoldedOutsideRows {
  const rendered = joinIncidentsAcrossRows(
    projectCourierTranscript({
      exchangePeers: NO_EXCHANGE_PEERS,
      messages,
      judgingApprovalIds: new Set(),
    }),
    () => true,
  );
  const turnEvents = outsideTurnEvents(messages);
  return foldOutsideExchanges({
    rows: transcriptListRows({
      window: null,
      rendered,
      projected: messages,
      splitLongTurns: false,
      oldHistory: null,
    }),
    turnEvents,
    waitingEvents: waitingOutsideEvents({
      messages,
      turnEvents,
      judgingApprovalIds: new Set(),
    }),
    openEvents: new Set(),
    closedEvents: new Set(),
    before,
    isOnScreen: () => onScreen,
    followsEnd: true,
  });
}

/** Each drawn row's id, a fold's with its count: closed in [], open in (). */
function shape(messages: ReadonlyArray<ChatMessage>): ReadonlyArray<string> {
  return shapeOf(drawn(messages, { before: null, onScreen: false }));
}

function shapeOf({ rows }: FoldedOutsideRows): ReadonlyArray<string> {
  return rows.map((row) => {
    if (row.kind !== "hydrated") return row.kind;
    const head = row.outsideFold?.head ?? null;
    if (head === null) return row.model.id;
    const count = String(head.count);
    return `${row.model.id} ${head.open ? `(${count})` : `[${count}]`}`;
  });
}

const TRIGGERED = told(1, 27, "triggered", 0);
const ANSWERED = answer("t1", 1, 2);
const RESOLVED = told(2, 27, "resolved", 20);
const DONE = quiet("t2", 21);

describe("the fold of an incident", () => {
  it("stays away while the incident is open, however much follows the answer", () => {
    expect(shape([TRIGGERED, ANSWERED, owner(3, 5)])).toEqual([
      "message-1",
      "assistant:t1",
      "message-3",
    ]);
  });

  it("closes over all that came for it once it is resolved", () => {
    const messages = [TRIGGERED, ANSWERED, RESOLVED, DONE];

    expect(shape(messages)).toEqual(["message-1 [1]"]);
    expect([
      ...drawn(messages, { before: null, onScreen: false }).closedOver.values(),
    ]).toEqual(["message-1", "message-1", "message-1"]);
  });

  it("closes over an incident the bot wrote nothing about", () => {
    expect(shape([TRIGGERED, quiet("t1", 1), RESOLVED, DONE])).toEqual([
      "message-1 [1]",
    ]);
  });

  it.each([
    { name: "has not begun on the news", after: [] },
    { name: "still works on it", after: [running(answer("t2", 2, 21))] },
    {
      name: "works on, having shown nothing",
      after: [running(quiet("t2", 21))],
    },
  ])("waits while the bot $name", ({ after }) => {
    const messages = [TRIGGERED, ANSWERED, RESOLVED, ...after];

    expect(shape(messages).some((row) => row.includes("["))).toBe(false);
  });

  it("waits for the turn the news came into, and holds what it did after", () => {
    const first = { ...answer("t1", 1, 2), completedAt: null };
    const second = { ...answer("t1", 2, 21), id: "assistant:t1:part:1" };

    expect(shape([TRIGGERED, first, RESOLVED, running(second)])).toHaveLength(
      4,
    );
    expect(shape([TRIGGERED, first, RESOLVED, second])).toEqual([
      "message-1 [1]",
    ]);
  });

  it("opens again as the incident is reopened, and closes as that is resolved", () => {
    const reopened = [
      TRIGGERED,
      ANSWERED,
      RESOLVED,
      DONE,
      told(3, 27, "reopened", 40),
      quiet("t3", 41),
    ];

    expect(shape(reopened)).toEqual([
      "message-1",
      "assistant:t1",
      "message-2",
      "message-3",
    ]);
    expect(
      shape([...reopened, told(4, 27, "resolved", 50), quiet("t4", 51)]),
    ).toEqual(["message-1 [1]"]);
  });

  it("goes by when a thing happened, not by when it came in", () => {
    expect(
      shape([
        TRIGGERED,
        ANSWERED,
        told(3, 27, "reopened", 40),
        RESOLVED,
        DONE,
      ]).some((row) => row.includes("[")),
    ).toBe(false);
  });

  it("holds what a turn did that names neither of the incident's messages it holds", () => {
    const work: ChatMessage = {
      ...answer("t1", null, 3),
      segments: [
        {
          id: "own-words",
          kind: "text",
          markdown: "It recovered by itself.",
          isStreaming: false,
        },
      ],
    };

    expect(shape([TRIGGERED, told(2, 27, "resolved", 2), work])).toEqual([
      "message-1 [1]",
    ]);
  });

  it("leaves out a message to the person that names no incident", () => {
    expect(shape([TRIGGERED, answer("t1", null, 2), RESOLVED, DONE])).toEqual([
      "message-1 [1]",
      "assistant:t1",
    ]);
  });

  it("closes over each finished one of a day, and over no open one", () => {
    expect(
      shape([
        TRIGGERED,
        ANSWERED,
        told(3, 28, "triggered", 3),
        answer("t3", 3, 4),
        RESOLVED,
        DONE,
      ]),
    ).toEqual(["message-1 [1]", "message-3", "assistant:t3"]);
  });

  it("opens by itself over what the reader has on the screen", () => {
    const open = drawn([TRIGGERED, ANSWERED], { before: null, onScreen: true });

    expect(
      shapeOf(
        drawn([TRIGGERED, ANSWERED, RESOLVED, DONE], {
          before: open.drawnIssues,
          onScreen: true,
        }),
      ),
    ).toEqual(["message-1 (1)", "assistant:t1", "message-2"]);
  });
});

describe("the fold of a card of many incidents", () => {
  const storm = [27, 28, 29, 30].map((number, index) =>
    told(index + 1, number, "triggered", index),
  );
  const work = answer("t1", 2, 5);

  /** `ended` of the storm's incidents resolved, the last ones first. */
  function after(ended: number): ReadonlyArray<ChatMessage> {
    const news = [30, 29, 28, 27]
      .slice(0, ended)
      .map((number, index) => told(index + 5, number, "resolved", 30 + index));
    return [...storm, work, ...news, quiet("t2", 40)];
  }

  it("waits for the last of them", () => {
    expect(shape(after(3))).toEqual([
      "message-1",
      "assistant:t1",
      "message-5",
      "message-6",
      "message-7",
    ]);
  });

  it("closes once all are resolved, over the bot's work on any, and counts them", () => {
    expect(shape(after(4))).toEqual(["message-1 [4]"]);
  });
});

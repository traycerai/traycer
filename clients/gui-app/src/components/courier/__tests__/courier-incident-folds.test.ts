import { describe, expect, it } from "vitest";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import {
  INCIDENT,
  incidentMessage,
  listedIncident,
  missedMessage,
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

/** `message`, of whose incident PagerDuty told since, waking nobody. */
function since(
  message: ChatMessage,
  resolved: boolean,
  minute: number,
): ChatMessage {
  const external = message.externalMessage;
  if (external?.event === undefined) throw new Error("not an incident");
  const state = { resolved, at: START + minute * MINUTE };
  return {
    ...message,
    externalMessage: { ...external, event: { ...external.event, state } },
  };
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

/** How `messages` are drawn once the person has written after them, but for those words. */
function shape(messages: ReadonlyArray<ChatMessage>): ReadonlyArray<string> {
  return shapeOf(
    drawn([...messages, owner(99, 99)], { before: null, onScreen: false }),
  ).slice(0, -1);
}

/** Each drawn row's id, a fold's with its count: closed in [], open in (). */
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

/** A turn that wrote into a service outside, naming no message. */
const POSTED: ChatMessage = {
  ...answer("t1", null, 3),
  segments: [
    {
      ...sendTool("post", ""),
      toolName: "traycer_post",
      agentMessageSend: null,
      connectorPost: {
        sendId: "post",
        provider: "slack",
        place: { id: "C-eng", name: "#eng", kind: "public" },
        thread: null,
        status: "posted",
        cause: null,
        reason: null,
        dismissed: false,
        text: "It recovered by itself.",
        files: [],
        url: null,
      },
    },
  ],
};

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
      ...drawn([...messages, owner(3, 30)], {
        before: null,
        onScreen: false,
      }).closedOver.values(),
    ]).toEqual(["message-1", "message-1", "message-1"]);
  });

  it("waits for something newer, so the bot's last answer is never folded away or moved", () => {
    const messages = [
      TRIGGERED,
      ANSWERED,
      told(3, 28, "triggered", 3),
      answer("t3", 3, 4),
      RESOLVED,
      answer("t2", 2, 21),
    ];

    expect(shapeOf(drawn(messages, { before: null, onScreen: false }))).toEqual(
      messages.map(({ id }) => id),
    );
    expect(shape(messages)).toEqual([
      "message-1 [1]",
      "message-3",
      "assistant:t3",
    ]);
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
    const news = told(2, 27, "resolved", 2);

    // Drawn, so that a row of its own would stand under the fold.
    expect(shape([POSTED])).toEqual(["assistant:t1"]);
    expect(shape([TRIGGERED, news, POSTED])).toEqual(["message-1 [1]"]);
  });

  it("holds what the bot did for it after word that PagerDuty's events had ended", () => {
    const ended: ChatMessage = {
      ...makeMessageAt(9, "user", START),
      externalMessage: {
        sender: { displayName: null, provider: "pagerduty" },
        replyable: false,
        late: false,
        note: { kind: "events_ended", reason: "access_ended", at: START },
      },
    };

    expect(shape([ended, since(TRIGGERED, true, 20), POSTED])).toEqual([
      "message-9",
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

  it("closes once PagerDuty tells that it is resolved, though that woke nobody", () => {
    const resolved = since(TRIGGERED, true, 20);

    expect(shape([resolved, ANSWERED])).toEqual(["message-1 [1]"]);
    expect(shape([resolved, running(ANSWERED)])).toHaveLength(2);
    expect(
      shapeOf(drawn([resolved, ANSWERED], { before: null, onScreen: false })),
    ).toEqual(["message-1", "assistant:t1"]);
  });

  it("opens again once PagerDuty tells that it is reopened, though that woke nobody", () => {
    const reopened = since(RESOLVED, false, 40);

    expect(shape([TRIGGERED, ANSWERED, reopened, DONE])).toEqual([
      "message-1",
      "assistant:t1",
      "message-2",
    ]);
  });

  it("goes by a message that is newer than what was told without one", () => {
    expect(
      shape([
        since(TRIGGERED, true, 20),
        ANSWERED,
        told(3, 27, "reopened", 40),
        quiet("t3", 41),
      ]),
    ).toEqual(["message-1", "assistant:t1", "message-3"]);
  });

  it("opens by itself over what the reader has on the screen", () => {
    const open = drawn([TRIGGERED, ANSWERED], { before: null, onScreen: true });

    expect(
      shapeOf(
        drawn(
          [TRIGGERED, ANSWERED, RESOLVED, DONE, told(3, 28, "triggered", 30)],
          { before: open.drawnIssues, onScreen: true },
        ),
      ),
    ).toEqual(["message-1 (1)", "assistant:t1", "message-2", "message-3"]);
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

  it("waits for something newer", () => {
    expect(shapeOf(drawn(after(4), { before: null, onScreen: false }))[0]).toBe(
      "message-1",
    );
  });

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

  it("closes once the last of them is told to be resolved without a message", () => {
    const [first, ...others] = after(3);

    expect(shape([since(first, true, 35), ...others])).toEqual([
      "message-1 [4]",
    ]);
  });
});

describe("the fold of missed incidents", () => {
  const BEGAN = START - 90 * MINUTE;

  function missed(open: boolean): ReadonlyArray<ChatMessage> {
    const resolved = listedIncident(28, BEGAN, BEGAN + 20 * MINUTE);
    const other = listedIncident(27, BEGAN, open ? null : BEGAN + 5 * MINUTE);
    return [missedMessage(1, START, [other, resolved], 2), answer("t1", 1, 2)];
  }

  it("stays away while one of them is open", () => {
    expect(shape(missed(true))).toEqual(["message-1", "assistant:t1"]);
  });

  it("closes over them once the last one is resolved", () => {
    expect(
      shape([...missed(true), told(2, 27, "resolved", 20), quiet("t2", 21)]),
    ).toEqual(["message-1 [1]"]);
  });

  it("closes over them where all were resolved before the bot was told, and says how many", () => {
    const { rows } = drawn([...missed(false), owner(3, 30)], {
      before: null,
      onScreen: false,
    });

    expect(shape(missed(false))).toEqual(["message-1 [1]"]);
    expect(
      rows.flatMap((row) =>
        row.kind === "hydrated" ? (row.outsideFold?.head?.label ?? []) : [],
      ),
    ).toEqual(["PagerDuty · 2 incidents"]);
  });
});

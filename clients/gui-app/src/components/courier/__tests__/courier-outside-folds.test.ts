import { describe, expect, it } from "vitest";
import type { WebhookStamp } from "@traycer/protocol/environment/connector-webhooks";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { courierThreadMarks } from "@/components/courier/courier-thread-marks";
import {
  questionInput,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import {
  DAY_ONE,
  DAY_TWO,
  ENG,
  ALERTS,
  priya,
  outsideRow,
  ownerRow,
  turn,
  call,
  reply,
  words,
  post,
  posted,
  draw,
  asListed,
  shape,
  type AssistantRow,
  type ContentBlock,
  type ToolCallBlock,
  type Outside,
} from "@/components/courier/__tests__/courier-outside-folds-support";

const ONE = "Priya Shah · #eng · 1";

describe("foldOutsideExchanges: one exchange", () => {
  const messages: ReadonlyArray<Message> = [
    outsideRow(priya("ask", DAY_ONE)),
    turn("t1", DAY_ONE + 1, [words("answer", DAY_ONE + 1, "ask")]),
  ];

  it("closes a finished one into a divider over the message and the answer", () => {
    const drawn = draw(messages, [], asListed);

    expect(shape(drawn.rows)).toEqual([`ask [${ONE}]`]);
    expect([...drawn.closedOver]).toEqual([
      ["ask", "ask"],
      ["assistant:t1", "ask"],
    ]);
    expect([...drawn.hiddenRowIds]).toEqual(["assistant:t1"]);
  });

  it("names the writer alone where the service gave the place no name", () => {
    const drawn = draw(
      [outsideRow({ ...priya("ask", DAY_ONE), place: { ...ENG, name: "" } })],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual(["ask [Priya Shah · 1]"]);
  });

  it("leaves one that has not ended in full", () => {
    // Its own words are not drawn until the message has ended.
    const drawn = draw(
      [
        outsideRow({ ...priya("ask", DAY_ONE), ended: false }),
        turn("t1", DAY_ONE + 1, [posted("answer", DAY_ONE + 1, "ask")]),
      ],
      [],
      asListed,
    );

    expect(drawn.rows).toBe(drawn.listed);
    expect(shape(drawn.rows)).toEqual(["ask", "assistant:t1"]);
  });

  it("draws an opened one in full between its head and its end", () => {
    const drawn = draw(messages, ["ask"], asListed);

    expect(shape(drawn.rows)).toEqual([`ask (${ONE})`, "assistant:t1 end"]);
    expect(drawn.closedOver.size).toBe(0);
    expect(drawn.hiddenRowIds.size).toBe(0);
  });
});

describe("foldOutsideExchanges: a shared divider", () => {
  const first = priya("first", DAY_ONE);
  const second = priya("second", DAY_ONE + 10);
  const firstTurn = turn("t1", DAY_ONE + 1, [
    words("a1", DAY_ONE + 1, "first"),
  ]);
  const secondTurn = (at: number): AssistantRow =>
    turn("t2", at + 1, [words("a2", at + 1, "second")]);

  it("stands for two finished ones of one writer and place on one day", () => {
    const drawn = draw(
      [outsideRow(first), firstTurn, outsideRow(second), secondTurn(second.at)],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual(["first [Priya Shah · #eng · 2]"]);
  });

  it.each([
    {
      differs: "writer",
      later: { ...second, name: "Omar Farouk" },
      label: "Omar Farouk · #eng · 1",
    },
    {
      differs: "place",
      later: { ...second, place: ALERTS },
      label: "Priya Shah · #sentry-alerts · 1",
    },
    { differs: "day", later: { ...second, at: DAY_TWO }, label: ONE },
  ])("does not join two that differ by $differs", ({ later, label }) => {
    const drawn = draw(
      [outsideRow(first), firstTurn, outsideRow(later), secondTurn(later.at)],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([`first [${ONE}]`, `second [${label}]`]);
  });

  it("does not join an exchange that posted", () => {
    const drawn = draw(
      [
        outsideRow(first),
        firstTurn,
        outsideRow(second),
        turn("t2", second.at + 1, [posted("sent", second.at + 1, "second")]),
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([`first [${ONE}]`, `second [${ONE}]`]);
  });

  it("does not join across the owner's own message", () => {
    const drawn = draw(
      [
        outsideRow(first),
        firstTurn,
        ownerRow("mine", DAY_ONE + 5),
        outsideRow(second),
        secondTurn(second.at),
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([
      `first [${ONE}]`,
      "mine",
      `second [${ONE}]`,
    ]);
  });

  it("does not join across a row that is not loaded", () => {
    const drawn = draw(
      [outsideRow(first), firstTurn, outsideRow(second), secondTurn(second.at)],
      [],
      (rows) => {
        const at = rows.findIndex((row) => row.key === "second");
        return [
          ...rows.slice(0, at),
          {
            kind: "placeholder",
            key: "unloaded",
            ordinal: 2,
            entry: null,
            provenance: "index",
          },
          ...rows.slice(at),
        ];
      },
    );

    expect(shape(drawn.rows)).toEqual([
      `first [${ONE}]`,
      "placeholder",
      `second [${ONE}]`,
    ]);
  });
});

describe("foldOutsideExchanges: a note beside a message", () => {
  const reaction = {
    ...priya("thumbs", DAY_ONE + 10),
    note: { kind: "reaction" as const, emoji: "👍", removed: false },
  };
  const ask = [
    outsideRow(priya("ask", DAY_ONE)),
    turn("t1", DAY_ONE + 1, [words("a1", DAY_ONE + 1, "ask")]),
  ];

  it("leaves a note the bot did nothing with out of the count", () => {
    const drawn = draw([...ask, outsideRow(reaction)], [], asListed);

    expect(shape(drawn.rows)).toEqual([`ask [${ONE}]`]);
    expect([...drawn.closedOver.keys()]).toContain("thumbs");
  });

  it("counts a note the bot did something with", () => {
    const drawn = draw(
      [
        ...ask,
        outsideRow(reaction),
        turn("t2", reaction.at + 1, [words("a2", reaction.at + 1, "thumbs")]),
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual(["ask [Priya Shah · #eng · 2]"]);
  });

  it("draws bare notes alone as they were", () => {
    const drawn = draw(
      [
        outsideRow(reaction),
        outsideRow({ ...reaction, id: "again", at: reaction.at + 1 }),
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual(["thumbs", "again"]);
  });
});

describe("foldOutsideExchanges: what waits for the person", () => {
  const at = DAY_ONE + 1;
  const connectorProposal = {
    catalogueId: "github",
    reason: "Find relevant issues.",
    dismissed: false,
  };
  const webhookCall = (
    state: WebhookStamp["state"],
    over: Partial<WebhookStamp>,
  ): ToolCallBlock => ({
    ...call("webhook", at),
    webhook: {
      kind: "ask",
      bindingId: "b1",
      name: "Alerts",
      instruction: "Look into the alert.",
      receiverChatId: null,
      state,
      reason: null,
      ...over,
    },
    answersEvent: { messageId: "ask" },
  });
  const exchange = (
    block: ContentBlock,
    asked: boolean,
  ): ReadonlyArray<Message> => [
    outsideRow({
      ...priya("ask", DAY_ONE),
      place: { ...ENG, asked },
    }),
    turn("t1", at, [block]),
  ];

  it.each([
    {
      holds: "an open request",
      block: {
        ...call("open-request", at),
        request: stampOf("r1", questionInput(null, []), null),
        answersEvent: { messageId: "ask" },
      },
      asked: true,
    },
    {
      holds: "a trigger proposal nobody dismissed",
      block: {
        ...call("trigger", at),
        triggerProposal: {
          catalogueId: "sentry",
          scopeKey: "project:checkout-web",
          scopeLabel: "checkout-web",
          eventKind: "issue.created",
          filters: {},
          reason: "Watch checkout errors.",
          installSnapshot: { state: "disconnected" as const },
          dismissed: false,
        },
        answersEvent: { messageId: "ask" },
      },
      asked: true,
    },
    {
      holds: "a connector proposal nobody dismissed",
      block: {
        ...call("connector", at),
        connectorProposal,
        answersEvent: { messageId: "ask" },
      },
      asked: true,
    },
    {
      holds: "a webhook that waits for a person's Allow",
      block: webhookCall("waiting", {}),
      asked: true,
    },
    {
      holds: "a webhook that could not be added",
      block: webhookCall("failed", {}),
      asked: true,
    },
    {
      holds: "a post that is not confirmed",
      block: post("checking", at, "ask", {
        status: "checking",
        cause: null,
        dismissed: false,
      }),
      asked: true,
    },
    {
      holds: "a post that did not go out",
      block: post("failed", at, "ask", {
        status: "failed",
        cause: "no_answer",
        dismissed: false,
      }),
      asked: true,
    },
    {
      holds: "a post on a message the bot only heard",
      block: posted("unasked", at, "ask"),
      asked: false,
    },
    {
      holds: "a message to the person, on a message the bot only heard",
      block: reply("note-to-person", at, "ask"),
      asked: false,
    },
  ])("keeps an exchange with $holds in full", ({ block, asked }) => {
    const drawn = draw(exchange(block, asked), [], asListed);

    expect(shape(drawn.rows)).toEqual(["ask", "assistant:t1"]);
  });

  it.each([
    {
      holds: "a connector the bot was added to",
      block: {
        ...call("added", at),
        connectorProposal: {
          ...connectorProposal,
          channel: { state: "added" as const, name: "Reviewer", url: null },
        },
        answersEvent: { messageId: "ask" },
      },
      asked: true,
    },
    {
      holds: "a webhook the bot added",
      block: webhookCall("done", {}),
      asked: true,
    },
    {
      holds: "a webhook that waits in the chat this one was copied from",
      block: webhookCall("waiting", { forkedWithoutAnswer: true }),
      asked: true,
    },
    {
      holds: "a failed post a person closed",
      block: post("closed", at, "ask", {
        status: "failed",
        cause: "no_answer",
        dismissed: true,
      }),
      asked: true,
    },
    {
      holds: "the bot's own words, on a message the bot only heard",
      block: words("kept-to-itself", at, "ask"),
      asked: false,
    },
  ])("folds an exchange with $holds", ({ block, asked }) => {
    const drawn = draw(exchange(block, asked), [], asListed);

    expect(shape(drawn.rows)).toEqual([`ask [${ONE}]`]);
  });
});

describe("foldOutsideExchanges: a message the bot sent the person", () => {
  const at = DAY_ONE + 1;

  it("keeps an asked exchange in full beside its post", () => {
    const drawn = draw(
      [
        outsideRow(priya("ask", DAY_ONE)),
        turn("t1", at, [
          posted("sent", at, "ask"),
          reply("note-to-person", at + 1, "ask"),
        ]),
      ],
      [],
      asListed,
    );

    expect(drawn.rows).toBe(drawn.listed);
    expect(drawn.hiddenRowIds.size).toBe(0);
  });

  it("shares no divider between the alerts before and after it", () => {
    const alert = (id: string, sent: number) =>
      outsideRow({ ...priya(id, sent), place: { ...ALERTS, asked: false } });
    const drawn = draw(
      [
        alert("before", DAY_ONE),
        turn("t1", DAY_ONE + 1, [words("w1", DAY_ONE + 1, "before")]),
        alert("told", DAY_ONE + 2),
        turn("t2", DAY_ONE + 3, [reply("note", DAY_ONE + 3, "told")]),
        alert("after", DAY_ONE + 4),
        turn("t3", DAY_ONE + 5, [words("w3", DAY_ONE + 5, "after")]),
      ],
      [],
      asListed,
    );
    const label = "Priya Shah · #sentry-alerts · 1";

    expect(shape(drawn.rows)).toEqual([
      `before [${label}]`,
      "told",
      "assistant:t2",
      `after [${label}]`,
    ]);
  });

  it("counts it under the New line when it is unread", () => {
    const drawn = draw(
      [
        outsideRow({
          ...priya("heard", DAY_ONE),
          place: { ...ENG, asked: false },
        }),
        turn("t1", at, [reply("note-to-person", at, "heard")]),
      ],
      [],
      asListed,
    );

    const marks = courierThreadMarks(drawn.rows, {
      now: DAY_TWO,
      unseen: { after: DAY_ONE, upTo: DAY_TWO },
      greetedAt: null,
      group: false,
      authors: null,
      viewerUserId: null,
      ownerUserId: null,
    });

    expect({ from: marks.unreadFrom, count: marks.unreadCount }).toEqual({
      from: "assistant:t1",
      count: 1,
    });
  });
});

describe("foldOutsideExchanges: a settled question", () => {
  it("folds with the message it was asked for", () => {
    const drawn = draw(
      [
        outsideRow(priya("ask", DAY_ONE)),
        // With the owner's message in the turn, only its own stamp places it.
        ownerRow("mine", DAY_ONE + 1),
        turn("t1", DAY_ONE + 2, [
          {
            type: "interview",
            blockId: "question",
            status: "completed",
            timestamp: DAY_ONE + 2,
            toolName: "AskUserQuestion",
            title: null,
            description: null,
            questions: [],
            answers: [],
            error: null,
            metadata: null,
            outcome: "answered",
            draftAnswers: [],
            settlement: null,
            diagnostics: [],
            delivery: null,
            settlementExtensions: {},
            answersEvent: { messageId: "ask" },
          },
        ]),
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([`ask [${ONE}]`, "mine"]);
    expect([...drawn.hiddenRowIds]).toEqual(["assistant:t1"]);
  });
});

describe("foldOutsideExchanges: a turn that answered several messages", () => {
  const omar: Outside = {
    ...priya("omar-ask", DAY_ONE + 1),
    name: "Omar Farouk",
  };
  const OMAR = "Omar Farouk · #eng · 1";

  it("puts each answer under its own message", () => {
    const messages = [
      outsideRow(priya("ask", DAY_ONE)),
      outsideRow(omar),
      turn("t1", DAY_ONE + 2, [
        words("to-priya", DAY_ONE + 2, "ask"),
        words("to-omar", DAY_ONE + 3, "omar-ask"),
      ]),
    ];

    const drawn = draw(messages, ["ask", "omar-ask"], asListed);

    expect(shape(drawn.rows)).toEqual([
      `ask (${ONE})`,
      "assistant:t1#0 end",
      `omar-ask (${OMAR})`,
      "assistant:t1#1 end",
    ]);
  });

  it("gives a block that names none to the only message its turn holds", () => {
    const drawn = draw(
      [
        outsideRow(priya("ask", DAY_ONE)),
        turn("t1", DAY_ONE + 1, [posted("unnamed", DAY_ONE + 1, null)]),
      ],
      ["ask"],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([`ask (${ONE})`, "assistant:t1 end"]);
  });

  it("gives a block that names none to the earlier of two from one writer and place", () => {
    const drawn = draw(
      [
        outsideRow(priya("ask", DAY_ONE)),
        outsideRow(priya("more", DAY_ONE + 1)),
        turn("t1", DAY_ONE + 2, [
          posted("to-ask", DAY_ONE + 2, "ask"),
          posted("unnamed", DAY_ONE + 3, null),
          posted("to-more", DAY_ONE + 4, "more"),
        ]),
      ],
      ["ask"],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([
      `ask (${ONE})`,
      "assistant:t1#0",
      "assistant:t1#1 end",
      `more [${ONE}]`,
    ]);
  });

  it("leaves a block that names none out of every fold when the owner wrote too", () => {
    const drawn = draw(
      [
        outsideRow(priya("ask", DAY_ONE)),
        ownerRow("mine", DAY_ONE + 1),
        turn("t1", DAY_ONE + 2, [posted("unnamed", DAY_ONE + 2, null)]),
      ],
      [],
      asListed,
    );

    expect(shape(drawn.rows)).toEqual([`ask [${ONE}]`, "mine", "assistant:t1"]);
  });
});

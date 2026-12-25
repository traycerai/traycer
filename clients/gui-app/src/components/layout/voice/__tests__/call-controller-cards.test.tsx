import {
  CALL,
  acceptSend,
  advance,
  answerCardAction,
  appendedTexts,
  cardActions,
  dial,
  dialLive,
  disconnect,
  driver,
  okMint,
  openChat,
  phase,
  publish,
  say,
  sentMessages,
  sentTexts,
  setUpCall,
  settle,
  startTurn,
  tearDownCall,
  voiceSays,
  world,
} from "./call-controller-harness";
import {
  MIGRATION,
  MIGRATION_READING,
  answer,
  bot,
  expectSpoken,
  holdRequests,
  hear,
  picked,
  question,
  questionReading,
  quiet,
  raise,
  raiseApproval,
  raiseInterview,
  routes,
  soon,
  toolCall,
} from "./call-controller-cards-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  VoiceAnswerFetchResult,
  VoiceSessionMintFetchResult,
} from "@traycer-clients/shared/host-client/voice-sessions";
import {
  chatFileEditApprovalStateSchema,
  type ChatRequest,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { CALL_HOLD_LINE } from "@/lib/voice/call";
import {
  choiceField,
  inputRequest,
  permissionRequest,
  questionInput,
} from "@/stores/chats/__tests__/request-test-support";

beforeEach(setUpCall);
afterEach(tearDownCall);

const SENT_NOTHING: ReadonlyArray<never> = [];

describe("a question, read and settled", () => {
  it("sends an option named exactly at once, and says what was sent", async () => {
    await raise([question("r1")]);

    expect(await hear()).toBe(questionReading("r1"));
    await answer("the second one", picked(["2"], null, true));

    expect(world().answer.mock.calls).toEqual([
      [
        "user-1-token",
        "vs1",
        {
          card: {
            kind: "question",
            title: null,
            fields: [
              {
                fieldId: "field",
                label: "Question r1-field",
                details: null,
                type: "choice",
                options: [
                  { id: "1", label: "Option A", description: null },
                  { id: "2", label: "Option B", description: null },
                ],
                allowsCustomAnswer: true,
                pick: { optionIds: ["1"], text: null },
              },
            ],
            summary: null,
            candidate: null,
          },
          said: "the second one",
        },
      ],
    ]);
    expect(cardActions(bot())).toMatchObject([
      {
        kind: "requestAnswer",
        requestId: "r1",
        answers: [
          {
            fieldId: "r1-field",
            value: { optionIds: ["b"], text: null },
          },
        ],
      },
    ]);

    answerCardAction(bot(), "accepted");
    await quiet();
    expect(appendedTexts().at(-1)).toBe("Sent: Option B.");
  });

  it("reads an answer it had to work out back, and sends it only after a yes", async () => {
    await raise([question("r1")]);
    await hear();

    await answer("the later one", picked(["2"], null, false));
    expect(await hear()).toBe("Option B. Is that right?");
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    await say("yes");

    expect(cardActions(bot())).toMatchObject([
      {
        kind: "requestAnswer",
        answers: [{ value: { optionIds: ["b"], text: null } }],
      },
    ]);
    expect(world().answer).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: "free text",
      field: choiceField("f", {
        type: "text",
        options: [],
        pick: null,
      }),
      reading: "Question f. What's your answer?",
      outcome: picked([], "Ship it Friday", true),
      value: { optionIds: [], text: "Ship it Friday" },
      sent: "Sent: Ship it Friday.",
    },
    {
      name: "several of the choices",
      field: choiceField("f", { type: "multiChoice", pick: null }),
      reading:
        "Question f. The choices are: 1. Option A; 2. Option B. Which ones?",
      outcome: picked(["1", "2"], null, true),
      value: { optionIds: ["a", "b"], text: null },
      sent: "Sent: Option A, Option B.",
    },
    {
      name: "a recommended answer in words",
      field: choiceField("f", {
        type: "text",
        options: [],
        pick: { optionIds: [], text: "Friday" },
      }),
      reading: "Question f. Recommended: Friday. What's your answer?",
      outcome: picked([], "Monday", true),
      value: { optionIds: [], text: "Monday" },
      sent: "Sent: Monday.",
    },
  ])("takes $name", async ({ field, reading, outcome, value, sent }) => {
    await raise([inputRequest("r1", questionInput(null, [field]), {})]);

    expect(await hear()).toBe(reading);
    await answer("that", outcome);

    expect(cardActions(bot())).toMatchObject([
      { kind: "requestAnswer", answers: [{ fieldId: "f", value }] },
    ]);
    answerCardAction(bot(), "accepted");
    await quiet();
    expect(appendedTexts().at(-1)).toBe(sent);
  });

  it("answers an interview by the place of the option, though two share a label", async () => {
    await raiseInterview([
      { question: "Where to?", options: ["Staging", "Staging"] },
    ]);

    expect(await hear()).toBe(
      "Where to? The choices are: 1. Staging; 2. Staging. Which one?",
    );
    await answer("number two", picked(["2"], null, true));

    expect(cardActions(bot())).toMatchObject([
      {
        kind: "interviewAnswer",
        blockId: "interview-1",
        answers: [
          {
            questionId: "q1",
            question: "Where to?",
            values: ["Staging"],
            notes: null,
            selection: {
              questionIndex: 0,
              optionIndices: [1],
              optionLabels: ["Staging"],
              customText: null,
            },
          },
        ],
      },
    ]);
  });

  it("asks several fields one at a time and sends them in one frame, in order", async () => {
    await raise([
      inputRequest(
        "r1",
        questionInput(null, [
          choiceField("first", {}),
          choiceField("second", { pick: null }),
        ]),
        {},
      ),
    ]);
    await hear();

    await answer("two", picked(["2"], null, true));
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    // The second question is not read yet: these words are the bot's.
    await say("hold on");
    expect(sentTexts(bot())).toEqual(["hold on"]);
    expect(await hear()).toBe(
      "Question second. The choices are: 1. Option A; 2. Option B. Which one?",
    );
    await answer("one", picked(["1"], null, true));

    expect(world().answer).toHaveBeenCalledTimes(2);
    expect(cardActions(bot())).toMatchObject([
      {
        kind: "requestAnswer",
        answers: [
          { fieldId: "first", value: { optionIds: ["b"], text: null } },
          { fieldId: "second", value: { optionIds: ["a"], text: null } },
        ],
      },
    ]);
    answerCardAction(bot(), "accepted");
    await quiet();
    expect(appendedTexts().at(-1)).toBe("Sent: Option B, Option A.");
  });

  it("announces a secret once and never routes what is said about it", async () => {
    await raise([
      {
        id: "s1",
        blockId: "block-s1",
        kind: "secret",
        responders: "owner",
        settlement: null,
        payload: { name: "API_KEY" },
      },
    ]);
    expect(await hear()).toBe("There's a secret to add on screen.");

    publish(bot());
    await say("here it is");
    await quiet();

    expectSpoken(["There's a secret to add on screen."]);
    expect(sentTexts(bot())).toEqual(["here it is"]);
    expect(world().answer).not.toHaveBeenCalled();
  });
});

describe("a permission or approval, read and settled", () => {
  it.each([
    { scopes: ["once"] as const, offer: "" },
    {
      scopes: ["once", "chat"] as const,
      offer: " You can also allow it in this chat.",
    },
    {
      scopes: ["once", "always"] as const,
      offer: " You can also allow it always.",
    },
    {
      scopes: ["once", "chat", "always"] as const,
      offer: " You can also allow it in this chat, or always.",
    },
  ])("offers only the scopes $scopes", async ({ scopes, offer }) => {
    await raise([permissionRequest("p1", { allowScopes: [...scopes] })]);

    expect(await hear()).toBe(
      `Permission needed: Apply the migration. The full command is on screen.${offer} Allow or deny?`,
    );
  });

  it.each([
    { decision: "allow", sends: "allowOnce", words: "Allow" },
    {
      decision: "allowInChat",
      sends: "allowInChat",
      words: "Allow in this chat",
    },
    { decision: "allowAlways", sends: "allowAlways", words: "Always allow" },
    { decision: "deny", sends: "deny", words: "Deny" },
  ] as const)(
    "sends $decision on a permission after its read-back and a yes",
    async ({ decision, sends, words }) => {
      await raise([permissionRequest("p1", {})]);
      await hear();

      await answer("do that", { outcome: "decision", decision });
      expect(await hear()).toBe(
        `${words}: Apply the migration. Is that right?`,
      );
      expect(cardActions(bot())).toEqual(SENT_NOTHING);
      await say("yes");

      expect(cardActions(bot())).toMatchObject([
        {
          kind: "requestDecide",
          requestId: "p1",
          decision: sends,
          note: null,
        },
      ]);
    },
  );

  it.each([
    {
      name: "a tool call with a command its description does not show",
      raised: () => raiseApproval(MIGRATION),
      reading: MIGRATION_READING,
      decision: "allow",
      frame: {
        kind: "approvalDecision",
        approvalId: "approval-1",
        decision: { approved: true },
      },
    },
    {
      name: "a tool call whose description is its command",
      raised: () =>
        raiseApproval(toolCall("approval-2", "git status", "git status")),
      reading: "Permission needed: git status. Allow or deny?",
      decision: "allow",
      frame: {
        kind: "approvalDecision",
        approvalId: "approval-2",
        decision: { approved: true },
      },
    },
    {
      name: "a plan",
      raised: () => raiseApproval({ ...MIGRATION, kind: "plan" }),
      reading: "Permission needed: A plan to review on screen. Allow or deny?",
      decision: "deny",
      frame: {
        kind: "approvalDecision",
        approvalId: "approval-1",
        decision: { approved: false },
      },
    },
    {
      name: "a file edit",
      raised: async () => {
        await dialLive(CALL);
        bot().pendingFileEditApprovals = [
          chatFileEditApprovalStateSchema.parse({
            approvalId: "edit-1",
            toolName: "Edit",
            description: "Update the config",
            paths: ["a.ts", "b.ts", "c.ts", "d.ts"],
            operation: "edit",
            input: null,
            requestedAt: 1,
          }),
        ];
        publish(bot());
        await settle();
      },
      reading:
        "Permission needed: Edit a.ts, b.ts, c.ts and 1 more. Allow or deny?",
      decision: "allow",
      frame: {
        kind: "fileEditApprovalDecision",
        approvalId: "edit-1",
        decision: { approved: true },
      },
    },
  ] as const)("reads and settles $name", async (card) => {
    await card.raised();

    expect(await hear()).toBe(card.reading);
    await answer("go on", { outcome: "decision", decision: card.decision });
    await hear();
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    await say("yes");

    expect(cardActions(bot())).toMatchObject([card.frame]);
  });
});

describe("the life of a card", () => {
  it("withdraws one tapped on screen while it is read, and takes no voice answer to it", async () => {
    await raise([question("r1")]);
    await advance(100);

    holdRequests([]);
    await quiet();
    await say("the second one");
    await quiet();

    expectSpoken([questionReading("r1")]);
    expect(world().answer).not.toHaveBeenCalled();
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(sentTexts(bot())).toEqual(["the second one"]);
  });

  it("reads a card open at dial once, and after a reconnect only one that is new", async () => {
    bot().pendingApprovals = [MIGRATION];
    // The chat loads, card and all, while the voice session is still minting.
    let minted: (result: VoiceSessionMintFetchResult) => void = () => undefined;
    world().mint.mockReturnValueOnce(
      new Promise((resolve) => {
        minted = resolve;
      }),
    );
    await dial(CALL);
    expect(phase()).toBe("connecting");
    minted(okMint("vs1"));
    await settle();
    await hear();
    expectSpoken([MIGRATION_READING]);

    disconnect(bot());
    openChat(bot());
    await quiet();
    expectSpoken([MIGRATION_READING]);

    disconnect(bot());
    bot().pendingApprovals = [toolCall("approval-2", "Push", "Push")];
    openChat(bot());
    await soon();
    expectSpoken([
      MIGRATION_READING,
      "Permission needed: Push. Allow or deny?",
    ]);
  });

  it("reads the second of two cards only once the first is settled", async () => {
    await raise([question("r1"), question("r2")]);
    await hear();
    await quiet();
    expectSpoken([questionReading("r1")]);

    await answer("one", picked(["1"], null, true));
    await quiet();
    expectSpoken([questionReading("r1")]);
    answerCardAction(bot(), "accepted");
    await soon();
    voiceSays("Sent: Option A.");
    await soon();

    expectSpoken([
      questionReading("r1"),
      "Sent: Option A.",
      questionReading("r2"),
    ]);
  });

  it("does not read an approval still being judged until the judge hands it over", async () => {
    await raiseApproval({ ...MIGRATION, reviewing: "checking" });
    await quiet();
    expectSpoken([]);

    bot().pendingApprovals = [MIGRATION];
    publish(bot());
    await soon();

    expectSpoken([MIGRATION_READING]);
  });

  it.each([
    {
      card: "that is still there",
      gone: false,
      line: "That couldn't be sent. It's still on screen.",
    },
    {
      card: "someone else settled first",
      gone: true,
      line: "That couldn't be sent.",
    },
  ])(
    "says an answer the host rejects could not be sent, of a card $card",
    async ({ gone, line }) => {
      await raise([question("r1")]);
      await hear();
      await answer("one", picked(["1"], null, true));

      if (gone) holdRequests([]);
      answerCardAction(bot(), "rejected");
      await soon();

      expect(appendedTexts().at(-1)).toBe(line);
    },
  );

  it("sends the words the route still has as last words when the call ends, and settles nothing", async () => {
    await raise([question("r1")]);
    await hear();
    let decide: (result: VoiceAnswerFetchResult) => void = () => undefined;
    world().answer.mockReturnValueOnce(
      new Promise((resolve) => {
        decide = resolve;
      }),
    );
    await say("the second one");
    await say("and be quick");

    driver().end();
    await settle();
    decide({ kind: "ok", answer: picked(["2"], null, true) });
    await settle();

    expect(sentTexts(bot())).toEqual(["the second one", "and be quick"]);
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
    expect(phase()).toBe("idle");
  });

  it.each([
    { order: "is open before the bot's turn starts", cardFirst: true },
    { order: "opens during the bot's turn", cardFirst: false },
  ])("says no hold line while a card that $order", async ({ cardFirst }) => {
    const card: ChatRequest = question("r1");
    await dialLive(CALL);
    await say("start the deploy");
    const [sent] = sentMessages(bot());
    acceptSend(bot(), sent);
    if (cardFirst) {
      holdRequests([card]);
    }
    startTurn(bot(), "turn-1", sent);
    if (!cardFirst) {
      holdRequests([card]);
    }

    await hear();
    await quiet();
    expectSpoken([questionReading("r1")]);

    // Closed, the person is waiting on the bot again.
    holdRequests([]);
    await quiet();
    expectSpoken([questionReading("r1"), CALL_HOLD_LINE]);
  });
});

describe("skipping and repeating", () => {
  it("reads a card again when asked to", async () => {
    await raise([question("r1")]);
    await hear();

    await answer("say that again", { outcome: "repeat" });

    expect(await hear()).toBe(questionReading("r1"));
    expectSpoken([questionReading("r1"), questionReading("r1")]);
    routes(picked(["2"], null, false));
    await say("the second");
    await hear();
    await answer("again", { outcome: "repeat" });
    expect(await hear()).toBe("Option B. Is that right?");
  });

  it.each([
    {
      name: "an input request",
      raised: () => raise([question("r1")]),
      frame: { kind: "requestAnswer", requestId: "r1", answers: null },
    },
    {
      name: "an interview",
      raised: () =>
        raiseInterview([{ question: "Where to?", options: ["Staging"] }]),
      frame: {
        kind: "interviewError",
        blockId: "interview-1",
        reason: "Skipped by user",
        settlement: { outcome: "skipped", draftAnswers: [] },
      },
    },
  ])("settles $name as skipped", async ({ raised, frame }) => {
    await raised();
    await hear();

    await answer("skip it", { outcome: "skip" });

    expect(cardActions(bot())).toMatchObject([frame]);
    answerCardAction(bot(), "accepted");
    await quiet();
    expect(appendedTexts().at(-1)).toBe("Skipped.");
  });

  it("leaves a skipped approval on screen, sending nothing", async () => {
    await raiseApproval(MIGRATION);
    await hear();

    await answer("later", { outcome: "skip" });
    await quiet();

    expect(appendedTexts().at(-1)).toBe("I'll leave it on screen.");
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });
});

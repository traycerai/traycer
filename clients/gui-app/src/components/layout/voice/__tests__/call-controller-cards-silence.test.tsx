import {
  CALL,
  advance,
  appendedTexts,
  cardActions,
  dialLive,
  endCall,
  engine,
  events,
  hearVoiceWithLevelDetection,
  publish,
  remoteSpeaking,
  say,
  settle,
  setUpCall,
  tearDownCall,
  voiceIsAudible,
  voiceSays,
  acceptSend,
  audios,
  botSays,
  sentMessages,
  startTurn,
  world,
} from "./call-controller-harness";
import {
  MIGRATION,
  MIGRATION_READ_BACK,
  SECRET,
  answer,
  bot,
  fieldCard,
  hear,
  holdRequests,
  picked,
  question,
  questionReading,
  raise,
  raiseApproval,
  routes,
  soon,
  WORDLESS_APPROVAL,
} from "./call-controller-cards-support";
import { CALL_HOLD_DELAY_MS, CALL_HOLD_LINE } from "@/lib/voice/call";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";

beforeEach(setUpCall);
afterEach(tearDownCall);

const SENT_NOTHING: ReadonlyArray<never> = [];

/** The voice begins a line: it sounds, and `words` of it are transcribed. */
function begins(words: string): void {
  remoteSpeaking(true);
  voiceSays(words);
}

/** A live call with a detector, its first request being read and sounding. */
async function reading(request: ChatRequest): Promise<void> {
  await dialLive(CALL);
  hearVoiceWithLevelDetection();
  holdRequests([request]);
  await soon();
  begins("Question");
}

describe("a card settled elsewhere while the voice speaks of it", () => {
  it("is silent from the tap until its reading is over, and the next card is then read aloud", async () => {
    await reading(question("r1"));
    const audibleWhenGiven: boolean[] = [];
    engine().appendCommentary.mockImplementation(() => {
      audibleWhenGiven.push(voiceIsAudible());
      return "append-2";
    });
    expect(voiceIsAudible()).toBe(true);

    holdRequests([question("r2")]);
    expect(voiceIsAudible()).toBe(false);
    routes({ outcome: "confirm", yes: true });
    await say("yes");
    expect(voiceIsAudible()).toBe(false);
    expect(appendedTexts()).toEqual([questionReading("r1")]);
    voiceSays(
      " r1-field. The choices are: 1. Option A, recommended; 2. Option B. Which one?",
    );
    await advance(8_000 - 1_000);
    remoteSpeaking(false);
    await soon();

    expect(voiceIsAudible()).toBe(true);
    expect(audibleWhenGiven).toEqual([true]);
    expect(appendedTexts()).toHaveLength(2);
    expect(appendedTexts()[1]).toContain("r2-field");
    expect(cardActions(bot())).toEqual(SENT_NOTHING);
  });

  it.each([
    {
      name: "an approval a teammate settled",
      raised: async () => {
        await raiseApproval(MIGRATION);
        hearVoiceWithLevelDetection();
        await soon();
        begins("Permission needed:");
      },
      settled: () => {
        bot().pendingApprovals = [];
        publish(bot());
      },
    },
    {
      name: "a read-back",
      raised: async () => {
        await raiseApproval(MIGRATION);
        await hear();
        hearVoiceWithLevelDetection();
        await answer("let it run", { outcome: "decision", decision: "allow" });
        await soon();
        expect(appendedTexts().at(-1)).toBe(MIGRATION_READ_BACK);
        begins("Allow:");
      },
      settled: () => {
        bot().pendingApprovals = [];
        publish(bot());
      },
    },
    {
      name: "a secret's line",
      raised: async () => {
        await dialLive(CALL);
        hearVoiceWithLevelDetection();
        holdRequests([SECRET]);
        await soon();
        begins("There's a secret");
      },
      settled: () => holdRequests([]),
    },
    {
      name: "an announced question",
      raised: async () => {
        await dialLive(CALL);
        hearVoiceWithLevelDetection();
        holdRequests([fieldCard("\u2014", ["Staging"])]);
        await soon();
        begins("There's a question");
      },
      settled: () => holdRequests([]),
    },
    {
      name: "an announced approval",
      raised: async () => {
        await raiseApproval(WORDLESS_APPROVAL);
        await soon();
        begins("There's something");
      },
      settled: () => {
        bot().pendingApprovals = [];
        publish(bot());
      },
    },
  ])("is silent for $name, and audible once it stops", async (card) => {
    await card.raised();
    expect(voiceIsAudible()).toBe(true);

    card.settled();
    await settle();
    expect(voiceIsAudible()).toBe(false);
    remoteSpeaking(false);
    await soon();

    expect(voiceIsAudible()).toBe(true);
  });

  it("is silent for a reading that had made no sound yet", async () => {
    await dialLive(CALL);
    hearVoiceWithLevelDetection();
    holdRequests([question("r1")]);
    await soon();

    holdRequests([]);
    await advance(1_000);
    begins(questionReading("r1"));

    expect(voiceIsAudible()).toBe(false);
  });

  it("leaves the next call audible", async () => {
    await reading(question("r1"));
    holdRequests([]);

    await endCall();
    await dialLive(CALL);
    hearVoiceWithLevelDetection();

    expect(voiceIsAudible()).toBe(true);
  });

  it("leaves a replaced session audible", async () => {
    await reading(question("r1"));
    holdRequests([]);
    expect(voiceIsAudible()).toBe(false);

    act(() => events().onClosed("connection"));
    await settle();
    hearVoiceWithLevelDetection();

    expect(voiceIsAudible()).toBe(true);
  });

  it("is not silenced when the person asks to hear it again", async () => {
    await reading(question("r1"));

    await say("say that again");

    expect(voiceIsAudible()).toBe(true);
  });

  it("is not silenced when the card was answered by voice", async () => {
    await raise([question("r1")]);
    await hear();
    hearVoiceWithLevelDetection();
    await answer("number one", picked(["1"], null, true));

    holdRequests([]);
    await settle();

    expect(cardActions(bot())).toMatchObject([{ kind: "requestAnswer" }]);
    expect(voiceIsAudible()).toBe(true);
  });
});

describe("the player of a session that was lost", () => {
  it("stays muted until its session has closed, the next one heard through another", async () => {
    await reading(question("r1"));
    holdRequests([]);
    let closed: () => void = () => undefined;
    engine().close.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          closed = resolve;
        }),
    );

    act(() => events().onClosed("connection"));
    await settle();
    expect(audios).toMatchObject([{ muted: true, paused: false }]);

    closed();
    await settle();
    hearVoiceWithLevelDetection();

    expect(audios).toMatchObject([
      { muted: true, paused: true, srcObject: null },
      { muted: false, paused: false },
    ]);
  });
});

describe("a hold line being said when a card is settled on screen", () => {
  /** The voice goes on with the hold line, and ends it. */
  async function ends(): Promise<void> {
    voiceSays(" working on it.");
    await advance(2_000);
    remoteSpeaking(false);
    await soon();
  }

  /** A turn of the bot's runs on words said on the call, past the delay. */
  async function heldForTheTurn(): Promise<void> {
    await dialLive(CALL);
    hearVoiceWithLevelDetection();
    await say("run the tests");
    const [frame] = sentMessages(bot());
    acceptSend(bot(), frame);
    startTurn(bot(), "turn-1", frame);
    await advance(CALL_HOLD_DELAY_MS);
  }

  it.each([
    {
      said: "while an answer was being routed",
      held: async () => {
        await raise([question("r1")]);
        await hear();
        world().answer.mockReturnValueOnce(new Promise(() => undefined));
        await say("the other one");
        await advance(CALL_HOLD_DELAY_MS);
      },
      settled: () => holdRequests([]),
    },
    {
      said: "just before the card came up",
      held: heldForTheTurn,
      settled: () => {
        holdRequests([question("r1")]);
        holdRequests([]);
      },
    },
  ])(
    "is silent until the line handed over $said is over",
    async ({ held, settled }) => {
      await held();
      expect(appendedTexts().at(-1)).toBe(CALL_HOLD_LINE);
      begins("Still");

      settled();
      await settle();

      expect(voiceIsAudible()).toBe(false);
      await ends();
      expect(voiceIsAudible()).toBe(true);
    },
  );

  it("is heard out when a reply arrives while it is said", async () => {
    await heldForTheTurn();
    begins("Still");

    botSays(bot(), "quick", "Green");
    await settle();

    expect(voiceIsAudible()).toBe(true);
  });
});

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

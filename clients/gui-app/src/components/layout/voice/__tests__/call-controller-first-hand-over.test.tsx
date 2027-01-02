import {
  CALL,
  advance,
  appendedTexts,
  botSays,
  cardActions,
  chat,
  dial,
  endCall,
  engine,
  engines,
  events,
  hearVoiceWithLevelDetection,
  phase,
  readingMs,
  remoteSpeaking,
  say,
  sentTexts,
  sessionNow,
  settle,
  setUpCall,
  tearDownCall,
  voiceSays,
} from "./call-controller-harness";
import {
  answer,
  bot,
  holdRequests,
  picked,
  question,
  questionReading,
  quiet,
  soon,
} from "./call-controller-cards-support";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIRST_HAND_OVER_DELAY_MS } from "@/lib/voice/call";

beforeEach(setUpCall);
afterEach(tearDownCall);

describe("the voice's first text in a session", () => {
  it("hands over a reply that lands at the start only once the wait is over", async () => {
    await dial(CALL);
    botSays(chat(CALL.chatId), "one", "Deploy finished");

    await advance(FIRST_HAND_OVER_DELAY_MS - 1);
    expect(appendedTexts()).toEqual([]);

    await advance(1);
    expect(appendedTexts()).toEqual(["Deploy finished"]);
  });

  it("hands over a reply that lands after the wait at once", async () => {
    await dial(CALL);
    await advance(2_000);

    botSays(chat(CALL.chatId), "one", "Deploy finished");
    await settle();

    expect(appendedTexts()).toEqual(["Deploy finished"]);
  });

  it("sends the person's words at once while the wait still runs", async () => {
    await dial(CALL);

    await say("run the tests");

    expect(sessionNow()).toBeLessThan(FIRST_HAND_OVER_DELAY_MS);
    expect(sentTexts(chat(CALL.chatId))).toEqual(["run the tests"]);
  });

  it("gives a session that replaces one still waiting its own full wait", async () => {
    await dial(CALL);
    const first = engine();
    botSays(chat(CALL.chatId), "one", "Deploy finished");
    await advance(1_000);

    act(() => events().onClosed("connection"));
    await settle();
    expect(phase()).toBe("live");
    expect(engines).toHaveLength(2);

    await advance(FIRST_HAND_OVER_DELAY_MS - 1);
    expect(appendedTexts()).toEqual([]);

    await advance(1);
    expect(appendedTexts()).toEqual(["Deploy finished"]);
    expect(first.appendCommentary).not.toHaveBeenCalled();
  });

  it("hands nothing over for a call hung up in its wait, nor shortens the next call's", async () => {
    await dial(CALL);
    const first = engine();
    botSays(chat(CALL.chatId), "one", "Deploy finished");
    await advance(1_000);
    await endCall();

    await dial(CALL);
    expect(phase()).toBe("live");
    expect(engines).toHaveLength(2);
    botSays(chat(CALL.chatId), "two", "Tests passed");

    await advance(FIRST_HAND_OVER_DELAY_MS - 1);
    expect(first.appendCommentary).not.toHaveBeenCalled();
    expect(appendedTexts()).toEqual([]);

    await advance(1);
    expect(appendedTexts()).toEqual(["Tests passed"]);
    expect(first.appendCommentary).not.toHaveBeenCalled();
  });

  it("takes a spoken answer when the sound watch proved itself inside the wait", async () => {
    await dial(CALL);
    await advance(600);
    // Once only: the app reports the watch's health on the change alone.
    hearVoiceWithLevelDetection();
    await advance(FIRST_HAND_OVER_DELAY_MS - 600);

    holdRequests([question("r1")]);
    await soon();
    const reading = questionReading("r1");
    expect(appendedTexts()).toEqual([reading]);
    remoteSpeaking(true);
    voiceSays(reading);
    await advance(readingMs(reading));
    remoteSpeaking(false);
    await quiet();
    await answer("number one", picked(["1"], null, true));

    expect(cardActions(bot())).toMatchObject([
      { kind: "requestAnswer", requestId: "r1" },
    ]);
  });
});

import {
  BOT_NAME,
  CALL,
  OTHER_CALL,
  SETTINGS,
  USER_ID,
  acceptSend,
  advance,
  appendedTexts,
  assistantRow,
  botSays,
  chat,
  closeForGood,
  onBothLists,
  serveList,
  dial,
  dialLive,
  dialLiveExpiringIn,
  hearVoiceWithLevelDetection,
  remoteSpeaking,
  disconnect,
  driver,
  endCall,
  engine,
  engines,
  events,
  okMint,
  phase,
  readAll,
  refuseLastLine,
  spoken,
  openChat,
  openWindowed,
  answerRange,
  order,
  publish,
  rejectSend,
  endTurn,
  recordTurnEnd,
  runningTurn,
  startTurn,
  steerIn,
  say,
  sendBlocks,
  sentMessages,
  sentTexts,
  setUpCall,
  settle,
  speak,
  tearDownCall,
  toPerson,
  track,
  untilQuiet,
  runRealEngine,
  voiceSays,
  world,
  type ChatRow,
  type ChatServer,
} from "./call-controller-harness";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { plainTextPromptContent } from "@traycer-clients/shared/epic/plain-text-content";
import { installChatOpenExpectation } from "@/lib/chats/chat-open-expectations";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  CALL_UNREAD_REPLY_LINE,
  CALL_HOLD_DELAY_MS,
  CALL_HOLD_LINE,
  callFailureLine,
  callUnreachableLine,
  REMINT_AT_THE_LATEST_BEFORE_EXPIRY_MS,
  REMINT_BEFORE_EXPIRY_MS,
} from "@/lib/voice/call";
import {
  CHUNK_MAX_CHARS,
  CONFIRM_WINDOW_MS,
  MAX_DELIVERY_ATTEMPTS,
  OUTPUT_HANGOVER_MS,
  chunkText,
} from "@/lib/voice/scheduler";
import { MORE_ON_SCREEN_LINE } from "@/lib/voice/spoken-reply";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import { fakeGptLivePeer } from "@/lib/voice/__tests__/gpt-live-peer-fixture";
import { hear } from "./call-controller-cards-support";

const UNREACHABLE = callUnreachableLine(BOT_NAME);
const FAILURE = callFailureLine(BOT_NAME);

function turnRunning(server: ChatServer, turnId: string): void {
  server.activeTurn = runningTurn(turnId, "message-active");
  publish(server);
}

/** A turn's row holding an error and nothing to the person. */
function failedTurn(turnId: string): ChatRow {
  return assistantRow(turnId, [
    {
      type: "error",
      blockId: `error-${turnId}`,
      status: "completed",
      timestamp: 3,
      parentBlockId: null,
      message: "The model failed",
      code: "PROVIDER_ERROR",
      recoverable: false,
      failure: null,
    },
  ]);
}

function turnFails(
  server: ChatServer,
  turnId: string,
  userMessageId: string,
): void {
  server.messages = [...server.messages, failedTurn(turnId)];
  endTurn(server, turnId, userMessageId, "failed");
}

beforeEach(setUpCall);
afterEach(tearDownCall);

onBothLists("one call in one chat ($list)", ({ focused }) => {
  beforeEach(() => serveList(focused));

  it("sends one utterance, closed by a named acknowledgement, as one message in the person's name", async () => {
    await dialLive(CALL);

    await say("check the ", "nightly build");

    const sent = sentMessages(chat(CALL.chatId));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      chatId: CALL.chatId,
      sender: { type: "user", userId: USER_ID },
      content: plainTextPromptContent("check the nightly build"),
      spoken: true,
    });
  });

  it("closes nothing on a sentence of the voice's own that is not an acknowledgement", async () => {
    await dialLive(CALL);

    speak("check the build");
    voiceSays("Sure, I can look at that for you.");
    await settle();

    expect(sentMessages(chat(CALL.chatId))).toEqual([]);
    expect(useVoiceSessionStore.getState().openSpan).toBe("check the build");
  });

  it("does not speak a reply already in the chat at the dial, and speaks the next one", async () => {
    const server = chat(CALL.chatId);
    server.messages = [assistantRow("old", toPerson("block-old", "Yesterday"))];
    await dialLive(CALL);

    botSays(server, "new", "Deploy finished");

    expect(await spoken()).toEqual(["Deploy finished"]);
  });

  it("speaks only what the bot addressed to the person and that reached them", async () => {
    await dialLive(CALL);
    const server = chat(CALL.chatId);

    server.messages = [
      assistantRow("turn", [
        {
          type: "text",
          blockId: "prose",
          text: "Ordinary assistant text",
          status: "completed",
          timestamp: 2,
          parentBlockId: null,
          providerNotice: null,
        },
        {
          type: "reasoning",
          blockId: "thinking",
          status: "completed",
          timestamp: 2,
          parentBlockId: null,
          content: "Private thinking",
          startedAt: null,
        },
        ...sendBlocks("to-agent", "For another agent", "agent-2", "reached"),
        ...sendBlocks("refused", "Never arrived", "person", "refused"),
        ...toPerson("block-ok", "It passed"),
      ]),
    ];
    publish(server);
    await readAll();

    expect(appendedTexts()).toEqual(["It passed"]);
  });

  it.each(["the same session reconnecting", "a replaced session"])(
    "speaks what was missed once, after %s",
    async (how) => {
      await dialLive(CALL);
      const server = chat(CALL.chatId);
      botSays(server, "one", "Compilation succeeded");
      await readAll();

      const before = server.callbacks;
      if (how === "the same session reconnecting") {
        disconnect(server);
      } else {
        server.autoOpen = false;
        act(() => {
          installChatOpenExpectation(
            CALL,
            { ownerUserId: USER_ID, publicId: null },
            "chat",
          );
        });
        await settle();
        expect(server.callbacks).not.toBe(before);
      }
      server.messages = [
        ...server.messages,
        assistantRow("two", toPerson("block-two", "Migration succeeded")),
      ];
      openChat(server);
      await readAll();
      publish(server);
      await untilQuiet();

      expect(appendedTexts()).toEqual([
        "Compilation succeeded",
        "Migration succeeded",
      ]);
    },
  );

  it("speaks nothing of older rows loaded into the transcript", async () => {
    const server = chat(CALL.chatId);
    server.autoOpen = false;
    await dialLive(CALL);
    const newest = assistantRow("newest", toPerson("block-newest", "Latest"));
    const older = assistantRow(
      "older",
      toPerson("block-older", "Ancient history"),
    );
    openWindowed(server, [newest], 2);
    const session = getChatSessionRegistry().peek(
      CALL.epicId,
      CALL.chatId,
      CALL.hostId,
    );
    if (session === null) throw new Error("the call holds no session");

    act(() => {
      session.store
        .getState()
        .reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 2 });
    });
    answerRange(server, older);
    await settle();

    expect(session.store.getState().messages).toHaveLength(2);
    await untilQuiet();
    expect(appendedTexts()).toEqual([]);
  });

  it("holds words said before the chat has loaded, then sends them in order", async () => {
    const server = chat(CALL.chatId);
    server.autoOpen = false;
    await dialLive(CALL);

    await say("first thing");
    await say("second thing");
    expect(sentTexts(server)).toEqual([]);

    openChat(server);
    await settle();

    expect(sentTexts(server)).toEqual(["first thing", "second thing"]);
  });

  it.each(["Goodbye.", "end the call", "Hang up!"])(
    "ends the call on %s and sends nothing",
    async (words) => {
      await dialLive(CALL);

      await say(words);

      expect(phase()).toBe("idle");
      expect(engine().close).toHaveBeenCalled();
      expect(sentMessages(chat(CALL.chatId))).toEqual([]);
    },
  );

  it("sends an end phrase said inside a longer request, and the call goes on", async () => {
    await dialLive(CALL);

    await say("say goodbye to the old branch");

    expect(sentTexts(chat(CALL.chatId))).toEqual([
      "say goodbye to the old branch",
    ]);
    expect(phase()).toBe("live");
  });
});

onBothLists("a send the chat cannot take ($list)", ({ focused }) => {
  beforeEach(() => serveList(focused));

  async function refusedByHost(): Promise<void> {
    await dialLive(CALL);
    await say("deploy it");
    const server = chat(CALL.chatId);
    rejectSend(server, sentMessages(server)[0]);
  }

  /** Said during a turn, so the app draws it as queued before the host has it. */
  async function lostWithTheConnection(): Promise<ChatServer> {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    turnRunning(server, "turn-1");
    await say("deploy it");
    disconnect(server);
    expect(track.enabled).toBe(true);
    openChat(server);
    await settle();
    return server;
  }

  async function refusedOnTheResend(): Promise<void> {
    const server = await lostWithTheConnection();
    rejectSend(server, sentMessages(server)[1]);
  }

  it.each([
    { how: "the host refuses it", run: refusedByHost, sends: 1 },
    {
      how: "the host refuses it on the resend",
      run: refusedOnTheResend,
      sends: 2,
    },
  ])(
    "asks for the words again and stays live, when $how",
    async ({ run, sends }) => {
      await run();

      expect(await spoken()).toEqual([
        "That didn't go through. Please say it again.",
      ]);
      const frames = sentMessages(chat(CALL.chatId));
      expect(frames).toHaveLength(sends);
      const kept = Object.keys(useUnsentMessageStore.getState().messages);
      expect(kept).toEqual([frames[0].messageId]);
      expect(track.enabled).toBe(true);
      expect(phase()).toBe("live");

      await say("and then this");
      expect(sentTexts(chat(CALL.chatId)).at(-1)).toBe("and then this");
    },
  );

  const REFUSED = "That didn't go through. Please say it again.";

  it("ends unreachable on a second refusal with no send accepted between", async () => {
    await refusedByHost();
    hearVoiceWithLevelDetection();
    expect(await hear()).toBe(REFUSED);
    await say("and then this");
    const server = chat(CALL.chatId);

    rejectSend(server, sentMessages(server)[1]);

    expect(track.enabled).toBe(false);
    expect(await hear()).toBe(UNREACHABLE);
    await untilQuiet();
    expect(phase()).toBe("idle");
    expect(useVoiceSessionStore.getState().endReason).toBe("unreachable");
    expect(appendedTexts().filter((line) => line === REFUSED)).toHaveLength(1);
  });

  it("asks again, and stays live, for a refusal after a send the host accepted", async () => {
    await refusedByHost();
    hearVoiceWithLevelDetection();
    expect(await hear()).toBe(REFUSED);
    const server = chat(CALL.chatId);
    await say("and then this");
    acceptSend(server, sentMessages(server)[1]);
    await say("one more");

    rejectSend(server, sentMessages(server)[2]);

    expect(await hear()).toBe(REFUSED);
    expect(track.enabled).toBe(true);
    expect(phase()).toBe("live");
  });

  async function chatLost(): Promise<void> {
    await dialLive(CALL);
    closeForGood(chat(CALL.chatId));
  }

  it("switches the microphone off, says why, and ends unreachable once said, when the chat is gone", async () => {
    await chatLost();

    expect(track.enabled).toBe(false);
    await say("and then this");
    expect(await spoken()).toEqual([UNREACHABLE]);
    expect(sentMessages(chat(CALL.chatId))).toEqual([]);
    expect(phase()).toBe("live");

    voiceSays(UNREACHABLE);
    await untilQuiet();

    expect(phase()).toBe("idle");
    expect(useVoiceSessionStore.getState().endReason).toBe("unreachable");
  });

  it("stays live and waits for the reply when a send lost with its connection is accepted on the resend", async () => {
    const server = await lostWithTheConnection();
    const [first, again, ...more] = sentMessages(server);
    expect(more).toEqual([]);
    expect(again).toEqual(first);

    acceptSend(server, again);
    steerIn(server, again);

    // Nothing but the line for a turn that runs on: the words are still owed.
    expect(await spoken()).toEqual([CALL_HOLD_LINE]);
    expect(sentMessages(server)).toHaveLength(2);
    expect(track.enabled).toBe(true);
    expect(phase()).toBe("live");
  });

  it.each([
    {
      heard: "to its end",
      hear: async () => {
        voiceSays(UNREACHABLE);
        remoteSpeaking(true);
        await advance(3_000);
      },
    },
    {
      heard: "in part, until the person spoke",
      hear: async () => {
        voiceSays("CI bot can't be reached");
        remoteSpeaking(true);
        await advance(2_000);
        speak("oh");
      },
    },
  ])(
    "ends unreachable, on the one session, when the connection is lost with the line heard $heard",
    async ({ hear }) => {
      await chatLost();
      expect(await spoken()).toEqual([UNREACHABLE]);
      hearVoiceWithLevelDetection();
      await hear();
      // The voice has not been quiet yet: the call still waits on the line.
      expect(phase()).toBe("live");

      act(() => events().onClosed("connection"));
      await settle();

      expect(phase()).toBe("idle");
      expect(useVoiceSessionStore.getState().endReason).toBe("unreachable");
      expect(world().mint).toHaveBeenCalledTimes(1);
      expect(engines).toHaveLength(1);
    },
  );

  it("gives the line to a second session when the connection is lost before it sounded", async () => {
    await chatLost();
    expect(await spoken()).toEqual([UNREACHABLE]);
    hearVoiceWithLevelDetection();
    voiceSays(UNREACHABLE);

    act(() => events().onClosed("connection"));
    await settle();

    expect(phase()).toBe("live");
    expect(engines).toHaveLength(2);
    expect(await spoken()).toEqual([UNREACHABLE]);
    voiceSays(UNREACHABLE);
    await untilQuiet();

    expect(phase()).toBe("idle");
    expect(useVoiceSessionStore.getState().endReason).toBe("unreachable");
  });

  it("ends unreachable when the line can never be confirmed said", async () => {
    await chatLost();

    await advance(CONFIRM_WINDOW_MS * 6);

    expect(appendedTexts()).toContain(UNREACHABLE);
    expect(useVoiceSessionStore.getState().endReason).toBe("unreachable");
  });
});

onBothLists("ending the call ($list)", ({ focused }) => {
  beforeEach(() => serveList(focused));

  it("leaves a running turn running and speaks nothing it says later", async () => {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    turnRunning(server, "turn-1");
    const said = engine().appendCommentary;

    await endCall();
    botSays(server, "late", "All done");
    await untilQuiet();

    expect(server.frames.map((frame) => frame.kind)).not.toContain("stop");
    expect(server.frames.filter((frame) => frame.kind !== "send")).toEqual([]);
    expect(said).not.toHaveBeenCalled();
  });

  it("sends what was said since the last boundary after the microphone stops and before the end route", async () => {
    await dialLive(CALL);
    speak("one more thing");

    await endCall();

    expect(sentTexts(chat(CALL.chatId))).toEqual(["one more thing"]);
    expect(order).toEqual(["mic.stop", "send", "end-route"]);
  });

  it("stops the microphone at once when the app gives way to its no-computer screen", async () => {
    await dialLive(CALL);

    act(() => driver().end("unreachable"));

    expect(order).toContain("mic.stop");
    expect(phase()).toBe("idle");
    expect(useVoiceSessionStore.getState().endReason).toBe("unreachable");
  });

  it("does not send an open span that is only an end phrase", async () => {
    await dialLive(CALL);
    speak("Goodbye");

    await endCall();

    expect(phase()).toBe("idle");
    expect(sentMessages(chat(CALL.chatId))).toEqual([]);
  });
});

onBothLists("holding the floor during a turn ($list)", ({ focused }) => {
  beforeEach(() => serveList(focused));

  async function askedAndRunning(): Promise<ChatServer> {
    await dialLive(CALL);
    await say("run the tests");
    const server = chat(CALL.chatId);
    const [frame] = sentMessages(server);
    acceptSend(server, frame);
    startTurn(server, "turn-1", frame);
    return server;
  }

  it("says one hold line after the delay, and no other in the same wait", async () => {
    const server = await askedAndRunning();

    await advance(CALL_HOLD_DELAY_MS - 1);
    expect(appendedTexts()).toEqual([]);
    await advance(1);
    await untilQuiet();
    voiceSays(CALL_HOLD_LINE);
    publish(server);
    await advance(CALL_HOLD_DELAY_MS * 3);

    expect(appendedTexts()).toEqual([CALL_HOLD_LINE]);
  });

  it("says no hold line when a reply lands first, and one for the next wait", async () => {
    const server = await askedAndRunning();
    botSays(server, "quick", "Green");
    await readAll();
    await advance(CALL_HOLD_DELAY_MS * 2);
    expect(appendedTexts()).toEqual(["Green"]);

    await say("and lint");
    steerIn(server, sentMessages(server)[1]);
    await advance(CALL_HOLD_DELAY_MS);

    expect(await spoken()).toEqual(["Green", CALL_HOLD_LINE]);
  });

  it("says no hold line for a turn that nothing said on the call started", async () => {
    await dialLive(CALL);

    turnRunning(chat(CALL.chatId), "turn-typed");
    await advance(CALL_HOLD_DELAY_MS * 2);

    expect(appendedTexts()).toEqual([]);
  });

  it("says the failure line once when a turn that owed a reply ends in an error", async () => {
    const server = await askedAndRunning();

    turnFails(server, "turn-1", sentMessages(server)[0].messageId);
    publish(server);

    expect(await spoken()).toEqual([FAILURE]);
  });

  it("hands a reply refused once over again in full", async () => {
    const server = await askedAndRunning();
    botSays(server, "refused", "Green across the board");
    await untilQuiet();

    refuseLastLine();
    await readAll();

    expect(appendedTexts()).toEqual([
      "Green across the board",
      "Green across the board",
    ]);
  });

  it("says the unread line for a reply refused on every attempt", async () => {
    const server = await askedAndRunning();
    botSays(server, "refused", "Green across the board");
    await untilQuiet();

    for (let attempt = 0; attempt < MAX_DELIVERY_ATTEMPTS; attempt += 1) {
      refuseLastLine();
    }

    expect(appendedTexts()).toEqual([
      ...Array.from(
        { length: MAX_DELIVERY_ATTEMPTS },
        () => "Green across the board",
      ),
      CALL_UNREAD_REPLY_LINE,
    ]);
  });

  it("says the unread line in the place of the reply it is about, ahead of the next one", async () => {
    const server = await askedAndRunning();
    botSays(server, "refused", "Green across the board");
    botSays(server, "behind", "Lint is clean too");
    await untilQuiet();

    for (let attempt = 0; attempt < MAX_DELIVERY_ATTEMPTS; attempt += 1) {
      refuseLastLine();
    }
    voiceSays(CALL_UNREAD_REPLY_LINE);
    await untilQuiet();

    expect(appendedTexts()).toEqual([
      ...Array.from(
        { length: MAX_DELIVERY_ATTEMPTS },
        () => "Green across the board",
      ),
      CALL_UNREAD_REPLY_LINE,
      "Lint is clean too",
    ]);
  });

  it("says nothing more for a reply the voice reads in other words", async () => {
    const server = await askedAndRunning();
    botSays(server, "figure", "100");
    endTurn(server, "turn-1", sentMessages(server)[0].messageId, "completed");
    await untilQuiet();

    voiceSays("One hundred.");
    await advance(CONFIRM_WINDOW_MS * MAX_DELIVERY_ATTEMPTS);
    expect(appendedTexts()).toEqual(["100"]);

    botSays(server, "next", "Green");
    await untilQuiet();

    expect(appendedTexts()).toEqual(["100", "Green"]);
  });

  it("says the unread line once for a reply the voice never says anything for", async () => {
    const server = await askedAndRunning();
    botSays(server, "silent", "Green across the board");
    endTurn(server, "turn-1", sentMessages(server)[0].messageId, "completed");
    await untilQuiet();

    for (let attempt = 0; attempt < MAX_DELIVERY_ATTEMPTS; attempt += 1) {
      await advance(CONFIRM_WINDOW_MS);
    }
    voiceSays(CALL_UNREAD_REPLY_LINE);
    await advance(CONFIRM_WINDOW_MS * MAX_DELIVERY_ATTEMPTS);

    expect(appendedTexts()).toEqual([
      ...Array.from(
        { length: MAX_DELIVERY_ATTEMPTS },
        () => "Green across the board",
      ),
      CALL_UNREAD_REPLY_LINE,
    ]);
  });

  it("says no failure line when a reply came before the error", async () => {
    const server = await askedAndRunning();
    botSays(server, "partial", "Half done");

    turnFails(server, "turn-1", sentMessages(server)[0].messageId);
    await readAll();

    expect(appendedTexts()).toEqual(["Half done"]);
  });

  it("says no failure line for a turn that had failed before the dial", async () => {
    const server = chat(CALL.chatId);
    server.messages = [failedTurn("turn-old")];
    recordTurnEnd(server, "turn-old", "message-old", "failed");
    await dialLive(CALL);

    botSays(server, "after", "Hello");
    await readAll();

    expect(appendedTexts()).toEqual(["Hello"]);
  });
});

describe("a reply with no letter or digit to say", () => {
  async function replied(text: string): Promise<void> {
    await dialLive(CALL);
    hearVoiceWithLevelDetection();
    botSays(chat(CALL.chatId), "reply", text);
    await settle();
  }

  it.each(["👍", "•", "…", "—", "`---`"])(
    "says there is more on screen in place of %s",
    async (text) => {
      await replied(text);
      expect(await hear()).toBe(MORE_ON_SCREEN_LINE);

      expect(appendedTexts()).toEqual([MORE_ON_SCREEN_LINE]);
    },
  );

  it.each(["Done. 👍", "好", "42"])("hands %s over unchanged", async (text) => {
    await replied(text);

    expect(appendedTexts()).toEqual([text]);
  });

  it("drops a last piece of a cut reply that is only an emoji, and counts the reply as said", async () => {
    const sentence = `${"word ".repeat(399)}end.`;
    const reply = `${sentence} 👍`;
    expect(chunkText(reply, CHUNK_MAX_CHARS)).toEqual([sentence, "👍"]);
    await replied(reply);

    expect(await hear()).toBe(sentence);
    await untilQuiet();

    expect(appendedTexts()).toEqual([sentence]);
  });
});

describe("renewing a session before it expires", () => {
  const UNTIL_DUE_MS = 60_000;
  const EXPIRES_IN_MS = REMINT_BEFORE_EXPIRY_MS + UNTIL_DUE_MS;
  const REPLY = "The build passed and the deploy is done";

  /** The voice is part way through a reply, and its sound goes on. */
  async function reading(): Promise<void> {
    await dialLiveExpiringIn(CALL, EXPIRES_IN_MS);
    botSays(chat(CALL.chatId), "long", REPLY);
    hearVoiceWithLevelDetection();
    remoteSpeaking(true);
    voiceSays("The build passed");
    expect(appendedTexts()).toEqual([REPLY]);
  }

  it("renews at once when due with nothing being said", async () => {
    await dialLiveExpiringIn(CALL, EXPIRES_IN_MS);

    await advance(UNTIL_DUE_MS - 1);
    expect(world().mint).toHaveBeenCalledTimes(1);
    await advance(1);

    expect(
      world().mint.mock.calls.map(([, request]) => request.taskId),
    ).toEqual([CALL.epicId, CALL.epicId]);
    expect(phase()).toBe("live");
  });

  it("waits for a reading to be over, and does not hand the reply over again", async () => {
    await reading();

    await advance(UNTIL_DUE_MS + 30_000);
    expect(world().mint).toHaveBeenCalledTimes(1);
    voiceSays(" and the deploy is done");
    remoteSpeaking(false);
    await advance(OUTPUT_HANGOVER_MS);

    expect(world().mint).toHaveBeenCalledTimes(2);
    expect(phase()).toBe("live");
    expect(await spoken()).toEqual([]);
  });

  it("renews during a reading at the latest time, and hands the reply cut off over again", async () => {
    await reading();

    await advance(EXPIRES_IN_MS - REMINT_AT_THE_LATEST_BEFORE_EXPIRY_MS - 1);
    expect(world().mint).toHaveBeenCalledTimes(1);
    await advance(1);

    expect(world().mint).toHaveBeenCalledTimes(2);
    expect(phase()).toBe("live");
    expect(await spoken()).toEqual([REPLY]);
  });

  it("goes on with a new session when the vendor closes in the last minute, the renewal still waiting", async () => {
    await reading();
    await advance(EXPIRES_IN_MS - 40_000);
    expect(world().mint).toHaveBeenCalledTimes(1);

    act(() => events().onClosed("vendor"));
    await settle();

    expect(world().mint).toHaveBeenCalledTimes(2);
    expect(phase()).toBe("live");
    expect(await spoken()).toEqual([REPLY]);
  });
});

describe("words said while a turn runs", () => {
  const RESTARTING: ChatRunSettings = { ...SETTINGS, model: "claude-opus" };

  function steering(steersByDefault: boolean): void {
    act(() =>
      useVoiceSessionStore.getState().setSteersByDefault(steersByDefault),
    );
  }

  it.each([
    {
      how: "Enter steers",
      steers: true,
      next: SETTINGS,
      policy: "after_safe_point",
    },
    { how: "Enter queues", steers: false, next: SETTINGS, policy: "auto" },
    {
      how: "Enter steers but the settings would end the turn",
      steers: true,
      next: RESTARTING,
      policy: "auto",
    },
  ])("places them by the box's rule when $how", async (row) => {
    const server = chat(CALL.chatId);
    server.activeTurn = runningTurn("turn-1", "message-active");
    server.settings = row.next;
    await dialLive(CALL);
    steering(row.steers);

    await say("also the docs");

    expect(sentMessages(server)).toMatchObject([
      { deliveryPolicy: row.policy },
    ]);
  });

  it("reads the box's rule as each utterance is sent", async () => {
    const server = chat(CALL.chatId);
    server.activeTurn = runningTurn("turn-1", "message-active");
    await dialLive(CALL);

    steering(true);
    await say("also the docs");
    steering(false);
    await say("and the changelog");

    expect(sentMessages(server)).toMatchObject([
      { deliveryPolicy: "after_safe_point" },
      { deliveryPolicy: "auto" },
    ]);
  });
});

describe("the call's controls and lifetime", () => {
  it("stops the microphone track on Mute and starts it on Unmute, sending nothing", async () => {
    await dialLive(CALL);

    act(() => driver().setMuted(true));
    expect(track.enabled).toBe(false);
    act(() => driver().setMuted(false));

    expect(track.enabled).toBe(true);
    expect(chat(CALL.chatId).frames).toEqual([]);
  });

  it("ends the running call when another starts, sending its last words into its own chat", async () => {
    await dialLive(CALL);
    speak("for the first bot");

    await dialLive(OTHER_CALL);
    await say("for the second bot");

    expect(sentTexts(chat(CALL.chatId))).toEqual(["for the first bot"]);
    expect(sentTexts(chat(OTHER_CALL.chatId))).toEqual(["for the second bot"]);
    expect(useVoiceSessionStore.getState().focus).toEqual(OTHER_CALL);
  });

  it.each([
    {
      how: "the vendor closes",
      close: (push: (event: Record<string, unknown>) => void) =>
        act(() => push({ type: "session.closed" })),
    },
    { how: "End is pressed", close: () => act(() => driver().end("ended")) },
  ])(
    "stops the microphone and is over when $how while the answer is still being installed",
    async ({ close }) => {
      const { peer, push } = fakeGptLivePeer();
      const reached = Promise.withResolvers<void>();
      peer.setRemoteDescription.mockImplementation(() => {
        reached.resolve();
        return Promise.withResolvers<void>().promise;
      });
      runRealEngine(peer);
      await dial(CALL);
      await reached.promise;
      act(() => push({ type: "session.started" }));
      expect(phase()).toBe("connecting");

      close(push);
      await settle();

      expect(track.stop).toHaveBeenCalled();
      expect(phase()).toBe("idle");
    },
  );

  it("carries the conversation across a replaced engine", async () => {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    botSays(server, "one", "Heard already");
    await readAll();
    speak("half a ");
    world().mint.mockImplementation(() => Promise.resolve(okMint("vs2")));

    act(() => events().onClosed("vendor"));
    await settle();
    await say("sentence");
    publish(server);
    await untilQuiet();

    expect(engines).toHaveLength(2);
    expect(phase()).toBe("live");
    expect(sentTexts(server)).toEqual(["half a sentence"]);
    expect(appendedTexts()).toEqual([]);
  });
});

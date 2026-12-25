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
  dialLive,
  disconnect,
  driver,
  endCall,
  engine,
  engines,
  events,
  okMint,
  openChat,
  openWindowed,
  answerRange,
  order,
  publish,
  rejectSend,
  runningTurn,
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
  voiceSays,
  world,
  type ChatRow,
  type ChatServer,
  type SendFrame,
} from "./call-controller-harness";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { plainTextPromptContent } from "@traycer-clients/shared/epic/plain-text-content";
import { installChatOpenExpectation } from "@/lib/chats/chat-open-expectations";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  CALL_HOLD_DELAY_MS,
  CALL_HOLD_LINE,
  callFailureLine,
  callUnreachableLine,
} from "@/lib/voice/call";
import { CONFIRM_WINDOW_MS } from "@/lib/voice/scheduler";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

const UNREACHABLE = callUnreachableLine(BOT_NAME);
const FAILURE = callFailureLine(BOT_NAME);

function phase(): string {
  return useVoiceSessionStore.getState().phase;
}

/** What was said to the voice, once the scheduler has had its quiet moment. */
async function spoken(): Promise<ReadonlyArray<string>> {
  await untilQuiet();
  return appendedTexts();
}

/** The voice reads each line it was given, so the next one can follow. */
async function readAll(): Promise<void> {
  for (let read = 0; ; read += 1) {
    await untilQuiet();
    const next = appendedTexts().at(read);
    if (next === undefined) return;
    voiceSays(next.endsWith(".") ? next : `${next}.`);
  }
}

/** The row the host keeps for a message it took. */
function heldRow(sent: SendFrame): ChatRow {
  return {
    role: "user",
    messageId: sent.messageId,
    sender: sent.sender,
    message: { kind: "user", content: sent.content, browserAnnotations: [] },
    timestamp: 4,
    sessionAnchor: null,
  };
}

function turnRunning(server: ChatServer, turnId: string): void {
  server.activeTurn = runningTurn(turnId);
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

function turnFails(server: ChatServer, turnId: string): void {
  server.messages = [...server.messages, failedTurn(turnId)];
  server.activeTurn = null;
  publish(server);
}

beforeEach(setUpCall);
afterEach(tearDownCall);

describe("one call in one chat", () => {
  it("sends one utterance, closed by a named acknowledgement, as one message in the person's name", async () => {
    await dialLive(CALL);

    await say("check the ", "nightly build");

    const sent = sentMessages(chat(CALL.chatId));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      chatId: CALL.chatId,
      sender: { type: "user", userId: USER_ID },
      content: plainTextPromptContent("check the nightly build"),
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

  it.each(["one frame", "two frames"])(
    "speaks two replies arriving in %s before anything is said, in order",
    async (frames) => {
      await dialLive(CALL);
      const server = chat(CALL.chatId);
      const first = toPerson("block-a", "Compilation succeeded");
      const second = toPerson("block-b", "Migration succeeded");

      if (frames === "one frame") {
        server.messages = [assistantRow("turn", [...first, ...second])];
        publish(server);
      } else {
        server.messages = [assistantRow("turn", first)];
        publish(server);
        server.messages = [assistantRow("turn", [...first, ...second])];
        publish(server);
      }
      await readAll();

      expect(appendedTexts()).toEqual([
        "Compilation succeeded",
        "Migration succeeded",
      ]);
    },
  );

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

describe("a send the chat cannot take", () => {
  async function refusedByHost(): Promise<void> {
    await dialLive(CALL);
    await say("deploy it");
    const server = chat(CALL.chatId);
    rejectSend(server, sentMessages(server)[0]);
  }

  async function connectionDown(): Promise<void> {
    await dialLive(CALL);
    disconnect(chat(CALL.chatId));
    await say("deploy it");
  }

  async function lostWithTheConnection(): Promise<void> {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    // Said during a turn, the app draws it as queued before the host has it.
    turnRunning(server, "turn-1");
    await say("deploy it");
    disconnect(server);
    expect(track.enabled).toBe(true);
    openChat(server);
  }

  it.each([
    { how: "the host refuses it", run: refusedByHost, sends: 1 },
    {
      how: "the connection goes before the host has it",
      run: lostWithTheConnection,
      sends: 1,
    },
    { how: "the connection is down", run: connectionDown, sends: 0 },
  ])(
    "switches the microphone off, says why, and ends unreachable once said, when $how",
    async ({ run, sends }) => {
      await run();

      expect(track.enabled).toBe(false);
      await say("and then this");
      expect(await spoken()).toEqual([UNREACHABLE]);
      expect(sentMessages(chat(CALL.chatId))).toHaveLength(sends);
      expect(phase()).toBe("live");

      voiceSays(UNREACHABLE);
      await untilQuiet();

      expect(phase()).toBe("idle");
      expect(useVoiceSessionStore.getState().endReason).toBe("unreachable");
    },
  );

  it("goes on when the chat a new connection shows holds the send the old one left unanswered", async () => {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    await say("deploy it");
    disconnect(server);
    server.messages = [heldRow(sentMessages(server)[0])];
    openChat(server);

    await untilQuiet();

    expect(phase()).toBe("live");
    expect(appendedTexts()).toEqual([]);
  });

  it("ends unreachable when the line can never be confirmed said", async () => {
    await refusedByHost();

    await advance(CONFIRM_WINDOW_MS * 6);

    expect(appendedTexts()).toContain(UNREACHABLE);
    expect(useVoiceSessionStore.getState().endReason).toBe("unreachable");
  });
});

describe("ending the call", () => {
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

  it("does not send an open span that is only an end phrase", async () => {
    await dialLive(CALL);
    speak("Goodbye");

    await endCall();

    expect(phase()).toBe("idle");
    expect(sentMessages(chat(CALL.chatId))).toEqual([]);
  });
});

describe("holding the floor while the bot's turn runs", () => {
  async function askedAndRunning(): Promise<ChatServer> {
    await dialLive(CALL);
    await say("run the tests");
    const server = chat(CALL.chatId);
    acceptSend(server, sentMessages(server)[0]);
    turnRunning(server, "turn-1");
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

    turnFails(server, "turn-1");
    publish(server);

    expect(await spoken()).toEqual([FAILURE]);
  });

  it("says no failure line when a reply came before the error", async () => {
    const server = await askedAndRunning();
    botSays(server, "partial", "Half done");

    turnFails(server, "turn-1");
    await readAll();

    expect(appendedTexts()).toEqual(["Half done"]);
  });

  it("says no failure line for a turn that had failed before the dial", async () => {
    const server = chat(CALL.chatId);
    server.messages = [failedTurn("turn-old")];
    await dialLive(CALL);

    botSays(server, "after", "Hello");
    await readAll();

    expect(appendedTexts()).toEqual(["Hello"]);
  });
});

describe("words said while a turn runs", () => {
  it.each([
    {
      settings: "unchanged",
      next: SETTINGS,
      policy: "after_safe_point",
    },
    {
      settings: "changed so a steer would end the turn",
      next: { ...SETTINGS, model: "claude-opus" },
      policy: "auto",
    },
  ])(
    "steers them into the turn only when the settings are $settings",
    async ({ next, policy }) => {
      const server = chat(CALL.chatId);
      server.activeTurn = runningTurn("turn-1");
      server.settings = next;
      await dialLive(CALL);

      await say("also the docs");

      expect(sentMessages(server)).toMatchObject([{ deliveryPolicy: policy }]);
    },
  );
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

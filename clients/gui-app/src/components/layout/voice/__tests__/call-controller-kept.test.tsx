/**
 * What a call keeps of the person's words when it cannot send them, what it
 * takes as new, and which of the person's messages are still owed a reply.
 */
import {
  advance,
  assistantRow,
  botSays,
  CALL,
  chat,
  dial,
  dialLive,
  disconnect,
  endCall,
  endTurn,
  engine,
  hearVoiceWithLevelDetection,
  HOST_ID,
  remoteSpeaking,
  appendedTexts,
  callbacksOf,
  closeForGood,
  chatStreamClient,
  okMint,
  openChat,
  openWindowed,
  order,
  phase,
  publish,
  readAll,
  recordTurnEnd,
  rejectSend,
  acceptSend,
  runningTurn,
  say,
  sendEvents,
  sentMessages,
  sentTexts,
  SETTINGS,
  setUpCall,
  settle,
  speak,
  spoken,
  startTurn,
  tearDownCall,
  toPerson,
  track,
  untilQuiet,
  userRow,
  voiceSays,
  world,
  type ChatServer,
  type SendFrame,
  type TurnEnd,
  onBothLists,
  serveList,
} from "./call-controller-harness";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  VoiceAvailabilityFetchResult,
  VoiceSessionMintFetchResult,
} from "@traycer-clients/shared/host-client/voice-sessions";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { RuntimeEvent } from "@traycer/protocol/host/agent/gui/agent-runtime";
import { userMessage } from "@/stores/chats/__tests__/held-records-host-fixture";
import { installChatOpenExpectation } from "@/lib/chats/chat-open-expectations";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import {
  __resetEpicParkingForTests,
  isEpicParked,
} from "@/lib/epics/epic-parking";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import {
  CALL_AWAY_LIMIT_MS,
  CALL_HOLD_DELAY_MS,
  CALL_HOLD_LINE,
  callFailureLine,
  callUnreachableLine,
  FIRST_HAND_OVER_DELAY_MS,
} from "@/lib/voice/call";
import {
  CONFIRM_WINDOW_MS,
  MAX_DELIVERY_ATTEMPTS,
} from "@/lib/voice/scheduler";
import { LATE_WORD_WAIT_MS } from "@/lib/voice/utterance-boundary";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { DEFAULT_CHAT_IDLE_TTL_MS } from "@/stores/chats/session-registry";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useUnsentMessageStore } from "@/stores/chats/unsent-message-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

const UNREACHABLE = callUnreachableLine("CI bot");
const FAILURE = callFailureLine("CI bot");

function unsent() {
  return Object.values(useUnsentMessageStore.getState().messages);
}

function textsOf(
  messages: ReadonlyArray<{ readonly content: SendFrame["content"] }>,
): ReadonlyArray<string> {
  return messages.map((message) => JSON.stringify(message.content));
}

/** Holds the call in its dial until the returned function lets it through. */
function holdDial(): () => Promise<void> {
  let answer: (result: VoiceSessionMintFetchResult) => void = () => undefined;
  world().mint.mockImplementationOnce(
    () =>
      new Promise<VoiceSessionMintFetchResult>((resolve) => {
        answer = resolve;
      }),
  );
  return async () => {
    answer(okMint("vs1"));
    await advance(FIRST_HAND_OVER_DELAY_MS);
  };
}

/** Another session of the same chat takes the registry's place. */
async function replaceSession(server: ChatServer): Promise<void> {
  const before = server.callbacks;
  server.autoOpen = false;
  act(() => {
    installChatOpenExpectation(
      CALL,
      { ownerUserId: "user-1", publicId: null },
      "chat",
    );
  });
  await settle();
  expect(server.callbacks).not.toBe(before);
}

function session() {
  return getChatSessionRegistry().peek(CALL.epicId, CALL.chatId, CALL.hostId);
}

beforeEach(setUpCall);
afterEach(tearDownCall);

describe("the chat under a call", () => {
  it("sends on the session that replaced the one it dialled with", async () => {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    await replaceSession(server);
    openChat(server);
    const replacement = session();

    await say("on the new stream");

    expect(sentTexts(server)).toEqual(["on the new stream"]);
    expect(
      Object.keys(replacement?.store.getState().pendingActions ?? {}),
    ).toHaveLength(1);
  });

  it("takes its own hold on a session another surface opens in place of an ended one", async () => {
    const registry = getChatSessionRegistry();
    const acquire = vi.spyOn(registry, "acquire");
    await dialLive(CALL);
    // The call's own scope, so the other surface's session is its replacement.
    const [target] = acquire.mock.calls[0];
    const other = createChatSessionStore({
      ...CALL,
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      userId: "user-1",
      onAuthError: null,
      onProviderAuthError: null,
      wakeTransport: null,
      streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
      streamClientFactory: chatStreamClient,
    });

    act(() => {
      registry.disposeForEpic(CALL.epicId);
      registry.acquire(target, () => other);
    });
    await settle();
    await say("on the replacement");

    expect(Object.keys(other.store.getState().pendingActions)).toHaveLength(1);
    // Settled, so that only a lease can keep the session past its idle time.
    const server = chat(CALL.chatId);
    const [frame] = sentMessages(server);
    acceptSend(server, frame);
    server.messages = [userRow(frame)];
    publish(server);
    act(() =>
      registry.releaseHandle(CALL.epicId, CALL.chatId, CALL.hostId, other),
    );
    await advance(DEFAULT_CHAT_IDLE_TTL_MS + 1_000);

    expect(session()).toBe(other);
  });

  it("ends as the person's own end when End is pressed on the unreachable line's last attempt", async () => {
    await dialLive(CALL);
    closeForGood(chat(CALL.chatId));
    await advance(CONFIRM_WINDOW_MS * (MAX_DELIVERY_ATTEMPTS - 1));
    expect(appendedTexts()).toEqual(
      Array.from({ length: MAX_DELIVERY_ATTEMPTS }, () => UNREACHABLE),
    );

    await endCall();

    expect(phase()).toBe("idle");
    expect(useVoiceSessionStore.getState().endReason).toBeNull();
  });

  it.each([
    { how: "its stream closes for good", take: closeForGood },
    {
      how: "the registry ends it with nothing in its place",
      take: () =>
        act(() => getChatSessionRegistry().disposeForEpic(CALL.epicId)),
    },
  ])(
    "ends a call where nobody is speaking as unreachable when $how",
    async ({ take }) => {
      await dialLive(CALL);
      await settle();

      take(chat(CALL.chatId));

      expect(track.enabled).toBe(false);
      expect(await spoken()).toEqual([UNREACHABLE]);
      voiceSays(UNREACHABLE);
      await untilQuiet();

      expect(phase()).toBe("idle");
      expect(useVoiceSessionStore.getState().endReason).toBe("unreachable");
      expect(engine().close).toHaveBeenCalled();
      expect(order).toContain("end-route");
    },
  );
});

describe("a mint that answers that there is no voice", () => {
  function offered(): string {
    return useVoiceSessionStore.getState().availability;
  }

  it("hides Call, and offers it again once the availability read is in", async () => {
    const mint = Promise.withResolvers<VoiceSessionMintFetchResult>();
    const reread = Promise.withResolvers<VoiceAvailabilityFetchResult>();
    world().mint.mockImplementationOnce(() => mint.promise);
    await dial(CALL);
    // A later read than the dial's own, which said the same.
    await advance(1);
    world().availability.mockImplementationOnce(() => reread.promise);

    await act(async () => {
      mint.resolve({ kind: "dormant" });
      await mint.promise;
    });
    await settle();
    expect(offered()).toBe("dormant");

    await act(async () => {
      reread.resolve({ kind: "ok", available: true, voiceSelection: null });
      await reread.promise;
    });
    await settle();

    expect(offered()).toBe("live");
  });

  it("leaves Call offered when the dial it answers was already over", async () => {
    const mint = Promise.withResolvers<VoiceSessionMintFetchResult>();
    world().mint.mockImplementationOnce(() => mint.promise);
    await dial(CALL);
    await endCall();
    await dialLive(CALL);
    // A read made now would not answer, so a hidden Call would stay hidden.
    world().availability.mockImplementation(
      () => Promise.withResolvers<VoiceAvailabilityFetchResult>().promise,
    );

    await act(async () => {
      mint.resolve({ kind: "dormant" });
      await mint.promise;
    });
    await settle();

    expect(offered()).toBe("live");
    expect(phase()).toBe("live");
  });
});

describe("parking the task of a call", () => {
  const ELSEWHERE = { ...CALL, epicId: "epic-elsewhere", chatId: "chat-far" };

  beforeEach(() => {
    __setAgentActivityPlaneAnsweringForTests();
  });

  afterEach(() => {
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  /** Opens the task's tab, hides the task, and lets the park window pass. */
  async function hideTask(epicId: string): Promise<void> {
    act(() => {
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId(`tab-${epicId}`, epicId, epicId);
      __syncEpicParkingOpenTabsForTests();
      setEpicSurfaceVisibility(epicId, "view", false);
    });
    await advance(PARK_HIDDEN_EPIC_AFTER_MS * 3);
  }

  function held(target: typeof CALL): boolean {
    return (
      getChatSessionRegistry().peek(
        target.epicId,
        target.chatId,
        target.hostId,
      ) !== null
    );
  }

  it("keeps the task and its quiet chat while the call runs, and parks it once the call ends", async () => {
    await dialLive(CALL);

    await hideTask(CALL.epicId);

    expect(isEpicParked(CALL.epicId)).toBe(false);
    expect(held(CALL)).toBe(true);

    await endCall();

    expect(isEpicParked(CALL.epicId)).toBe(true);
    expect(held(CALL)).toBe(false);
  });

  it("holds nothing of another task, whose idle chat parks during the call", async () => {
    await dialLive(ELSEWHERE);
    await endCall();
    await dialLive(CALL);
    expect(held(ELSEWHERE)).toBe(true);

    await hideTask(ELSEWHERE.epicId);

    expect(isEpicParked(ELSEWHERE.epicId)).toBe(true);
    expect(held(ELSEWHERE)).toBe(false);
  });
});

describe("words the voice acknowledged before the chat could take them", () => {
  /** Says `words`, then ends the call with the chat still not loaded. */
  async function endedBeforeTheChatLoaded(
    words: ReadonlyArray<string>,
    open: string | null,
  ): Promise<ChatServer> {
    const goLive = holdDial();
    await dial(CALL);
    const server = chat(CALL.chatId);
    disconnect(server);
    await goLive();
    for (const said of words) await say(said);
    if (open !== null) speak(open);

    await endCall();

    expect(phase()).toBe("idle");
    expect(useVoiceSessionStore.getState().endReason).toBeNull();
    expect(appendedTexts()).toEqual([]);
    expect(sentMessages(server)).toEqual([]);
    return server;
  }

  it("keeps them as Not sent, sends them once when the chat is back, and drops the copy when taken", async () => {
    const server = await endedBeforeTheChatLoaded(["deploy it"], null);
    expect(unsent()).toMatchObject([{ spoken: true, settings: SETTINGS }]);

    openChat(server);

    expect(sentTexts(server)).toEqual(["deploy it"]);
    expect(sentMessages(server)).toMatchObject([{ spoken: true }]);
    expect(unsent()).toHaveLength(1);
    acceptSend(server, sentMessages(server)[0]);
    expect(unsent()).toEqual([]);
    disconnect(server);
    openChat(server);
    expect(sentTexts(server)).toEqual(["deploy it"]);
  });

  it("leaves them Not sent with the reason when the host refuses them", async () => {
    const server = await endedBeforeTheChatLoaded(["deploy it"], null);
    openChat(server);

    rejectSend(server, sentMessages(server)[0]);

    expect(unsent()).toMatchObject([{ spoken: true, reason: "Refused" }]);
  });

  it("sends every utterance and what was still open, in order", async () => {
    const server = await endedBeforeTheChatLoaded(["first", "second"], "third");

    openChat(server);

    expect(sentTexts(server)).toEqual(["first", "second", "third"]);
  });

  it("still has them as Not sent when the chat never comes back", async () => {
    await endedBeforeTheChatLoaded(["deploy it"], null);

    act(() => getChatSessionRegistry().disposeForEpic(CALL.epicId));

    expect(unsent()).toHaveLength(1);
    expect(textsOf(unsent())[0]).toContain("deploy it");
  });

  it("keeps a sentence still open when the call began closing as unreachable", async () => {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    speak("and the docs");
    closeForGood(server);

    voiceSays("Okay.");
    await settle();
    await untilQuiet();
    voiceSays(UNREACHABLE);
    await untilQuiet();

    expect(phase()).toBe("idle");
    expect(sentMessages(server)).toEqual([]);
    expect(unsent()).toHaveLength(1);
    expect(textsOf(unsent())[0]).toContain("and the docs");
  });
});

onBothLists("what is new to the call ($list)", ({ focused }) => {
  beforeEach(() => serveList(focused));

  it("reads only the reply written while the stream was down since the dial", async () => {
    const server = chat(CALL.chatId);
    server.messages = [assistantRow("old", toPerson("block-old", "Yesterday"))];
    const goLive = holdDial();
    await dial(CALL);
    disconnect(server);
    await goLive();
    server.messages = [
      ...server.messages,
      assistantRow("new", toPerson("block-new", "Deploy finished")),
    ];

    openChat(server);
    await readAll();
    publish(server);
    await untilQuiet();

    expect(appendedTexts()).toEqual(["Deploy finished"]);
  });

  it("reads nothing of an older tail that replaces everything the call knows", async () => {
    const server = chat(CALL.chatId);
    server.autoOpen = false;
    await dialLive(CALL);
    openWindowed(
      server,
      [assistantRow("newest", toPerson("block-newest", "Latest"))],
      2,
    );

    openWindowed(
      server,
      [assistantRow("older", toPerson("block-older", "Ancient history"))],
      1,
    );
    await untilQuiet();

    expect(appendedTexts()).toEqual([]);
  });

  it("reads only what follows its own first message in a chat that was empty", async () => {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    await say("deploy it");
    const [frame] = sentMessages(server);
    disconnect(server);
    server.messages = [
      assistantRow("older", toPerson("block-older", "Ancient history")),
      userRow(frame),
      assistantRow("new", toPerson("block-new", "Deploy finished")),
    ];

    openChat(server);
    await readAll();

    expect(appendedTexts()).toEqual(["Deploy finished"]);
  });
});

onBothLists("what is owed, message by message ($list)", ({ focused }) => {
  beforeEach(() => serveList(focused));

  it("waits on each message from the turn that takes it, and fails only that one", async () => {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    await say("first");
    const [first] = sentMessages(server);
    acceptSend(server, first);
    startTurn(server, "turn-1", first);
    await say("second");
    const second = sentMessages(server)[1];
    acceptSend(server, second);
    botSays(server, "one", "Done with the first");
    await readAll();
    await advance(CALL_HOLD_DELAY_MS * 2);
    expect(appendedTexts()).toEqual(["Done with the first"]);

    endTurn(server, "turn-1", first.messageId, "completed");
    startTurn(server, "turn-2", second);
    await advance(CALL_HOLD_DELAY_MS - 1);
    expect(appendedTexts()).toHaveLength(1);
    await advance(1);
    await untilQuiet();
    expect(appendedTexts()).toEqual(["Done with the first", CALL_HOLD_LINE]);
    voiceSays(CALL_HOLD_LINE);
    endTurn(server, "turn-2", second.messageId, "failed");
    publish(server);
    await untilQuiet();

    expect(appendedTexts()).toEqual([
      "Done with the first",
      CALL_HOLD_LINE,
      FAILURE,
    ]);
  });

  async function askedAndRunning(): Promise<{
    readonly server: ChatServer;
    readonly frame: SendFrame;
  }> {
    await dialLive(CALL);
    await say("run the tests");
    const server = chat(CALL.chatId);
    const [frame] = sentMessages(server);
    acceptSend(server, frame);
    startTurn(server, "turn-1", frame);
    return { server, frame };
  }

  it.each([
    { end: "completed" as const, heard: [FAILURE] },
    { end: "stopped" as const, heard: [] },
  ])(
    "says $heard when a turn that said nothing to the person is $end",
    async ({ end, heard }) => {
      const { server, frame } = await askedAndRunning();

      endTurn(server, "turn-1", frame.messageId, end);
      await advance(CALL_HOLD_DELAY_MS * 2);

      expect(appendedTexts()).toEqual(heard);
    },
  );

  it("says no failure when a steer restarts the turn and the next one replies", async () => {
    const { server, frame } = await askedAndRunning();
    await say("and lint");
    const steered = sentMessages(server)[1];
    acceptSend(server, steered);

    recordTurnEnd(server, "turn-1", frame.messageId, "handed on");
    server.messages = [...server.messages, userRow(steered)];
    server.activeTurn = runningTurn("turn-2", steered.messageId);
    publish(server);
    botSays(server, "both", "Both done");
    endTurn(server, "turn-2", steered.messageId, "completed");
    await readAll();

    expect(appendedTexts()).toEqual(["Both done"]);
  });

  it("still owes a message that stands after the reply", async () => {
    const { server, frame } = await askedAndRunning();
    await say("and lint");
    const steered = sentMessages(server)[1];
    acceptSend(server, steered);

    server.messages = [
      ...server.messages,
      assistantRow("partial", toPerson("block-partial", "Tests passed")),
      userRow(steered),
    ];
    publish(server);
    endTurn(server, "turn-1", frame.messageId, "completed");
    await readAll();

    expect(appendedTexts()).toEqual(["Tests passed", FAILURE]);
  });

  it("keeps one wait, and what it owes, when the running turn takes a new id", async () => {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    await say("run the tests");
    const [frame] = sentMessages(server);
    acceptSend(server, frame);
    server.messages = [userRow(frame)];
    server.activeTurn = {
      ...runningTurn("host-turn", frame.messageId),
      status: "starting",
    };
    publish(server);
    await advance(CALL_HOLD_DELAY_MS / 2);
    server.activeTurn = runningTurn("harness-turn", frame.messageId);
    publish(server);

    await advance(CALL_HOLD_DELAY_MS / 2 - 1);
    expect(appendedTexts()).toEqual([]);
    await advance(1);
    expect(appendedTexts()).toEqual([CALL_HOLD_LINE]);
    voiceSays(CALL_HOLD_LINE);
    await advance(CALL_HOLD_DELAY_MS * 2);
    endTurn(server, "harness-turn", frame.messageId, "failed");
    await untilQuiet();

    expect(appendedTexts()).toEqual([CALL_HOLD_LINE, FAILURE]);
  });

  it("moves a message steered into the turn to the turn's new id", async () => {
    const { server, frame } = await askedAndRunning();
    await say("and lint");
    const steered = sentMessages(server)[1];
    acceptSend(server, steered);
    server.messages = [
      ...server.messages,
      assistantRow("partial", toPerson("block-partial", "Tests passed")),
      userRow(steered),
    ];
    publish(server);

    server.activeTurn = runningTurn("turn-renamed", frame.messageId);
    publish(server);
    endTurn(server, "turn-renamed", frame.messageId, "failed");
    await readAll();

    expect(appendedTexts()).toEqual(["Tests passed", FAILURE]);
  });

  it.each([
    { how: "shows the message", shown: true },
    { how: "does not have the message", shown: false },
  ])(
    "settles a send from a replaced session when the new one $how",
    async ({ shown }) => {
      await dialLive(CALL);
      const server = chat(CALL.chatId);
      await say("deploy it");
      const [frame] = sentMessages(server);
      await replaceSession(server);
      if (shown) server.messages = [userRow(frame)];

      openChat(server);
      await advance(CALL_HOLD_DELAY_MS * 2);

      expect(appendedTexts()).toEqual(shown ? [] : [UNREACHABLE]);
      expect(track.enabled).toBe(shown);
      expect(phase()).toBe("live");
    },
  );
});

describe("a turn that ended while a Focused view's chat was away", () => {
  async function askedAndRunningFocused(): Promise<{
    readonly server: ChatServer;
    readonly frame: SendFrame;
  }> {
    const server = chat(CALL.chatId);
    server.focused = true;
    await dialLive(CALL);
    await say("run the tests");
    const [frame] = sentMessages(server);
    acceptSend(server, frame);
    startTurn(server, "turn-1", frame);
    return { server, frame };
  }

  /** A message the host took as the stream dropped, before any turn had it. */
  async function takenAsTheStreamDropped(): Promise<{
    readonly server: ChatServer;
    readonly frame: SendFrame;
  }> {
    const server = chat(CALL.chatId);
    server.focused = true;
    await dialLive(CALL);
    await say("run the tests");
    const [frame] = sentMessages(server);
    acceptSend(server, frame);
    disconnect(server);
    server.messages = [userRow(frame)];
    return { server, frame };
  }

  /** A turn somebody else's message starts, and which says nothing. */
  async function unrelatedTurn(
    server: ChatServer,
    turnId: string,
    end: TurnEnd,
  ): Promise<void> {
    const messageId = `message-of-${turnId}`;
    server.messages = [...server.messages, userMessage(messageId, 3)];
    server.turnInProgress = true;
    server.activeTurn = runningTurn(turnId, messageId);
    publish(server);
    await advance(CALL_HOLD_DELAY_MS * 2);
    server.turnInProgress = false;
    endTurn(server, turnId, messageId, end);
    await untilQuiet();
  }

  it("says nothing for a message whose whole turn ran unseen, then or when a later turn ends", async () => {
    const { server } = await takenAsTheStreamDropped();

    openChat(server);
    await advance(CALL_HOLD_DELAY_MS * 2);
    await unrelatedTurn(server, "turn-2", "completed");
    await unrelatedTurn(server, "turn-3", "failed");

    expect(appendedTexts()).toEqual([]);
  });

  it("says the failure line at the reconnect when the turn failed and left only a command running", async () => {
    const { server, frame } = await askedAndRunningFocused();

    disconnect(server);
    // The event a snapshot carries is cut down and reads as an interruption.
    recordTurnEnd(server, "turn-1", frame.messageId, "handed on");
    server.activeTurn = null;
    server.turnInProgress = false;
    server.backgroundRunning = true;
    openChat(server);
    await readAll();
    expect(appendedTexts()).toEqual([FAILURE]);

    await unrelatedTurn(server, "turn-2", "completed");

    expect(appendedTexts()).toEqual([FAILURE]);
  });

  it.each([
    {
      then: "replies",
      finish: (server: ChatServer) => {
        server.messages = [
          ...server.messages,
          assistantRow("turn-1", toPerson("block-reply", "Tests passed")),
        ];
        publish(server);
      },
      heard: ["Tests passed"],
    },
    {
      then: "ends with no reply",
      finish: (server: ChatServer, frame: SendFrame) =>
        endTurn(server, "turn-1", frame.messageId, "completed"),
      heard: [FAILURE],
    },
  ])(
    "owes the message to a turn still activating at the reconnect, which $then",
    async ({ finish, heard }) => {
      const { server, frame } = await takenAsTheStreamDropped();
      server.turnInProgress = true;

      openChat(server);
      await advance(CALL_HOLD_DELAY_MS * 2);
      expect(appendedTexts()).toEqual([]);
      server.activeTurn = runningTurn("turn-1", frame.messageId);
      publish(server);
      finish(server, frame);
      await readAll();

      expect(appendedTexts()).toEqual(heard);
    },
  );

  it.each([
    {
      what: "finished with nothing drawn",
      meanwhile: (server: ChatServer) => {
        server.activeTurn = null;
      },
      heard: [FAILURE],
    },
    {
      what: "failed",
      meanwhile: (server: ChatServer, frame: SendFrame) => {
        recordTurnEnd(server, "turn-1", frame.messageId, "failed");
        server.activeTurn = null;
      },
      heard: [FAILURE],
    },
    {
      what: "was stopped",
      meanwhile: (server: ChatServer, frame: SendFrame) => {
        recordTurnEnd(server, "turn-1", frame.messageId, "stopped");
        server.activeTurn = null;
      },
      heard: [],
    },
    {
      what: "replied",
      meanwhile: (server: ChatServer) => {
        server.messages = [
          ...server.messages,
          assistantRow("turn-1", toPerson("block-reply", "Tests passed")),
        ];
        server.activeTurn = null;
      },
      heard: ["Tests passed"],
    },
    {
      what: "is still running",
      meanwhile: () => undefined,
      heard: [CALL_HOLD_LINE],
    },
  ])("says $heard when the turn $what", async ({ meanwhile, heard }) => {
    const { server, frame } = await askedAndRunningFocused();

    disconnect(server);
    meanwhile(server, frame);
    openChat(server);
    await readAll();
    publish(server);
    await advance(CALL_HOLD_DELAY_MS * 2);

    expect(appendedTexts()).toEqual(heard);
  });

  it("owes the message to the turn it was handed on to", async () => {
    const { server, frame } = await askedAndRunningFocused();

    disconnect(server);
    recordTurnEnd(server, "turn-1", frame.messageId, "handed on");
    server.messages = [...server.messages, userMessage("message-other", 3)];
    server.activeTurn = runningTurn("turn-2", "message-other");
    openChat(server);
    await advance(CALL_HOLD_DELAY_MS * 2);
    expect(appendedTexts()).toEqual([CALL_HOLD_LINE]);
    voiceSays(CALL_HOLD_LINE);

    endTurn(server, "turn-2", "message-other", "completed");
    await untilQuiet();

    expect(appendedTexts()).toEqual([CALL_HOLD_LINE, FAILURE]);
  });
});

onBothLists("words said while the chat reconnects ($list)", ({ focused }) => {
  beforeEach(() => serveList(focused));

  async function saidWhileDown(said: string): Promise<ChatServer> {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    disconnect(server);
    await say(said);
    return server;
  }

  /** The chat's connection comes back, and what waited for it goes. */
  async function comeBack(server: ChatServer): Promise<void> {
    openChat(server);
    await settle();
  }

  it.each([
    { when: "within the hold delay", away: CALL_HOLD_DELAY_MS - 1, heard: [] },
    {
      when: "past the hold delay",
      away: CALL_HOLD_DELAY_MS * 2,
      heard: [CALL_HOLD_LINE],
    },
  ])(
    "sends them once and stays live when the chat is back $when",
    async ({ away, heard }) => {
      const server = await saidWhileDown("deploy it");
      expect(sentMessages(server)).toEqual([]);
      expect(track.enabled).toBe(true);

      await advance(away);
      await comeBack(server);
      await advance(CALL_AWAY_LIMIT_MS * 2);

      expect(sentMessages(server)).toMatchObject([{ spoken: true }]);
      expect(appendedTexts()).toEqual(heard);
      expect(phase()).toBe("live");
      expect(track.enabled).toBe(true);
    },
  );

  it("ends unreachable at the bound when the chat does not come back, and sends the words when it does", async () => {
    const server = await saidWhileDown("deploy it");

    await advance(CALL_AWAY_LIMIT_MS - 1);
    expect(track.enabled).toBe(true);
    await advance(1);
    expect(track.enabled).toBe(false);
    expect(await spoken()).toEqual([CALL_HOLD_LINE, UNREACHABLE]);
    voiceSays(UNREACHABLE);
    await untilQuiet();

    expect(phase()).toBe("idle");
    expect(useVoiceSessionStore.getState().endReason).toBe("unreachable");
    expect(sentMessages(server)).toEqual([]);
    expect(unsent()).toMatchObject([{ spoken: true }]);
    await comeBack(server);
    expect(sentTexts(server)).toEqual(["deploy it"]);
  });

  describe("when the chat's computer changes owner meanwhile", () => {
    const PERSONAL = sandboxHostEntry(HOST_ID, null);
    const TEAM = sandboxHostEntry(HOST_ID, { id: "team-1", name: "Team" });
    beforeEach(() => installHostDirectoryRows([PERSONAL]));
    afterEach(() => resetHostDirectoryRows());

    it("keeps them as Not sent with the reason, and sends what is said after", async () => {
      const server = await saidWhileDown("deploy it");
      installHostDirectoryRows([TEAM]);
      await comeBack(server);
      expect(sentMessages(server)).toEqual([]);

      await say("and now this");

      expect(sentTexts(server)).toEqual(["and now this"]);
      expect(unsent()).toMatchObject([
        {
          spoken: true,
          settings: SETTINGS,
          reason: HOST_OWNER_CHANGED_MESSAGE,
        },
      ]);
      expect(textsOf(unsent())[0]).toContain("deploy it");
    });

    it("keeps them as Not sent when the call ended before the chat is back", async () => {
      const server = await saidWhileDown("deploy it");
      await endCall();
      installHostDirectoryRows([TEAM]);
      await comeBack(server);

      expect(sentMessages(server)).toEqual([]);
      expect(unsent()).toMatchObject([
        { spoken: true, reason: HOST_OWNER_CHANGED_MESSAGE },
      ]);
    });

    it("sends them when the owner is the same", async () => {
      const server = await saidWhileDown("deploy it");
      installHostDirectoryRows([PERSONAL]);
      await comeBack(server);

      expect(sentTexts(server)).toEqual(["deploy it"]);
      expect(unsent()).toEqual([]);
    });
  });

  it("counts the bound from the first words that wait", async () => {
    const server = await saidWhileDown("one");
    await advance(10_000);
    await say("another");

    // "another" took the wait for its last word as well.
    await advance(CALL_AWAY_LIMIT_MS - 10_000 - LATE_WORD_WAIT_MS - 1);
    expect(track.enabled).toBe(true);
    await advance(1);
    expect(track.enabled).toBe(false);
    await spoken();
    voiceSays(UNREACHABLE);
    await untilQuiet();

    expect(phase()).toBe("idle");
    await comeBack(server);
    expect(sentTexts(server)).toEqual(["one", "another"]);
  });

  it("sends them after what the store sends again for the lost connection", async () => {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    await say("first");
    disconnect(server);
    await say("second");

    await comeBack(server);

    expect(sentTexts(server)).toEqual(["first", "first", "second"]);
  });

  it("keeps the order when the call ends before the new connection has shown the chat", async () => {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    await say("first");
    disconnect(server);
    await say("second");
    act(() => callbacksOf(server).onConnectionStatus("open", null, null, null));

    await endCall();
    expect(sentTexts(server)).toEqual(["first"]);
    publish(server);

    expect(sentTexts(server)).toEqual(["first", "first", "second"]);
    expect(sentMessages(server).at(-1)).toMatchObject({ spoken: true });
  });

  it("drops a hold line the voice has not been given when the chat is gone for good", async () => {
    await dialLive(CALL);
    hearVoiceWithLevelDetection();
    const server = chat(CALL.chatId);
    botSays(server, "long", "A long report");
    await readAll();
    remoteSpeaking(true);
    disconnect(server);
    await say("deploy it");
    await advance(CALL_HOLD_DELAY_MS);
    expect(appendedTexts()).toEqual(["A long report"]);

    closeForGood(server);
    remoteSpeaking(false);

    expect(await spoken()).toEqual(["A long report", UNREACHABLE]);
    voiceSays(UNREACHABLE);
    await untilQuiet();
    expect(appendedTexts()).toEqual(["A long report", UNREACHABLE]);
    expect(phase()).toBe("idle");
    expect(useVoiceSessionStore.getState().endReason).toBe("unreachable");
  });

  it("closes at once, keeping the words, when the stream closes for good", async () => {
    const server = await saidWhileDown("deploy it");

    closeForGood(server);

    expect(track.enabled).toBe(false);
    expect(await spoken()).toEqual([UNREACHABLE]);
    voiceSays(UNREACHABLE);
    await untilQuiet();
    expect(phase()).toBe("idle");
    expect(sentMessages(server)).toEqual([]);
    expect(unsent()).toMatchObject([{ spoken: true }]);
  });
});

onBothLists("replies as they are written ($list)", ({ focused }) => {
  beforeEach(() => serveList(focused));

  function write(
    server: ChatServer,
    events: ReadonlyArray<RuntimeEvent>,
  ): void {
    for (const event of events) {
      callbacksOf(server).onBlockDelta({
        kind: "blockDelta",
        hasBinaryPayload: false,
        epicId: CALL.epicId,
        chatId: server.chatId,
        event,
      });
    }
  }

  it("reads each reply of one flush in order, a nested one too, and none again when the turn becomes a row", async () => {
    await dialLive(CALL);
    const server = chat(CALL.chatId);
    server.activeTurn = runningTurn("turn-1", "message-active");
    publish(server);
    const blocks: ReadonlyArray<RuntimeEvent> = [
      {
        type: "subagent.started",
        blockId: "a-subagent",
        timestamp: 2,
        name: "Helper",
      },
      ...sendEvents(
        {
          blockId: "block-a",
          parentBlockId: null,
          text: "Compilation succeeded",
          receiverAgentId: COURIER_PERSON_RECIPIENT,
        },
        "reached",
      ),
      ...sendEvents(
        {
          blockId: "block-b",
          parentBlockId: "a-subagent",
          text: "Migration succeeded",
          receiverAgentId: COURIER_PERSON_RECIPIENT,
        },
        "reached",
      ),
    ];

    act(() => write(server, blocks));
    await readAll();
    expect(appendedTexts()).toEqual([
      "Compilation succeeded",
      "Migration succeeded",
    ]);
    server.messages = [
      assistantRow("turn-1", [
        ...toPerson("block-a", "Compilation succeeded"),
        ...toPerson("block-b", "Migration succeeded"),
      ]),
    ];
    server.activeTurn = null;
    act(() =>
      callbacksOf(server).onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: CALL.epicId,
        chatId: server.chatId,
        runStatus: "idle",
        activeTurn: null,
      }),
    );
    publish(server);
    await untilQuiet();

    expect(appendedTexts()).toHaveLength(2);
  });
});

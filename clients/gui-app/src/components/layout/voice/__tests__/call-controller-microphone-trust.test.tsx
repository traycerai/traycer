import {
  CALL,
  advance,
  appendedTexts,
  botSays,
  chat,
  closeForGood,
  dial,
  driver,
  endCall,
  engine,
  engines,
  events,
  hearVoiceWithLevelDetection,
  loseVoiceLevelDetection,
  nextSessionExpiresIn,
  phase,
  renew,
  setUpCall,
  settle,
  speak,
  tearDownCall,
  voiceSays,
  world,
} from "./call-controller-harness";
import {
  MUTED,
  PROVING_MS,
  QUIET,
  SPEECH,
  audioContext,
  dialHearing,
  hearLevels,
  installMicrophone,
  microphone,
  readAloud,
  workletNode,
} from "./call-controller-microphone-support";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appLogger } from "@/lib/logger";
import {
  callUnreachableLine,
  FIRST_HAND_OVER_DELAY_MS,
  REMINT_AT_THE_LATEST_BEFORE_EXPIRY_MS,
  REMINT_BEFORE_EXPIRY_MS,
  REMINT_CONTEXT_USAGE_RATIO,
} from "@/lib/voice/call";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

const REPLY = "Deploy finished";
const NEXT = "Tests passed";
const LAST = "Release is out";
const HELD_LOG = "[voice] held back while the person was heard";

beforeEach(async () => {
  await setUpCall();
  installMicrophone();
});
afterEach(tearDownCall);

function reply(id: string, text: string): void {
  botSays(chat(CALL.chatId), id, text);
}

function speakingOn(ms: number): Promise<void> {
  return hearLevels(SPEECH, ms);
}

/** A reply that waits for the person's sound. */
async function holdReply(): Promise<void> {
  await dialHearing();
  await speakingOn(200);
  reply("one", REPLY);
  await speakingOn(500);
  expect(appendedTexts()).toEqual([]);
}

function setContextState(state: AudioContextState): void {
  const context = audioContext();
  context.state = state;
  act(() => {
    context.dispatchEvent(new Event("statechange"));
  });
}

function changeMicrophone(): void {
  act(() => {
    microphone().devices.dispatchEvent(new Event("devicechange"));
  });
}

function setMuted(muted: boolean): void {
  act(() => driver().setMuted(muted));
}

interface Loss {
  readonly when: string;
  readonly lose: () => Promise<void>;
  /** How time passes while the level is not relied on. */
  readonly pass: (ms: number) => Promise<void>;
  readonly regain: () => Promise<void>;
}

const LOSSES: ReadonlyArray<Loss> = [
  {
    when: "the audio context is suspended",
    lose: async () => {
      setContextState("suspended");
      await settle();
    },
    pass: speakingOn,
    regain: async () => {
      setContextState("running");
      await settle();
    },
  },
  {
    when: "the levels stop for longer than half a second",
    lose: () => advance(600),
    pass: advance,
    regain: () => settle(),
  },
  {
    when: "the microphone is changed",
    lose: async () => {
      changeMicrophone();
      await settle();
    },
    pass: speakingOn,
    regain: () => hearLevels(QUIET, PROVING_MS),
  },
  {
    when: "the person mutes the call",
    lose: async () => {
      setMuted(true);
      await settle();
    },
    pass: speakingOn,
    regain: async () => {
      setMuted(false);
      await settle();
    },
  },
];

describe("when the microphone's level is no longer relied on", () => {
  it.each(LOSSES)(
    "lets what waits go when $when, and holds again once it can tell",
    async ({ lose, pass, regain }) => {
      await holdReply();

      await lose();

      expect(appendedTexts()).toEqual([REPLY]);
      await readAloud(REPLY, pass);
      await pass(2_000);
      reply("two", NEXT);
      expect(appendedTexts()).toEqual([REPLY, NEXT]);
      await readAloud(NEXT, pass);
      await pass(2_000);

      await regain();
      await speakingOn(200);
      reply("three", LAST);
      expect(appendedTexts()).toEqual([REPLY, NEXT]);
      await hearLevels(QUIET, 1_100);
      expect(appendedTexts()).toEqual([REPLY, NEXT]);
      await hearLevels(QUIET, 100);
      expect(appendedTexts()).toEqual([REPLY, NEXT, LAST]);
    },
  );

  it("goes on holding through a gap in the levels of 200 ms", async () => {
    await holdReply();

    await advance(200);

    expect(appendedTexts()).toEqual([]);
  });

  it.each([
    { quietMs: 900, held: false },
    { quietMs: 1_000, held: true },
  ])(
    "holds after a changed microphone showed $quietMs ms of quiet: $held",
    async ({ quietMs, held }) => {
      await dialHearing();
      changeMicrophone();
      await hearLevels(QUIET, quietMs);
      await speakingOn(200);

      reply("one", REPLY);

      expect(appendedTexts()).toEqual(held ? [] : [REPLY]);
    },
  );

  it("lets what waits go when the voice's own level watch is lost, and holds again once it is back", async () => {
    // Without the voice's level a text is counted as read much later, and
    // `readAloud` would give the level back.
    const readUnwatched = async (line: string): Promise<void> => {
      voiceSays(line);
      await speakingOn(10_000);
    };
    await holdReply();

    loseVoiceLevelDetection();

    expect(appendedTexts()).toEqual([REPLY]);
    await readUnwatched(REPLY);
    reply("two", NEXT);
    expect(appendedTexts()).toEqual([REPLY, NEXT]);
    await readUnwatched(NEXT);

    hearVoiceWithLevelDetection();
    await speakingOn(200);
    reply("three", LAST);
    await hearLevels(QUIET, 1_100);
    expect(appendedTexts()).toEqual([REPLY, NEXT]);
    await hearLevels(QUIET, 100);
    expect(appendedTexts()).toEqual([REPLY, NEXT, LAST]);
  });

  it("does not hold for a new voice session until its own level watch is healthy", async () => {
    await holdReply();

    act(() => events().onClosed("connection"));
    await settle();
    expect(engines).toHaveLength(2);
    await speakingOn(FIRST_HAND_OVER_DELAY_MS - 100);
    expect(appendedTexts()).toEqual([]);
    await speakingOn(100);

    expect(appendedTexts()).toEqual([REPLY]);
  });
});

interface Unproven {
  readonly level: string;
  readonly prepare: () => void;
  readonly hear: () => Promise<void>;
}

const UNPROVEN: ReadonlyArray<Unproven> = [
  {
    level: "never shows a whole second of quiet",
    prepare: () => undefined,
    hear: async () => {
      await hearLevels(QUIET, 900);
      await speakingOn(100);
      await hearLevels(QUIET, 900);
    },
  },
  {
    level: "is digital silence where it should be quiet",
    prepare: () => undefined,
    hear: () => hearLevels(MUTED, 2_000),
  },
  {
    level: "has a worklet that cannot be loaded",
    prepare: () => {
      microphone().addModule.mockRejectedValueOnce(new Error("refused"));
    },
    hear: () => hearLevels(QUIET, 2_000),
  },
  {
    level: "has no audio context",
    prepare: () => {
      vi.stubGlobal("AudioContext", undefined);
    },
    hear: () => hearLevels(QUIET, 2_000),
  },
];

describe("a microphone level that never proves itself", () => {
  it.each(UNPROVEN)(
    "holds nothing when it $level",
    async ({ prepare, hear }) => {
      prepare();
      await dial(CALL);
      await hear();
      hearVoiceWithLevelDetection();
      await speakingOn(200);

      reply("one", REPLY);

      expect(appendedTexts()).toEqual([REPLY]);
    },
  );
});

function reportNearlyFullSession(): void {
  act(() =>
    events().onUsage({
      seconds: 60,
      contextUsageRatio: REMINT_CONTEXT_USAGE_RATIO,
    }),
  );
}

describe("renewing a session while the microphone hears the person", () => {
  it("replaces it only once they have been quiet, and gives the waiting reply to the new one alone", async () => {
    await holdReply();
    const [old] = engines;

    reportNearlyFullSession();
    await speakingOn(500);
    await hearLevels(QUIET, 1_100);
    expect(world().mint).toHaveBeenCalledTimes(1);
    await hearLevels(QUIET, 100);
    await settle();

    expect(world().mint).toHaveBeenCalledTimes(2);
    await hearLevels(QUIET, FIRST_HAND_OVER_DELAY_MS);
    expect(engines).toHaveLength(2);
    expect(old.appendCommentary).not.toHaveBeenCalled();
    expect(appendedTexts()).toEqual([REPLY]);
  });

  it("waits for their quiet with no text waiting either", async () => {
    await dialHearing();
    await speakingOn(500);

    reportNearlyFullSession();
    await hearLevels(QUIET, 1_100);
    expect(world().mint).toHaveBeenCalledTimes(1);
    await hearLevels(QUIET, 100);
    await settle();

    expect(world().mint).toHaveBeenCalledTimes(2);
  });

  it("replaces it at the latest time before it expires, though they still sound", async () => {
    const untilDueMs = 4_000;
    const untilLatestMs =
      untilDueMs +
      REMINT_BEFORE_EXPIRY_MS -
      REMINT_AT_THE_LATEST_BEFORE_EXPIRY_MS;
    nextSessionExpiresIn(REMINT_BEFORE_EXPIRY_MS + untilDueMs);
    const mintedAt = Date.now();
    await dialHearing();
    await speakingOn(mintedAt + untilDueMs - Date.now());
    expect(world().mint).toHaveBeenCalledTimes(1);
    // A word each 3 s keeps the sound counting, with none near the end.
    while (Date.now() + 3_000 < mintedAt + untilLatestMs) {
      speak(" and");
      await speakingOn(3_000);
    }
    speak(" and");
    await speakingOn(mintedAt + untilLatestMs - 100 - Date.now());
    expect(world().mint).toHaveBeenCalledTimes(1);
    expect(
      useVoiceSessionStore.getState().activity.inputActiveUntil,
    ).not.toBeNull();

    await speakingOn(100);

    expect(world().mint).toHaveBeenCalledTimes(2);
    expect(phase()).toBe("live");
  });
});

describe("the end of a call that listens to the microphone", () => {
  it("ends at once when the person hangs up while a reply waits", async () => {
    await holdReply();
    expect(phase()).toBe("live");

    const info = vi.spyOn(appLogger, "info");

    await endCall();

    expect(phase()).toBe("idle");
    expect(engine().close).toHaveBeenCalled();
    expect(engine().appendCommentary).not.toHaveBeenCalled();
    expect(info.mock.calls.filter(([message]) => message === HELD_LOG)).toEqual(
      [
        [
          HELD_LOG,
          { texts: 1, endedByLimit: 0, longestMs: 500, wasReliable: true },
        ],
      ],
    );
  });

  it("does not wait for a loud microphone to say that the bot is unreachable", async () => {
    await dialHearing();
    await speakingOn(500);
    expect(appendedTexts()).toEqual([]);

    closeForGood(chat(CALL.chatId));
    await settle();

    expect(appendedTexts()).toEqual([callUnreachableLine("CI bot")]);
  });

  it("logs one line of counts for each call", async () => {
    const info = vi.spyOn(appLogger, "info");
    const heldLines = () =>
      info.mock.calls.filter(([message]) => message === HELD_LOG);
    // One hold of 2 s that ends in quiet, and one that ends at its limit.
    await holdReply();
    await speakingOn(300);
    await hearLevels(QUIET, 1_200);
    await readAloud(REPLY, (ms) => hearLevels(QUIET, ms));
    await hearLevels(QUIET, PROVING_MS);
    await speakingOn(200);
    reply("two", NEXT);
    await speakingOn(3_300);
    expect(appendedTexts()).toEqual([REPLY]);
    await speakingOn(100);
    expect(appendedTexts()).toEqual([REPLY, NEXT]);
    expect(heldLines()).toEqual([]);
    await endCall();
    const first = [
      HELD_LOG,
      { texts: 2, endedByLimit: 1, longestMs: 3_400, wasReliable: true },
    ];
    expect(heldLines()).toEqual([first]);

    await dial(CALL);
    await hearLevels(MUTED, 2_000);
    hearVoiceWithLevelDetection();
    await speakingOn(500);
    await endCall();

    expect(heldLines()).toEqual([
      first,
      [
        HELD_LOG,
        { texts: 0, endedByLimit: 0, longestMs: 0, wasReliable: false },
      ],
    ]);
  });

  it("logs a hold that ran to 4.9 s as ended by the limit", async () => {
    const info = vi.spyOn(appLogger, "info");
    await holdReply();
    await speakingOn(500);
    speak("and");
    await speakingOn(1_500);
    speak(" then");
    await speakingOn(2_400);
    expect(appendedTexts()).toEqual([REPLY]);

    await endCall();

    expect(info.mock.calls.filter(([message]) => message === HELD_LOG)).toEqual(
      [
        [
          HELD_LOG,
          { texts: 1, endedByLimit: 1, longestMs: 1_200, wasReliable: true },
        ],
      ],
    );
  });

  it("lets go of everything it took to listen, and asked for the microphone once", async () => {
    const { devices } = microphone();
    const added = vi.spyOn(devices, "addEventListener");
    const removed = vi.spyOn(devices, "removeEventListener");
    await dialHearing();
    await renew();
    const context = audioContext();
    const node = workletNode();
    expect(node.port.onmessage).not.toBeNull();
    expect(context.close).not.toHaveBeenCalled();

    await endCall();

    expect(context.close).toHaveBeenCalledTimes(1);
    expect(context.source.disconnect).toHaveBeenCalled();
    expect(node.disconnect).toHaveBeenCalled();
    expect(added.mock.calls.map(([type]) => type)).toEqual(["devicechange"]);
    expect(removed.mock.calls).toEqual(added.mock.calls);
    expect(node.port.onmessage).toBeNull();
    expect(phase()).toBe("idle");
    expect(microphone().getUserMedia).toHaveBeenCalledTimes(1);
    expect(microphone().contexts).toHaveLength(1);
  });
});

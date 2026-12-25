import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  ownsLastCall,
  useVoiceSessionStore,
  type CallTarget,
  type VoiceSessionDriver,
  type VoiceSessionRecord,
} from "../voice-session-store";
import type { VoiceEngine } from "@/lib/voice/engine";

const TARGET: CallTarget = {
  epicId: "epic-1",
  chatId: "bot-1",
  hostId: "host-1",
};
const DRIVER: VoiceSessionDriver = {
  start: () => undefined,
  end: () => undefined,
  setMuted: () => undefined,
};
const ENGINE: VoiceEngine = {
  connect: () => Promise.resolve(),
  appendCommentary: () => undefined,
  appendThinking: () => undefined,
  close: () => Promise.resolve(),
};
const RECORD: VoiceSessionRecord = {
  id: "session-1",
  expiresAt: 0,
  engine: ENGINE,
};

beforeEach(() => {
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
});

describe("sessionConnecting", () => {
  it("begins a call with its focus and title, and clears the last end's line", () => {
    const store = useVoiceSessionStore.getState();
    store.sessionEnded("credits");
    store.appendInput("stale");

    store.sessionConnecting(TARGET, "Tracy");

    expect(useVoiceSessionStore.getState()).toMatchObject({
      phase: "connecting",
      focus: TARGET,
      callTitle: "Tracy",
      endReason: null,
      refusal: null,
      openSpan: "",
    });
  });

  it("moves the session token on connecting and on ended", () => {
    const store = useVoiceSessionStore.getState();
    store.sessionConnecting(TARGET, "Tracy");
    const connecting = useVoiceSessionStore.getState().sessionToken;
    store.sessionEnded(null);
    expect(useVoiceSessionStore.getState().sessionToken).toBe(connecting + 1);
  });
});

describe("sessionEnded", () => {
  it("forgets the call's state but keeps availability, the driver and the title for the ended line", () => {
    const store = useVoiceSessionStore.getState();
    store.setAvailability("live");
    store.setDriver(DRIVER);
    store.sessionConnecting(TARGET, "Tracy");
    store.sessionLive(RECORD);
    store.appendInput("hello");
    store.setCaptions(true);
    store.pushCaptionLine({ direction: "input", text: "hello" });

    store.sessionEnded("ended");

    expect(useVoiceSessionStore.getState()).toMatchObject({
      phase: "idle",
      focus: null,
      session: null,
      openSpan: "",
      captionLines: [],
      endReason: "ended",
      callTitle: "Tracy",
      availability: "live",
      driver: DRIVER,
    });
  });
});

describe("sessionRefused", () => {
  it("resets the call like an end but says a refusal, leaving endReason null, until it is cleared", () => {
    const store = useVoiceSessionStore.getState();
    store.setAvailability("live");
    store.setDriver(DRIVER);
    store.sessionConnecting(TARGET, "Tracy");

    store.sessionRefused("credits");

    expect(useVoiceSessionStore.getState()).toMatchObject({
      phase: "idle",
      refusal: "credits",
      endReason: null,
      focus: null,
      availability: "live",
      driver: DRIVER,
    });

    store.clearRefusal();
    expect(useVoiceSessionStore.getState()).toMatchObject({
      refusal: null,
    });
  });

  it("is replaced by the next start, and an end replaces a refusal rather than joining it", () => {
    const store = useVoiceSessionStore.getState();
    store.sessionRefused("credits");
    store.sessionConnecting(TARGET, "Tracy");
    expect(useVoiceSessionStore.getState()).toMatchObject({
      refusal: null,
    });

    store.sessionRefused("microphone");
    store.sessionEnded("ended");
    expect(useVoiceSessionStore.getState()).toMatchObject({
      refusal: null,
      endReason: "ended",
    });
  });
});

describe("placedFrom", () => {
  it.each([
    {
      how: "ends",
      finish: () => useVoiceSessionStore.getState().sessionEnded("ended"),
    },
    {
      how: "is refused",
      finish: () => useVoiceSessionStore.getState().sessionRefused("credits"),
    },
  ])("is kept after the call $how, for the line about it", ({ finish }) => {
    useVoiceSessionStore.getState().sessionConnecting(TARGET, "Tracy");

    finish();

    expect(useVoiceSessionStore.getState().placedFrom).toEqual(TARGET);
  });

  it("is replaced by the next call", () => {
    const store = useVoiceSessionStore.getState();
    const next: CallTarget = { ...TARGET, chatId: "bot-2" };
    store.sessionConnecting(TARGET, "Tracy");
    store.sessionEnded("ended");

    store.sessionConnecting(next, "Scout");

    expect(useVoiceSessionStore.getState().placedFrom).toEqual(next);
  });
});

describe("what the person said", () => {
  it("takeOpenSpanTo joins the deltas as they arrived and trims only the ends", () => {
    const store = useVoiceSessionStore.getState();
    store.appendInput(" Check ");
    store.appendInput("/src/");
    store.appendInput("voice.ts now. ");

    expect(
      store.takeOpenSpanTo(useVoiceSessionStore.getState().inputHeard),
    ).toBe("Check /src/voice.ts now.");
    expect(useVoiceSessionStore.getState().openSpan).toBe("");
  });

  it("takeOpenSpanTo takes what was said before the position only and leaves the rest for the next take", () => {
    const store = useVoiceSessionStore.getState();
    store.appendInput("First request.");
    const acknowledged = useVoiceSessionStore.getState().inputHeard;
    store.appendInput(" Then more.");

    expect(store.takeOpenSpanTo(acknowledged)).toBe("First request.");
    expect(useVoiceSessionStore.getState().openSpan).toBe(" Then more.");
    expect(
      store.takeOpenSpanTo(useVoiceSessionStore.getState().inputHeard),
    ).toBe("Then more.");
  });

  it("takeOpenSpanTo returns null, taking nothing, when nothing was said before the position", () => {
    const store = useVoiceSessionStore.getState();
    expect(store.takeOpenSpanTo(0)).toBeNull();

    store.appendInput("abc");
    expect(store.takeOpenSpanTo(0)).toBeNull();
    expect(useVoiceSessionStore.getState().openSpan).toBe("abc");
  });

  it("takeOpenSpanTo returns null for only blanks, and lets the blanks go", () => {
    const store = useVoiceSessionStore.getState();
    store.appendInput("   ");

    expect(store.takeOpenSpanTo(3)).toBeNull();
    expect(useVoiceSessionStore.getState().openSpan).toBe("");
  });

  it("keeps counting positions across a take", () => {
    const store = useVoiceSessionStore.getState();
    store.appendInput("one two");
    expect(store.takeOpenSpanTo(7)).toBe("one two");

    store.appendInput(" three four");
    expect(store.takeOpenSpanTo(13)).toBe("three");
    expect(store.takeOpenSpanTo(18)).toBe("four");
  });

  it("dropOpenSpan lets what was said go, and a later take is not shifted by it", () => {
    const store = useVoiceSessionStore.getState();
    store.appendInput("never mind");
    store.dropOpenSpan();
    expect(useVoiceSessionStore.getState().openSpan).toBe("");

    store.appendInput("go ahead now");

    expect(store.takeOpenSpanTo(18)).toBe("go ahead");
  });

  it.each([
    [
      "a new call begins",
      () => useVoiceSessionStore.getState().sessionConnecting(TARGET, "Tracy"),
    ],
    ["the call ends", () => useVoiceSessionStore.getState().sessionEnded(null)],
  ])("starts counting positions from nothing again when %s", (_when, reset) => {
    const store = useVoiceSessionStore.getState();
    store.appendInput("stale words");
    expect(store.takeOpenSpanTo(5)).toBe("stale");

    reset();
    expect(useVoiceSessionStore.getState().openSpan).toBe("");
    store.appendInput("fresh");

    expect(store.takeOpenSpanTo(5)).toBe("fresh");
  });
});

describe("pushCaptionLine", () => {
  it("stores nothing while captions are off", () => {
    useVoiceSessionStore
      .getState()
      .pushCaptionLine({ direction: "input", text: "hi" });
    expect(useVoiceSessionStore.getState().captionLines).toEqual([]);
  });

  it("extends the last line of the same direction and keeps the last four", () => {
    const store = useVoiceSessionStore.getState();
    store.setCaptions(true);
    store.pushCaptionLine({ direction: "input", text: "hel" });
    store.pushCaptionLine({ direction: "input", text: "lo" });
    expect(
      useVoiceSessionStore
        .getState()
        .captionLines.map(({ direction, text }) => ({ direction, text })),
    ).toEqual([{ direction: "input", text: "hello" }]);

    for (const direction of ["output", "input", "output", "input"] as const) {
      store.pushCaptionLine({ direction, text: direction });
    }
    const lines = useVoiceSessionStore.getState().captionLines;
    expect(lines.map((line) => line.direction)).toEqual([
      "output",
      "input",
      "output",
      "input",
    ]);
  });
});

describe("the sign-in a call's outcome belongs to", () => {
  it("forgets an idle store's line, title and placement when the sign-in is retired", () => {
    const store = useVoiceSessionStore.getState();
    store.sessionConnecting(TARGET, "Tracy");
    store.sessionEnded("connection");
    store.sessionConnecting(TARGET, "Tracy");
    store.sessionRefused("unavailable");

    useVoiceSessionStore.getState().retireSignIn();

    expect(useVoiceSessionStore.getState()).toMatchObject({
      endReason: null,
      refusal: null,
      callTitle: null,
      placedFrom: null,
    });
  });

  it("leaves a call in progress to its controller, and does not own what it leaves afterwards", () => {
    const store = useVoiceSessionStore.getState();
    store.sessionConnecting(TARGET, "Tracy");
    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(true);

    useVoiceSessionStore.getState().retireSignIn();

    expect(useVoiceSessionStore.getState()).toMatchObject({
      phase: "connecting",
      callTitle: "Tracy",
    });
    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(false);
    useVoiceSessionStore.getState().sessionEnded("connection");
    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(false);
  });

  it("gives a call placed after the retirement the new sign-in, and a claim gives it to the last call", () => {
    useVoiceSessionStore.getState().retireSignIn();
    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(false);

    useVoiceSessionStore
      .getState()
      .claimLastCallForSignIn(useVoiceSessionStore.getState().signIn);
    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(true);

    useVoiceSessionStore.getState().retireSignIn();
    useVoiceSessionStore.getState().sessionConnecting(TARGET, "Tracy");
    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(true);
  });

  it("claims nothing for a sign-in that a later retirement has moved past", () => {
    const before = useVoiceSessionStore.getState().signIn;
    useVoiceSessionStore.getState().retireSignIn();

    useVoiceSessionStore.getState().claimLastCallForSignIn(before);

    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(false);
  });
});

/**
 * A call belongs to the sign-in it was placed under, which ends when the
 * window loses its bearer or another account takes it. The auth store is
 * written as `AuthService` projects each step.
 */
describe("the sign-in a call belongs to, as the window's bearer comes and goes", () => {
  const ACCOUNT = "user-a";

  function signIn(userId: string): void {
    useAuthStore.setState({
      ...useAuthStore.getInitialState(),
      status: "signed-in",
      profile: { userId, userName: userId, email: `${userId}@example.test` },
      contextMetadata: { userId, username: userId },
    });
  }

  /** A credentials read fault: the bearer goes, and no retirement is named. */
  function readFault(): void {
    useAuthStore.getState().setSignedOutUnclassified();
  }

  function anEndedCall(): void {
    useVoiceSessionStore.getState().sessionConnecting(TARGET, "Tracy");
    useVoiceSessionStore.getState().sessionEnded("connection");
  }

  function owned(): boolean {
    return ownsLastCall(useVoiceSessionStore.getState());
  }

  beforeEach(() => {
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
    signIn(ACCOUNT);
    anEndedCall();
    expect(owned()).toBe(true);
  });

  afterEach(() => {
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("ends the line at a read fault, so the CLI's sign-out and the account's next sign-in show no old line", () => {
    readFault();
    expect(owned()).toBe(false);

    signIn(ACCOUNT);

    expect(owned()).toBe(false);
    expect(useVoiceSessionStore.getState().endReason).toBeNull();
  });

  it("gives A2 none of A1's call, and lets A2's own call, live or ended, keep A2's sign-in", () => {
    readFault();
    signIn(ACCOUNT);
    expect(owned()).toBe(false);

    useVoiceSessionStore.getState().sessionConnecting(TARGET, "Tracy");
    useVoiceSessionStore.getState().sessionLive(RECORD);
    const placedUnder = useVoiceSessionStore.getState().signIn;
    // The same account verified again, and its details re-projected.
    useAuthStore.getState().setCloudVerdictLoss("unreachable");
    signIn(ACCOUNT);

    expect(useVoiceSessionStore.getState().signIn).toBe(placedUnder);
    expect(owned()).toBe(true);
    useVoiceSessionStore.getState().sessionEnded("connection");
    expect(owned()).toBe(true);
  });

  it("leaves nothing that hides the next call after a read fault recovers", () => {
    readFault();
    signIn(ACCOUNT);
    expect(owned()).toBe(false);

    anEndedCall();

    expect(owned()).toBe(true);
    expect(useVoiceSessionStore.getState().endReason).toBe("connection");
  });

  it("ends the line when another account takes the window", () => {
    signIn("user-b");

    expect(owned()).toBe(false);
  });
});

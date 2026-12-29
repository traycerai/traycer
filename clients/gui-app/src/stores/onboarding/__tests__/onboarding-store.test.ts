import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { STORE_KEYS, persistKey } from "@/lib/persist";
import {
  onboardingCompletedCount,
  onboardingGuideCount,
  ONBOARDING_PERSIST_VERSION,
  useOnboardingStore,
  wasSetUpByVersion1,
} from "@/stores/onboarding/onboarding-store";

const PERSIST_KEY = persistKey(STORE_KEYS.onboarding);
/** The desktop, where every guide is on offer. */
const DESKTOP = { browserView: true };
/** The mobile app and the web build: no browser bridge, so no cookie guide. */
const NO_BROWSER = { browserView: false };

function resetStore(): void {
  window.localStorage.clear();
  useOnboardingStore.setState({
    setupProgress: { agents: -1, appearance: -1, cookies: -1 },
    setupReminderDismissed: false,
    moveInvitationAnswered: false,
    completedAt: null,
    completedInVersion2: false,
  });
}

describe("useOnboardingStore", () => {
  beforeEach(resetStore);
  afterEach(resetStore);

  it("initializes with nothing set up", () => {
    expect(useOnboardingStore.getState().completedAt).toBeNull();
    expect(useOnboardingStore.getState().setupProgress).toEqual({
      agents: -1,
      appearance: -1,
      cookies: -1,
    });
    expect(useOnboardingStore.getState().setupReminderDismissed).toBe(false);
    expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(false);
  });

  it("counts only the completed tour and setup guides", () => {
    expect(
      onboardingCompletedCount(useOnboardingStore.getState(), DESKTOP),
    ).toBe(0);

    useOnboardingStore.setState({
      setupProgress: { agents: 2, appearance: 4, cookies: 1 },
    });
    expect(
      onboardingCompletedCount(useOnboardingStore.getState(), DESKTOP),
    ).toBe(0);

    useOnboardingStore.getState().complete();
    useOnboardingStore.getState().completeSetup("agents");
    useOnboardingStore.getState().completeSetup("cookies");
    expect(
      onboardingCompletedCount(useOnboardingStore.getState(), DESKTOP),
    ).toBe(3);

    useOnboardingStore.getState().completeSetup("appearance");
    expect(
      onboardingCompletedCount(useOnboardingStore.getState(), DESKTOP),
    ).toBe(onboardingGuideCount(DESKTOP));
  });

  it("leaves a guide this shell cannot offer out of both counts", () => {
    // Without a browser bridge the cookie guide can never be finished, so a
    // checklist that counted it would read one short for ever - and the
    // reminder built on that difference would never go quiet.
    expect(onboardingGuideCount(NO_BROWSER)).toBe(
      onboardingGuideCount(DESKTOP) - 1,
    );

    useOnboardingStore.getState().complete();
    useOnboardingStore.getState().completeSetup("agents");
    useOnboardingStore.getState().completeSetup("appearance");
    expect(
      onboardingCompletedCount(useOnboardingStore.getState(), NO_BROWSER),
    ).toBe(onboardingGuideCount(NO_BROWSER));

    // Progress recorded anyway - a shell that CAN offer it still counts it.
    useOnboardingStore.getState().completeSetup("cookies");
    expect(
      onboardingCompletedCount(useOnboardingStore.getState(), NO_BROWSER),
    ).toBe(onboardingGuideCount(NO_BROWSER));
    expect(
      onboardingCompletedCount(useOnboardingStore.getState(), DESKTOP),
    ).toBe(onboardingGuideCount(DESKTOP));
  });

  it("complete marks the tour done with a timestamp", () => {
    useOnboardingStore.getState().complete();

    expect(typeof useOnboardingStore.getState().completedAt).toBe("number");
  });

  it("reset clears completion and setup reminder dismissal", () => {
    useOnboardingStore.getState().complete();
    useOnboardingStore.getState().completeSetup("agents");
    useOnboardingStore.getState().dismissSetupReminder();
    useOnboardingStore.getState().answerMoveInvitation();

    useOnboardingStore.getState().reset();

    expect(useOnboardingStore.getState().completedAt).toBeNull();
    expect(useOnboardingStore.getState().setupReminderDismissed).toBe(false);
    expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(false);
    expect(
      onboardingCompletedCount(useOnboardingStore.getState(), DESKTOP),
    ).toBe(0);
  });

  it("persists and rehydrates setup reminder dismissal", async () => {
    useOnboardingStore.getState().dismissSetupReminder();
    useOnboardingStore.getState().answerMoveInvitation();

    await useOnboardingStore.persist.rehydrate();

    expect(useOnboardingStore.getState().setupReminderDismissed).toBe(true);
    const raw = window.localStorage.getItem(PERSIST_KEY);
    const parsed = JSON.parse(raw ?? "{}") as {
      state?: {
        setupReminderDismissed?: boolean;
        moveInvitationAnswered?: boolean;
      };
    };
    expect(parsed.state?.setupReminderDismissed).toBe(true);
    expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(true);
    expect(parsed.state?.moveInvitationAnswered).toBe(true);
  });

  it("persists completedAt to localStorage under its store key", async () => {
    useOnboardingStore.getState().complete();

    // Let the persist middleware flush (microtask boundary is enough for
    // zustand/middleware persist with the default synchronous storage).
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const raw = window.localStorage.getItem(PERSIST_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw ?? "{}") as {
      state?: { completedAt?: number | null };
    };
    expect(typeof parsed.state?.completedAt).toBe("number");
  });

  it("persists setup progress", async () => {
    useOnboardingStore.getState().complete();
    useOnboardingStore.setState({
      setupProgress: { agents: 1, appearance: 2, cookies: 0 },
    });

    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const raw = window.localStorage.getItem(PERSIST_KEY);
    const parsed = JSON.parse(raw ?? "{}") as {
      state?: Record<string, unknown>;
    };
    const keys = Object.keys(parsed.state ?? {}).sort();

    expect(keys).toEqual([
      "completedAt",
      "completedInVersion2",
      "moveInvitationAnswered",
      "setupProgress",
      "setupReminderDismissed",
    ]);
    expect(parsed.state?.setupProgress).toEqual({
      agents: 1,
      appearance: 2,
      cookies: 0,
    });
  });

  it("tells a setup version 1 finished from its own, also after an edit and a new setup", async () => {
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: {
          completedAt: 1_600_000_000_000,
          setupReminderDismissed: false,
          setupProgress: { agents: 0, appearance: -1, cookies: -1 },
        },
        version: ONBOARDING_PERSIST_VERSION,
      }),
    );
    await useOnboardingStore.persist.rehydrate();
    expect(wasSetUpByVersion1(useOnboardingStore.getState())).toBe(true);

    useOnboardingStore.getState().dismissSetupReminder();
    await useOnboardingStore.persist.rehydrate();
    expect(wasSetUpByVersion1(useOnboardingStore.getState())).toBe(true);

    useOnboardingStore.getState().reset();
    expect(wasSetUpByVersion1(useOnboardingStore.getState())).toBe(false);
    useOnboardingStore.getState().complete();
    await useOnboardingStore.persist.rehydrate();
    expect(wasSetUpByVersion1(useOnboardingStore.getState())).toBe(false);
  });

  it("rehydrates completion from a record that still has a step", async () => {
    const timestamp = 1_600_000_000_000;
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: {
          completedAt: timestamp,
          step: 2,
          setupProgress: { agents: 0, appearance: 2, cookies: 1 },
        },
        version: ONBOARDING_PERSIST_VERSION,
      }),
    );

    await useOnboardingStore.persist.rehydrate();

    expect(useOnboardingStore.getState().completedAt).toBe(timestamp);
    expect(useOnboardingStore.getState().setupProgress).toEqual({
      agents: 0,
      appearance: 2,
      cookies: 1,
    });
  });

  it("defaults the invitation answer to false when a persisted blob predates the flag", async () => {
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: {
          completedAt: null,
          setupReminderDismissed: true,
          setupProgress: { agents: -1, appearance: -1, cookies: -1 },
        },
        version: ONBOARDING_PERSIST_VERSION,
      }),
    );

    await useOnboardingStore.persist.rehydrate();

    expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(false);
  });

  it("restores legacy state with default setup progress", async () => {
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: { completedAt: null, step: 3 },
        version: ONBOARDING_PERSIST_VERSION,
      }),
    );

    await useOnboardingStore.persist.rehydrate();

    expect(useOnboardingStore.getState().setupProgress).toEqual({
      agents: -1,
      appearance: -1,
      cookies: -1,
    });
  });

  it("recovers safely from malformed persisted setup progress", async () => {
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: {
          completedAt: null,
          setupProgress: { agents: 10, appearance: "later", cookies: 0 },
        },
        version: ONBOARDING_PERSIST_VERSION,
      }),
    );

    await useOnboardingStore.persist.rehydrate();

    expect(useOnboardingStore.getState().setupProgress).toEqual({
      agents: -1,
      appearance: -1,
      cookies: 0,
    });
  });

  // v1 predates the checklist, so everyone already using the app landed on
  // three open cards and a reminder toast for work they were not waiting on.
  it("settles an untouched checklist for a user who finished the tour before it existed", async () => {
    const timestamp = 1_600_000_000_000;
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: { completedAt: timestamp, setupReminderDismissed: false },
        version: 1,
      }),
    );

    await useOnboardingStore.persist.rehydrate();

    expect(useOnboardingStore.getState().completedAt).toBe(timestamp);
    expect(useOnboardingStore.getState().setupReminderDismissed).toBe(true);
    expect(
      onboardingCompletedCount(useOnboardingStore.getState(), DESKTOP),
    ).toBe(onboardingGuideCount(DESKTOP));
  });

  it("leaves a part-way checklist and an unfinished tour to the user", async () => {
    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({
        state: {
          completedAt: 1_600_000_000_000,
          setupProgress: { agents: -1, appearance: 2, cookies: -1 },
        },
        version: 1,
      }),
    );

    await useOnboardingStore.persist.rehydrate();

    expect(useOnboardingStore.getState().setupProgress).toEqual({
      agents: -1,
      appearance: 2,
      cookies: -1,
    });
    expect(useOnboardingStore.getState().setupReminderDismissed).toBe(false);

    window.localStorage.setItem(
      PERSIST_KEY,
      JSON.stringify({ state: { completedAt: null }, version: 1 }),
    );

    await useOnboardingStore.persist.rehydrate();

    expect(useOnboardingStore.getState().setupProgress).toEqual({
      agents: -1,
      appearance: -1,
      cookies: -1,
    });
    expect(useOnboardingStore.getState().setupReminderDismissed).toBe(false);
    expect(
      onboardingCompletedCount(useOnboardingStore.getState(), DESKTOP),
    ).toBe(0);
  });
});

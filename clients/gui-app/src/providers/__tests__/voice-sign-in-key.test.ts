import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import type {
  RendererAccountRetirement,
  RendererAccountRetirementStatus,
  SignInRetirementKey,
} from "@traycer-clients/shared/auth/account-retirement";
import { startDesktopAccountRetirements } from "@/providers/desktop-account-retirement";
import {
  startVoiceSignInKeys,
  type VoiceSignInSession,
} from "@/providers/voice-sign-in-key";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  ownsLastCall,
  useVoiceSessionStore,
} from "@/stores/voice/voice-session-store";

/**
 * A call's line belongs to the sign-in it ended under, and main's credential
 * evidence names that sign-in. A credentials read fault hides the sign-out
 * between two sign-ins of one account, and its receipt can reach this window
 * before or after the second one: neither order may move a line across.
 */

const ACCOUNT = "user-a";
const A1_RETIRED = "11111111-1111-4111-8111-111111111111";
/** A sign-in of an account that had no sign-out before it. */
const FIRST: SignInRetirementKey = { priorReceiptId: null };
/** A sign-in made after A1's sign-out. */
const AFTER_A1: SignInRetirementKey = { priorReceiptId: A1_RETIRED };
const A1_RECEIPT: RendererAccountRetirementStatus = {
  accountHash: accountBucketHash(ACCOUNT),
  id: A1_RETIRED,
  emailHashes: [],
  pending: true,
};

/** Main's answers, by bearer. A bearer it never saw has no answer. */
const main = new Map<string, SignInRetirementKey>();
const heldAnswers = new Map<string, PromiseWithResolvers<undefined>>();
/** Bearers main has answered for, in order. */
const answered: string[] = [];
let session: VoiceSignInSession = { token: null, userId: null };
const rotations = new Set<() => void>();
let stops: Array<() => void> = [];

function voice() {
  return useVoiceSessionStore.getState();
}

function startKeys(): void {
  stops.push(
    startVoiceSignInKeys({
      read: async (token) => {
        await heldAnswers.get(token)?.promise;
        answered.push(token);
        return main.get(token) ?? null;
      },
      subscribe: (listener) => {
        rotations.add(listener);
        const stopAuth = useAuthStore.subscribe(listener);
        return () => {
          rotations.delete(listener);
          stopAuth();
        };
      },
      current: () => session,
    }),
  );
}

function signIn(token: string): void {
  session = { token, userId: ACCOUNT };
  useAuthStore.setState({
    ...useAuthStore.getInitialState(),
    status: "signed-in",
    profile: {
      userId: ACCOUNT,
      userName: ACCOUNT,
      email: `${ACCOUNT}@example.test`,
    },
    contextMetadata: { userId: ACCOUNT, username: ACCOUNT },
  });
}

/** The read fault: the bearer and profile go, and no retirement is named. */
function readFault(): void {
  session = { token: null, userId: null };
  useAuthStore.getState().setSignedOutUnclassified();
}

function rotate(token: string): void {
  session = { ...session, token };
  for (const listener of rotations) listener();
}

async function keyKnown(key: SignInRetirementKey): Promise<void> {
  await vi.waitFor(() => {
    expect(voice().signInKey).toEqual({ kind: "known", ...key });
  });
}

function anEndedCall(): void {
  voice().sessionConnecting(
    { botId: "bot-1", hostId: "host-1", threadId: null },
    "Tracy",
  );
  voice().sessionEnded("connection");
}

/**
 * Main's receipt reconciler with its first read held until `release`.
 * `release` returns once the reconciler acknowledged the read's pending
 * receipts, so the read has been applied.
 */
function heldReceiptRead(): {
  release(receipts: readonly RendererAccountRetirementStatus[]): Promise<void>;
} {
  const answer =
    Promise.withResolvers<readonly RendererAccountRetirementStatus[]>();
  const acknowledged =
    Promise.withResolvers<readonly RendererAccountRetirement[]>();
  const retirements = startDesktopAccountRetirements({
    read: () => answer.promise,
    acknowledge: (receipts) => {
      acknowledged.resolve(receipts);
      return Promise.resolve();
    },
    failed: () => undefined,
  });
  stops.push(() => {
    retirements.dispose();
  });
  return {
    async release(receipts) {
      answer.resolve(receipts);
      await acknowledged.promise;
    },
  };
}

beforeEach(() => {
  main.clear();
  heldAnswers.clear();
  answered.length = 0;
  rotations.clear();
  session = { token: null, userId: null };
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
});

afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("a call's line across two sign-ins of one account", () => {
  it("is not drawn for A2 when A1's sign-out receipt reaches the window after A2 signed in", async () => {
    main.set("a1", FIRST);
    startKeys();
    signIn("a1");
    await keyKnown(FIRST);
    anEndedCall();
    expect(ownsLastCall(voice())).toBe(true);
    const receipts = heldReceiptRead();

    readFault();
    // The CLI signs A1 out while the window holds no bearer, and A signs in
    // again: main read A2 with A1's receipt beside it.
    main.set("a2", AFTER_A1);
    signIn("a2");
    await keyKnown(AFTER_A1);
    expect(ownsLastCall(voice())).toBe(false);
    expect(voice().endReason).toBeNull();

    await receipts.release([A1_RECEIPT]);
    expect(ownsLastCall(voice())).toBe(false);

    anEndedCall();
    expect(ownsLastCall(voice())).toBe(true);
  });

  it("keeps A2's line when A1's settled receipt is first read while a fault hides A2", async () => {
    main.set("a2", AFTER_A1);
    startKeys();
    signIn("a2");
    await keyKnown(AFTER_A1);
    anEndedCall();
    expect(ownsLastCall(voice())).toBe(true);
    const receipts = heldReceiptRead();

    readFault();
    // Another account's pending receipt shows when this read was applied.
    await receipts.release([
      { ...A1_RECEIPT, pending: false },
      {
        accountHash: accountBucketHash("user-b"),
        id: "22222222-2222-4222-8222-222222222222",
        emailHashes: [],
        pending: true,
      },
    ]);
    signIn("a2");
    await keyKnown(AFTER_A1);

    expect(ownsLastCall(voice())).toBe(true);
    expect(voice().endReason).toBe("connection");
  });
});

describe("a call's line within one sign-in", () => {
  it("survives a read fault that recovers to the same sign-in, rotated meanwhile", async () => {
    main.set("a1", FIRST);
    main.set("a1-rotated", FIRST);
    startKeys();
    signIn("a1");
    await keyKnown(FIRST);
    anEndedCall();

    readFault();
    signIn("a1-rotated");
    await keyKnown(FIRST);

    expect(ownsLastCall(voice())).toBe(true);
    expect(voice().endReason).toBe("connection");
  });

  it("stays drawn while a rotation of the held bearer is asked about", async () => {
    main.set("a1", FIRST);
    main.set("a1-rotated", FIRST);
    const answer = Promise.withResolvers<undefined>();
    heldAnswers.set("a1-rotated", answer);
    startKeys();
    signIn("a1");
    await keyKnown(FIRST);
    anEndedCall();

    rotate("a1-rotated");
    expect(ownsLastCall(voice())).toBe(true);

    answer.resolve(undefined);
    await keyKnown(FIRST);
    expect(ownsLastCall(voice())).toBe(true);
  });

  it("is held, not dropped, while main cannot tell which sign-in a bearer is", async () => {
    main.set("a2", AFTER_A1);
    startKeys();
    signIn("a2");
    await keyKnown(AFTER_A1);
    anEndedCall();

    readFault();
    signIn("a2-unread");
    await vi.waitFor(() => {
      expect(answered).toContain("a2-unread");
    });
    // The answer is applied in the continuations of that read.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(voice().signInKey).toEqual({ kind: "held" });
    expect(ownsLastCall(voice())).toBe(false);

    // Main reads the bearer once it is on disk.
    main.set("a2-read", AFTER_A1);
    rotate("a2-read");
    await keyKnown(AFTER_A1);
    expect(ownsLastCall(voice())).toBe(true);
    expect(voice().endReason).toBe("connection");
  });
});

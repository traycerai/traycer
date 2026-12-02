import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import type { RendererAccountRetirementStatus } from "@traycer-clients/shared/auth/account-retirement";
import { startDesktopAccountRetirements } from "@/providers/desktop-account-retirement";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  ownsLastCall,
  useVoiceSessionStore,
} from "@/stores/voice/voice-session-store";

/**
 * A call's last line belongs to the sign-in it ended under. A window whose
 * session a credentials read fault withdrew, without naming a retirement,
 * still holds that sign-in: only the account's actual retirement ends it,
 * here the sign-out receipt main reports when the CLI signs it out.
 */

const ACCOUNT = "user-a";

function signIn(userId: string): void {
  useAuthStore.setState({
    ...useAuthStore.getInitialState(),
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.test` },
    contextMetadata: { userId, username: userId },
  });
}

function anEndedCall(): void {
  const voice = useVoiceSessionStore.getState();
  voice.sessionConnecting(
    { botId: "bot-1", hostId: "host-1", threadId: null },
    "Tracy",
  );
  useVoiceSessionStore.getState().sessionEnded("connection");
}

/** Main's receipt reconciler, answering `receipts` and settling once it has read them. */
async function hearReceipts(
  receipts: readonly RendererAccountRetirementStatus[],
): Promise<() => void> {
  const read = Promise.withResolvers<undefined>();
  const retirements = startDesktopAccountRetirements({
    read: () => {
      read.resolve(undefined);
      return Promise.resolve(receipts);
    },
    acknowledge: () => Promise.resolve(),
    failed: () => undefined,
  });
  retirements.hear();
  await read.promise;
  await new Promise<void>((resolve) => {
    queueMicrotask(resolve);
  });
  return () => {
    retirements.dispose();
  };
}

let stop: (() => void) | null = null;

beforeEach(() => {
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useVoiceSessionStore.setState(useVoiceSessionStore.getInitialState(), true);
  signIn(ACCOUNT);
  anEndedCall();
  expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(true);
});

afterEach(() => {
  stop?.();
  stop = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("a voice sign-in held through a credentials read fault", () => {
  it("ends when the CLI's sign-out receipt for that account arrives, so the account's next sign-in shows no old line", async () => {
    useAuthStore.getState().setSignedOutUnclassified();
    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(true);

    stop = await hearReceipts([
      {
        accountHash: accountBucketHash(ACCOUNT),
        id: "receipt-1",
        pending: true,
        emailHashes: [],
      },
    ]);
    await expect
      .poll(() => ownsLastCall(useVoiceSessionStore.getState()))
      .toBe(false);
    signIn(ACCOUNT);

    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(false);
    expect(useVoiceSessionStore.getState().endReason).toBeNull();
  });

  it("keeps the line when the read recovers with no retirement", () => {
    useAuthStore.getState().setSignedOutUnclassified();
    signIn(ACCOUNT);

    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(true);
    expect(useVoiceSessionStore.getState().endReason).toBe("connection");
  });

  it("keeps the line when the receipt names another account", async () => {
    useAuthStore.getState().setSignedOutUnclassified();

    stop = await hearReceipts([
      {
        accountHash: accountBucketHash("user-b"),
        id: "receipt-b",
        pending: true,
        emailHashes: [],
      },
    ]);
    signIn(ACCOUNT);

    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(true);
  });

  it("leaves a live session's line to its own sign-out, whatever old receipt a sync reads", async () => {
    stop = await hearReceipts([
      {
        accountHash: accountBucketHash(ACCOUNT),
        id: "receipt-old",
        pending: false,
        emailHashes: [],
      },
    ]);

    expect(ownsLastCall(useVoiceSessionStore.getState())).toBe(true);
  });
});

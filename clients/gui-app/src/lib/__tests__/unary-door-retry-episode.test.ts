import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HostRpcError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostDoorStateKind } from "@traycer-clients/shared/host-transport/host-door-state";
import { DEFAULT_TRANSPORT_RETRY_POLICY } from "@traycer-clients/shared/host-transport/retrying-messenger";
import {
  clearHostDoorState,
  noteHostDoorState,
} from "@/stores/host/host-door-state-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  signInForUnaryTest,
  UNARY_DOOR_HOST_ID,
  unaryDoorHarness,
} from "./fixtures/unary-door-harness";

const EVERY_ATTEMPT = DEFAULT_TRANSPORT_RETRY_POLICY.maxRetries + 1;

function dialFailure(attempt: number): RetryableTransportError {
  return new RetryableTransportError({
    replaySafetyFromKey: false,
    code: "RPC_ERROR",
    message: `dial failed on attempt ${attempt}`,
    requestId: `req-attempt-${attempt}`,
    method: "host.status",
    fatalDetails: null,
  });
}

function noteDoor(kind: HostDoorStateKind): void {
  noteHostDoorState({ hostId: UNARY_DOOR_HOST_ID, kind, detail: null });
}

/** One unary call whose every send fails retryably, on a fake backoff clock. */
async function startFailingCall() {
  const harness = await unaryDoorHarness({
    hostId: UNARY_DOOR_HOST_ID,
    refusals: Array.from({ length: EVERY_ATTEMPT }, (_, index) =>
      dialFailure(index + 1),
    ),
  });
  const ending: { error: HostRpcError | null } = { error: null };
  const start = (): Promise<void> =>
    harness.call().then((error) => {
      ending.error = error;
    });
  return { harness, ending, start };
}

describe("a unary call's retries and the computer's door state", () => {
  beforeEach(() => {
    signInForUnaryTest();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    clearHostDoorState(UNARY_DOOR_HOST_ID);
    useAuthStore.getState().setSignedOut();
  });

  it("settles at its first retryable failure while nobody is signed in on the computer", async () => {
    const { harness, ending, start } = await startFailingCall();
    noteDoor("nobody-signed-in");

    const settled = start();
    // Every backoff the call could be waiting on runs out.
    await vi.runAllTimersAsync();
    await settled;

    expect(harness.sentBearers).toHaveLength(1);
    expect(ending.error?.requestId).toBe("req-attempt-1");
  });

  it.each([
    { door: null, label: "no door state" },
    { door: "keys-unavailable", label: "a door state that offers a retry" },
    {
      door: "host-claimed",
      label: "a door state that refuses for good for another reason",
    },
  ] as const)(
    "control: it makes every attempt of the app's budget with $label",
    async ({ door }) => {
      const { harness, ending, start } = await startFailingCall();
      if (door !== null) noteDoor(door);

      const settled = start();
      await vi.runAllTimersAsync();
      await settled;

      expect(harness.sentBearers).toHaveLength(EVERY_ATTEMPT);
      expect(ending.error?.requestId).toBe(`req-attempt-${EVERY_ATTEMPT}`);
    },
  );

  it("ends at the next failure when the door state arrives after the call has started", async () => {
    const { harness, ending, start } = await startFailingCall();
    const settled = start();
    // The first attempt has failed and the call waits out its backoff.
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.sentBearers).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
    noteDoor("nobody-signed-in");
    await vi.runAllTimersAsync();
    await settled;

    expect(harness.sentBearers).toHaveLength(2);
    expect(ending.error?.requestId).toBe("req-attempt-2");
  });
});

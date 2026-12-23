import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OlderHostUpdateRetry } from "../older-host-update-retry";
import type {
  ApplyStagedOk,
  ApplyStagedTrigger,
  MutationOutcome,
} from "../host-controller-types";
import type { HostBusyVerdict } from "../host-state";

vi.mock("../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type Outcome = MutationOutcome<ApplyStagedOk>;

const WHILE_BUSY_MS = 30_000;
const CHECK_MS = 5 * 60_000;
const BUSY: Outcome = {
  kind: "busy",
  continuation: "retry-with-force",
  message: "The host has work in progress.",
};
const UPDATED: Outcome = {
  kind: "ok",
  value: { appliedVersion: "2.0.0", runningActivated: true, applied: true },
};
const NOTHING_NEWER: Outcome = {
  kind: "ok",
  value: { appliedVersion: "1.5.4", runningActivated: true, applied: false },
};
const WAITS = { kind: "host-busy", message: "The host has work in progress." };

let verdict: HostBusyVerdict;
let olderHost: boolean;
let checkFailed: boolean;
const apply = vi.fn<(trigger: ApplyStagedTrigger) => Promise<Outcome>>();
const onChange = vi.fn();

function newRetry(): OlderHostUpdateRetry {
  return new OlderHostUpdateRetry({
    apply,
    runsOlderHost: async () => olderHost,
    probeHostBusy: async () => verdict,
    updateCheckFailed: () => checkFailed,
    onChange,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  verdict = "busy";
  olderHost = true;
  checkFailed = false;
  apply.mockReset();
  onChange.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("OlderHostUpdateRetry", () => {
  it("asks only whether the host is busy until its work is done, then updates", async () => {
    const retry = newRetry();
    await retry.follow(Promise.resolve(BUSY));
    expect(retry.current).toEqual(WAITS);

    await vi.advanceTimersByTimeAsync(4 * WHILE_BUSY_MS);
    expect(apply).not.toHaveBeenCalled();

    // The host is restarting: nothing to update right now.
    verdict = "no-host";
    await vi.advanceTimersByTimeAsync(WHILE_BUSY_MS);
    expect(apply).not.toHaveBeenCalled();

    verdict = "idle";
    apply.mockResolvedValue(UPDATED);
    await vi.advanceTimersByTimeAsync(WHILE_BUSY_MS);
    expect(apply).toHaveBeenCalledExactlyOnceWith("manual");
    expect(retry.current).toBeNull();
    await vi.advanceTimersByTimeAsync(CHECK_MS);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it.each([BUSY, { kind: "deferred", message: "Not ready." } as const])(
    "goes on with the update of the app's start ($kind)",
    async (outcome) => {
      const retry = newRetry();
      await retry.followLaunch(outcome);
      expect(retry.current).toEqual({
        kind: "host-busy",
        message: outcome.message,
      });

      // The version was kept on purpose meanwhile: nothing to say or do.
      verdict = "idle";
      apply.mockResolvedValue(NOTHING_NEWER);
      await vi.advanceTimersByTimeAsync(WHILE_BUSY_MS);
      expect(apply).toHaveBeenCalledExactlyOnceWith("launch");
      expect(retry.current).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("leaves a finished start alone, and a person's request first", async () => {
    const retry = newRetry();
    await retry.followLaunch(UPDATED);
    await retry.followLaunch({ kind: "failed", message: "", errorCode: null });
    expect(retry.current).toBeNull();

    await retry.follow(Promise.resolve(BUSY));
    await retry.followLaunch({ kind: "deferred", message: "Not ready." });
    verdict = "idle";
    apply.mockResolvedValue(UPDATED);
    await vi.advanceTimersByTimeAsync(WHILE_BUSY_MS);
    expect(apply).toHaveBeenCalledExactlyOnceWith("manual");
  });

  it("stops naming running work when something else keeps turning it away", async () => {
    const retry = newRetry();
    await retry.follow(Promise.resolve(BUSY));
    verdict = "idle";
    apply.mockResolvedValue({ kind: "deferred", message: "Switched off." });
    await vi.advanceTimersByTimeAsync(2 * WHILE_BUSY_MS);
    expect(retry.current).toEqual(WAITS);
    await vi.advanceTimersByTimeAsync(WHILE_BUSY_MS);
    expect(retry.current).toEqual({
      kind: "failed",
      message: "Switched off.",
      errorCode: null,
    });
    await vi.advanceTimersByTimeAsync(CHECK_MS);
    expect(apply).toHaveBeenCalledTimes(3);
  });

  it("goes on when new work, or another change, gets in first", async () => {
    const retry = newRetry();
    await retry.follow(Promise.resolve(BUSY));
    verdict = "idle";
    apply
      .mockResolvedValueOnce(BUSY)
      .mockResolvedValueOnce({ kind: "deferred", message: "Lock busy." })
      .mockResolvedValueOnce(UPDATED);
    await vi.advanceTimersByTimeAsync(2 * WHILE_BUSY_MS);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(retry.current).toEqual(WAITS);
    await vi.advanceTimersByTimeAsync(WHILE_BUSY_MS);
    expect(retry.current).toBeNull();
  });

  it("waits for work that began while the update was being installed", async () => {
    const deferred: Outcome = { kind: "deferred", message: "Not ready." };
    const retry = newRetry();
    verdict = "idle";
    await retry.follow(Promise.resolve(deferred));
    expect(retry.current).toBeNull();

    verdict = "busy";
    await retry.follow(Promise.resolve(deferred));
    expect(retry.current).toEqual({ kind: "host-busy", message: "Not ready." });
  });

  it("tells an unanswered check from an empty one, and checks again", async () => {
    checkFailed = true;
    const retry = newRetry();
    await retry.follow(Promise.resolve(NOTHING_NEWER));
    expect(retry.current).toEqual({ kind: "check-failed" });

    checkFailed = false;
    apply.mockResolvedValue(NOTHING_NEWER);
    await vi.advanceTimersByTimeAsync(CHECK_MS);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(retry.current).toEqual({ kind: "no-update" });

    apply.mockResolvedValue(BUSY);
    await vi.advanceTimersByTimeAsync(CHECK_MS);
    expect(retry.current).toEqual(WAITS);
  });

  it("stops once the host was updated another way", async () => {
    const retry = newRetry();
    await retry.follow(Promise.resolve(BUSY));
    olderHost = false;
    verdict = "idle";
    await vi.advanceTimersByTimeAsync(WHILE_BUSY_MS);
    expect(apply).not.toHaveBeenCalled();
    expect(retry.current).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves a host this app can use alone", async () => {
    olderHost = false;
    const retry = newRetry();
    await retry.follow(Promise.resolve(BUSY));
    await retry.follow(Promise.resolve(NOTHING_NEWER));
    expect(retry.current).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits while a person's own update runs", async () => {
    const retry = newRetry();
    await retry.follow(Promise.resolve(BUSY));
    verdict = "idle";
    const forced = Promise.withResolvers<Outcome>();
    const following = retry.follow(forced.promise);
    await vi.advanceTimersByTimeAsync(4 * WHILE_BUSY_MS);
    expect(apply).not.toHaveBeenCalled();
    forced.resolve(UPDATED);
    await following;
    expect(retry.current).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows its own failed attempt and makes no more", async () => {
    const failed: Outcome = {
      kind: "failed",
      message: "The background service failed to start.",
      errorCode: "E_SERVICE",
    };
    const retry = newRetry();
    // The person's own request shows its failure itself.
    await retry.follow(Promise.resolve(failed));
    expect(retry.current).toBeNull();

    await retry.follow(Promise.resolve(BUSY));
    verdict = "idle";
    apply.mockResolvedValue(failed);
    await vi.advanceTimersByTimeAsync(CHECK_MS);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(retry.current).toEqual(failed);
    void retry.follow(Promise.withResolvers<Outcome>().promise);
    expect(retry.current).toBeNull();
  });
});

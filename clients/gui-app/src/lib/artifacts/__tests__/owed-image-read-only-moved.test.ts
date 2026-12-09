/**
 * An owed image a tile handed over after its own read-only answer, then the task moves to a server that answers read-only to the owner.
 *
 * Its own file: a world started after another in one process reads a
 * server's answers in other error classes than its owner does, so a test that
 * needs the owner to recognise a server's own answer must start the first
 * world of its process.
 */
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  captureTimeouts,
  type CapturedTimeouts,
} from "@/lib/registries/test-support/captured-timeouts";
import {
  FIRST_ACCOUNT,
  restoreLastWorld,
} from "@/lib/registries/test-support/held-body-worlds";
import { callsOf } from "@/lib/artifacts/test-support/fake-image";
import {
  answerReadOnly,
  drivenUntil,
  recordKeys,
  startOwedWorld,
  waitForOneRecord,
} from "@/lib/artifacts/test-support/owed-image-worlds";

const reportableErrorToast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/reportable-error-toast", () => ({ reportableErrorToast }));

/** The owner's first wait before it sends again on the same session. */
const RETRY_FIRST_DELAY_MS = 2_000;

let locks: FakeWebLocks;
let timeouts: CapturedTimeouts | null = null;

beforeEach(() => {
  installFreshIndexedDb();
  locks = installFakeWebLocks();
  reportableErrorToast.mockClear();
});

afterEach(() => {
  cleanup();
  restoreLastWorld();
  locks.releaseAll();
  locks.restore();
  timeouts?.restore();
  timeouts = null;
});

describe("a server's read-only answer to the owner", () => {
  it("after a tile's own read-only answer handed the image over, the next server that answers read-only to the owner keeps the record, with no message and no timer", async () => {
    const name = "read-only-owner";
    timeouts = captureTimeouts([RETRY_FIRST_DELAY_MS], "owed-artifact-images");
    const first = await startOwedWorld(name, FIRST_ACCOUNT, true);
    await first.oweAfterReadOnly();
    await first.world.rig.drive();
    // The owner leaves the server that answered alone, with no timer.
    expect(timeouts.pending(RETRY_FIRST_DELAY_MS)).toBe(0);
    expect(first.server.calls).toEqual([]);
    await waitForOneRecord();
    const next = first.makeServer();
    await answerReadOnly(next);

    await first.moveTo(next);

    await drivenUntil(first.world, () =>
      expect(callsOf(next, "prepare")).toBe(1),
    );
    await first.world.rig.drive();
    // The next server's answer is no refusal either: the image stays owed.
    expect(await Promise.race([first.outcome(), Promise.resolve("owed")])).toBe(
      "owed",
    );
    expect(await recordKeys()).toHaveLength(1);
    expect(first.server.calls).toEqual([]);
    expect(callsOf(next, "prepare")).toBe(1);
    expect(timeouts.pending(RETRY_FIRST_DELAY_MS)).toBe(0);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  }, 20_000);
});

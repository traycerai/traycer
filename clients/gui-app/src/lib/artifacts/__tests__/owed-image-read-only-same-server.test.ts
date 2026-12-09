/**
 * An owed image a tile handed over after its own read-only answer, with no other server to take the task over.
 *
 * Its own file: a world started after another in one process reads a
 * server's answers in other error classes than its owner does, so a test that
 * needs the owner to recognise a server's own answer must start the first
 * world of its process.
 */
import { cleanup, waitFor } from "@testing-library/react";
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
  startOwedWorldWith,
} from "@/lib/artifacts/test-support/owed-image-worlds";

const reportableErrorToast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/reportable-error-toast", () => ({ reportableErrorToast }));

const TODAYS_MESSAGE = "Couldn't add the image to this artifact.";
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

function expectTodaysMessageOnce(): void {
  expect(reportableErrorToast).toHaveBeenCalledTimes(1);
  expect(reportableErrorToast).toHaveBeenCalledWith(
    TODAYS_MESSAGE,
    expect.anything(),
    expect.anything(),
  );
}

describe("a server's read-only answer to the owner", () => {
  it("after a tile's own read-only answer, with no other server, asks the same server once its wait is over, and its read-only answer refuses the picture", async () => {
    const name = "read-only-owner";
    timeouts = captureTimeouts([RETRY_FIRST_DELAY_MS], "owed-artifact-images");
    const first = await startOwedWorldWith(
      name,
      FIRST_ACCOUNT,
      true,
      answerReadOnly,
    );

    await first.oweAfterReadOnly();

    await waitFor(() =>
      expect(timeouts?.pending(RETRY_FIRST_DELAY_MS)).toBe(1),
    );
    await first.world.rig.drive();
    expect(callsOf(first.server, "prepare")).toBe(0);
    expect(await recordKeys()).toHaveLength(1);

    expect(timeouts.fire(RETRY_FIRST_DELAY_MS)).toBe(1);

    await drivenUntil(first.world, () =>
      expect(callsOf(first.server, "prepare")).toBe(1),
    );
    await expect(first.outcome()).resolves.toBe("refused");
    expect(callsOf(first.server, "prepare")).toBe(1);
    expect(await recordKeys()).toEqual([]);
    expectTodaysMessageOnce();
  }, 20_000);
});

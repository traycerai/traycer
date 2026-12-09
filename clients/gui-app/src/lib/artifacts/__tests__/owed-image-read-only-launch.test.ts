/**
 * An owed image the next launch finds on the device, and the serving server's
 * copy of the task is read-only. That is a fact about that server, not a
 * refusal: the record stays, and each launch sends it one Prepare.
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
import {
  callsOf,
  FAKE_IMAGE_HASH,
  FAKE_IMAGE_SRC,
} from "@/lib/artifacts/test-support/fake-image";
import {
  answerReadOnly,
  drivenUntil,
  IMAGE_BYTES,
  recordKeys,
  startOwedWorldWith,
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

/** The app ends: nothing of its teardown runs, and its locks are let go. */
function endProcess(): void {
  locks.releaseAll();
}

describe("a server's read-only answer to the owner", () => {
  it("keeps the record with no message and no timer, and sends that server one Prepare per launch", async () => {
    const name = "read-only-launch";
    // The record a window that was ended left on the device.
    const { createHeldBodyJournal } =
      await import("@/lib/persist/held-body-journal");
    createHeldBodyJournal().keepImage(
      FIRST_ACCOUNT,
      `epic-${name}`,
      `spec-${name}`,
      {
        bytes: IMAGE_BYTES,
        src: FAKE_IMAGE_SRC,
        attachmentHash: FAKE_IMAGE_HASH,
      },
    );
    await waitForOneRecord();
    endProcess();

    timeouts = captureTimeouts([RETRY_FIRST_DELAY_MS], "owed-artifact-images");
    const next = await startOwedWorldWith(
      name,
      FIRST_ACCOUNT,
      true,
      answerReadOnly,
    );

    await drivenUntil(next.world, () =>
      expect(callsOf(next.server, "prepare")).toBe(1),
    );
    await next.world.rig.drive();
    expect(callsOf(next.server, "prepare")).toBe(1);
    expect(callsOf(next.server, "commit")).toBe(0);
    expect(await recordKeys()).toHaveLength(1);
    expect(timeouts.pending(RETRY_FIRST_DELAY_MS)).toBe(0);
    expect(reportableErrorToast).not.toHaveBeenCalled();
    endProcess();

    // Another launch asks again, and the record is still there.
    const further = await startOwedWorldWith(
      name,
      FIRST_ACCOUNT,
      true,
      answerReadOnly,
    );
    await drivenUntil(further.world, () =>
      expect(callsOf(further.server, "prepare")).toBe(1),
    );
    expect(await recordKeys()).toHaveLength(1);
  }, 20_000);
});

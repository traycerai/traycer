/**
 * Dialog 142: an owed image the next launch finds on the device, and the serving
 * server answers that this account may no longer edit the task (`FORBIDDEN`).
 * That is a refusal of the picture, the one account answer the owner carries.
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
import {
  callsOf,
  FAKE_IMAGE_HASH,
  FAKE_IMAGE_SRC,
} from "@/lib/artifacts/test-support/fake-image";
import {
  answerPrepareWith,
  IMAGE_BYTES,
  recordKeys,
  startOwedWorld,
  startOwedWorldWith,
  waitForOneRecord,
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

/** The app ends: nothing of its teardown runs, and its locks are let go. */
function endProcess(): void {
  locks.releaseAll();
}

function expectTodaysMessageOnce(): void {
  expect(reportableErrorToast).toHaveBeenCalledTimes(1);
  expect(reportableErrorToast).toHaveBeenCalledWith(
    TODAYS_MESSAGE,
    expect.anything(),
    expect.anything(),
  );
}

describe("a FORBIDDEN answer to the owner", () => {
  it("refuses the picture: the record is gone, today's message shows once, and a further launch sends nothing", async () => {
    const name = "forbidden-owner";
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
    const next = await startOwedWorldWith(name, FIRST_ACCOUNT, true, (server) =>
      answerPrepareWith(server, "FORBIDDEN"),
    );

    // The owner's waits are held: each is ended when the owner reaches it.
    await waitFor(async () => {
      timeouts?.fire(RETRY_FIRST_DELAY_MS);
      await next.world.rig.drive();
      expect(await recordKeys()).toEqual([]);
    });
    expect(callsOf(next.server, "commit")).toBe(0);
    expect(callsOf(next.server, "prepare")).toBeGreaterThan(0);
    expectTodaysMessageOnce();
    endProcess();

    const further = await startOwedWorld(name, FIRST_ACCOUNT, true);
    await further.world.rig.drive();
    expect(further.server.calls).toEqual([]);
  }, 20_000);
});

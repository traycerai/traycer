/**
 * An owed image a tile handed over after its own read-only answer, with no other server to take the task over.
 *
 * Its own file: a world started after another in one process reads a
 * server's answers in other error classes than its owner does, so a test that
 * needs the owner to recognise a server's own answer must start the first
 * world of its process.
 */
import { act, cleanup } from "@testing-library/react";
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
  it("after a tile's own read-only answer, with no other server, nothing more is sent until the transport reconnects; then exactly one Prepare, and its read-only answer keeps the record", async () => {
    const name = "read-only-owner";
    timeouts = captureTimeouts([RETRY_FIRST_DELAY_MS], "owed-artifact-images");
    const first = await startOwedWorldWith(
      name,
      FIRST_ACCOUNT,
      true,
      answerReadOnly,
    );

    await first.oweAfterReadOnly();
    await first.world.rig.drive();

    // No timer ends the wait: the server stays alone.
    expect(timeouts.pending(RETRY_FIRST_DELAY_MS)).toBe(0);
    expect(callsOf(first.server, "prepare")).toBe(0);
    expect(await recordKeys()).toHaveLength(1);

    const handle = first.world.peekHandle();
    if (handle === null) throw new Error("expected the world's session");
    act(() => handle.store.setState({ hostTransportStatus: "reconnecting" }));
    act(() => handle.store.setState({ hostTransportStatus: "open" }));

    await drivenUntil(first.world, () =>
      expect(callsOf(first.server, "prepare")).toBe(1),
    );
    await first.world.rig.drive();
    expect(callsOf(first.server, "prepare")).toBe(1);
    expect(await recordKeys()).toHaveLength(1);
    expect(timeouts.pending(RETRY_FIRST_DELAY_MS)).toBe(0);
    expect(reportableErrorToast).not.toHaveBeenCalled();
  }, 20_000);
});

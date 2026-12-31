import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeBooleanSentinel } from "@traycer-clients/shared/host-lifecycle/durable/sentinel";
import { canonicalBooleanSentinelBytes } from "@traycer-clients/shared/host-lifecycle/durable/repair";
import type { BooleanSentinelRecord } from "@traycer-clients/shared/host-lifecycle/durable/sentinel";

/**
 * **Writer ↔ reader pinning for the removed-by-user sentinel** (macOS annex
 * §2.1.1: "Reader and writer must be pinned to each other by a test that runs
 * the *real writer* and feeds its actual output to the reader. A fixture the
 * product cannot produce proves nothing about either.").
 *
 * Misreading a cleared removal flag as true blocks host startup.
 *
 * The writer is REAL here: `markHostRemovedByUser` / `clearHostRemovedByUser`
 * go through `createJsonFileStore`'s real atomic write into a real temp
 * `userData` directory selected through a mocked `electron.app.getPath`.
 */

let userDataDir = "";

vi.mock("electron", () => ({
  app: {
    getPath: vi.fn(() => process.env.TRAYCER_TEST_USER_DATA ?? tmpdir()),
    isPackaged: false,
    getAppPath: vi.fn(() => "/tmp"),
  },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: { file: { level: "info" }, console: { level: "info" } },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

const {
  __resetHostRemovalStateForTest,
  clearHostRemovedByUser,
  isHostRemovedByUser,
  markHostRemovedByUser,
} = await import("../host-removal-state");

const SENTINEL_FILE = "host-removal-state.json";

async function decodeWrittenSentinel(): Promise<{
  readonly bytes: string;
  readonly decoded: BooleanSentinelRecord;
  readonly decodedAsStopSentinel: BooleanSentinelRecord;
}> {
  const bytes = await readFile(join(userDataDir, SENTINEL_FILE), "utf8");
  return {
    bytes,
    decoded: decodeBooleanSentinel(
      { kind: "bytes", text: bytes },
      "removedByUser",
    ),
    decodedAsStopSentinel: decodeBooleanSentinel(
      { kind: "bytes", text: bytes },
      "stoppedByUser",
    ),
  };
}

describe("removed-by-user sentinel: real writer → lifecycle reader", () => {
  beforeEach(async () => {
    userDataDir = await mkdtemp(join(tmpdir(), "traycer-removal-sentinel-"));
    process.env.TRAYCER_TEST_USER_DATA = userDataDir;
    __resetHostRemovalStateForTest();
  });

  afterEach(async () => {
    delete process.env.TRAYCER_TEST_USER_DATA;
    __resetHostRemovalStateForTest();
    await rm(userDataDir, { recursive: true, force: true });
  });

  it("decodes the real `clearHostRemovedByUser` output as observed(false)", async () => {
    await clearHostRemovedByUser();
    const { bytes, decoded } = await decodeWrittenSentinel();

    expect(JSON.parse(bytes)).toEqual({ removedByUser: false });
    expect(decoded).toEqual({ kind: "observed", value: false });
  });

  it("decodes the real `markHostRemovedByUser` output as observed(true)", async () => {
    await markHostRemovedByUser();
    const { bytes, decoded, decodedAsStopSentinel } =
      await decodeWrittenSentinel();

    expect(JSON.parse(bytes)).toEqual({ removedByUser: true });
    expect(decoded).toEqual({ kind: "observed", value: true });

    // At the stop-sentinel path, observed(true) would suppress startup.
    // A mismatched key must yield corrupt so startup and repair can proceed.
    expect(decodedAsStopSentinel).toEqual({ kind: "corrupt" });
  });

  /**
   * **The reverse pin: lifecycle encoder → the real shipped reader.**
   *
   * Everything above pins writer→reader. That is half a contract, and the
   * unpinned half is where this bug lived: `repair-canonical` rewrites this
   * file to canonical shape, and `parseRemovalState` — still shipping, still
   * the reader every auto-provision path goes through — recognises only
   * `removedByUser === true`. A bare `{"v":1,"value":true}` envelope therefore
   * read back as **false**, so `remove` would persist the user's decision and
   * the desktop would then reinstall the host it had just removed, at the next
   * login. Resurrect direction, on the one sentinel where the permissive
   * direction is not cheap.
   *
   * The fix is in the encoder: the canonical envelope carries the file's own
   * legacy key alongside `value`, so both readers see the same fact. This test
   * is what holds that — and it is what tells you whether it is safe to drop
   * the legacy key once `parseRemovalState` understands the envelope.
   */
  it("writes bytes the real shipped reader still understands", async () => {
    for (const value of [true, false]) {
      __resetHostRemovalStateForTest();
      await writeFile(
        join(userDataDir, SENTINEL_FILE),
        canonicalBooleanSentinelBytes("removed-by-user", value),
        "utf8",
      );

      // The shipped reader — the one `host-launch-converge`,
      // `host-health-respawn` and `host-login-item` all gate on.
      expect(await isHostRemovedByUser()).toBe(value);

      expect((await decodeWrittenSentinel()).decoded).toEqual({
        kind: "observed",
        value,
      });
    }
  });

  it("round-trips mark → clear, so both arms are reachable from the product", async () => {
    await markHostRemovedByUser();
    expect((await decodeWrittenSentinel()).decoded).toEqual({
      kind: "observed",
      value: true,
    });

    await clearHostRemovedByUser();
    expect((await decodeWrittenSentinel()).decoded).toEqual({
      kind: "observed",
      value: false,
    });
  });
});

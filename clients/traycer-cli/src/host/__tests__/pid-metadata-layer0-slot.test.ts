import { mkdtempSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

/**
 * The host writes pid.json for independently versioned CLI and desktop
 * readers. Ignore unknown keys while decoding known fields. A missing
 * layer0Slot means the old host recorded no guarantee.
 *
 * `homedir` is mocked because `HOST_HOME` is computed at module load from it,
 * so the temp dir has to be in place before `store/paths` is imported.
 */
const fakeHome = mkdtempSync(join(tmpdir(), "pid-layer0-"));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => fakeHome };
});

const { readHostPidMetadata } = await import("../pid-metadata");
const { hostPidMetadataPath } = await import("../../store/paths");

const BASE_RECORD = {
  pid: 4242,
  hostId: "host-4242",
  version: "1.2.3",
  websocketUrl: "ws://127.0.0.1:7100/rpc",
  startedAt: "2026-08-10T00:00:00.000Z",
};

async function writeRecord(record: Record<string, unknown>): Promise<void> {
  const path = hostPidMetadataPath(undefined);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, JSON.stringify(record), "utf8");
}

describe("pid.json layer0Slot cross-version tolerance", () => {
  afterAll(async () => {
    await rm(fakeHome, { recursive: true, force: true });
  });

  it("OLD RECORD: an absent layer0Slot reads as not-recorded, never guaranteed", async () => {
    await writeRecord({ ...BASE_RECORD, layer0: null });

    const parsed = await readHostPidMetadata(undefined);
    expect(parsed).not.toBeNull();
    expect(parsed?.layer0Slot).toBeNull();
    // The rest of the record is untouched by the new field's absence.
    expect(parsed?.pid).toBe(4242);
    expect(parsed?.hostId).toBe("host-4242");
  });

  it("NEW RECORD: an unknown key alongside layer0Slot does not break the parse", async () => {
    await writeRecord({
      ...BASE_RECORD,
      layer0: { status: "acquired", attemptId: "host-4242" },
      layer0Slot: {
        status: "degraded",
        attemptId: "host-4242",
        cause: "addon-load-failed",
        evidence: "Cannot find module 'lifecycle_lock.node'",
      },
      someFutureFieldThisReaderHasNeverHeardOf: { anything: [1, 2, 3] },
    });

    const parsed = await readHostPidMetadata(undefined);
    expect(parsed).not.toBeNull();
    expect(parsed?.layer0).toEqual({
      status: "acquired",
      attemptId: "host-4242",
    });
    expect(parsed?.layer0Slot).toEqual({
      status: "degraded",
      attemptId: "host-4242",
      cause: "addon-load-failed",
      evidence: "Cannot find module 'lifecycle_lock.node'",
    });
    expect(parsed?.websocketUrl).toBe("ws://127.0.0.1:7100/rpc");
  });

  it("a malformed layer0Slot degrades to unrecognized rather than sinking the file", async () => {
    // Fail-open on shape, fail-closed on meaning: losing host discovery over a
    // diagnostic field would be the worse trade, but an unreadable record must
    // not read as healthy either.
    await writeRecord({
      ...BASE_RECORD,
      layer0: null,
      layer0Slot: { status: "who-knows" },
    });

    const parsed = await readHostPidMetadata(undefined);
    expect(parsed).not.toBeNull();
    expect(parsed?.layer0Slot).toMatchObject({ status: "unrecognized" });
  });
});

import { useHome } from "../../../../../scripts/test-home";
import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Use an exited child's PID. A made-up PID could belong to a live process.
async function deadPid(): Promise<number> {
  const shortLived = spawn("sleep", ["0.1"]);
  const pid = await new Promise<number>((resolve, reject) => {
    shortLived.once("spawn", () => {
      if (shortLived.pid === undefined) {
        reject(new Error("spawned short-lived process has no pid"));
        return;
      }
      resolve(shortLived.pid);
    });
    shortLived.once("error", reject);
  });
  await new Promise<void>((resolve) =>
    shortLived.once("exit", () => resolve()),
  );
  return pid;
}

// The daemon polls the marker after launching a detached update. Set HOME
// before fresh imports so the real filesystem handoff uses an isolated root.

let restoreHome: (() => void) | undefined;
let workHome: string;

beforeEach(() => {
  workHome = mkdtempSync(join(tmpdir(), "traycer-update-progress-test-"));
  restoreHome = useHome(workHome);
  vi.resetModules();
});

afterEach(() => {
  restoreHome?.();
  rmSync(workHome, { recursive: true, force: true });
});

describe("update-progress-marker", () => {
  it("writes the marker at hostHomeDir/update-progress.json with state 'updating'", async () => {
    const { writeUpdateProgressMarker } =
      await import("../update-progress-marker");
    const { hostUpdateProgressMarkerPath } = await import("../../store/paths");
    await writeUpdateProgressMarker("production", {
      state: "updating",
      error: null,
      targetVersion: "1.4.0",
      updatedAt: "2026-07-03T00:00:00.000Z",
      writerId: "writer-a",
      writerStartIdentity: null,
    });
    const raw = readFileSync(
      hostUpdateProgressMarkerPath("production"),
      "utf8",
    );
    expect(JSON.parse(raw)).toEqual({
      state: "updating",
      error: null,
      targetVersion: "1.4.0",
      updatedAt: "2026-07-03T00:00:00.000Z",
      writerId: "writer-a",
      writerStartIdentity: null,
    });
  });

  it("rewrites the marker with state 'failed' and an error string on confirmed failure", async () => {
    const { writeUpdateProgressMarker, readUpdateProgressMarker } =
      await import("../update-progress-marker");
    await writeUpdateProgressMarker("production", {
      state: "updating",
      error: null,
      targetVersion: "1.4.0",
      updatedAt: "2026-07-03T00:00:00.000Z",
      writerId: "writer-a",
      writerStartIdentity: null,
    });
    await writeUpdateProgressMarker("production", {
      state: "failed",
      error: "host process (pid 123) is not alive",
      targetVersion: "1.4.0",
      updatedAt: "2026-07-03T00:01:00.000Z",
      writerId: "writer-a",
      writerStartIdentity: null,
    });
    const progress = await readUpdateProgressMarker("production");
    expect(progress).toEqual({
      state: "failed",
      error: "host process (pid 123) is not alive",
      targetVersion: "1.4.0",
      updatedAt: "2026-07-03T00:01:00.000Z",
      writerId: "writer-a",
      writerStartIdentity: null,
    });
  });

  it("deletes the marker on confirmed success, leaving nothing behind", async () => {
    const {
      writeUpdateProgressMarker,
      deleteUpdateProgressMarker,
      readUpdateProgressMarker,
    } = await import("../update-progress-marker");
    await writeUpdateProgressMarker("production", {
      state: "updating",
      error: null,
      targetVersion: "1.4.0",
      updatedAt: "2026-07-03T00:00:00.000Z",
      writerId: "writer-a",
      writerStartIdentity: null,
    });
    await deleteUpdateProgressMarker("production");
    expect(await readUpdateProgressMarker("production")).toBeNull();
  });

  it("keeps prod and dev markers isolated", async () => {
    const { writeUpdateProgressMarker, readUpdateProgressMarker } =
      await import("../update-progress-marker");
    await writeUpdateProgressMarker("production", {
      state: "updating",
      error: null,
      targetVersion: "1.0.0",
      updatedAt: "2026-07-03T00:00:00.000Z",
      writerId: "writer-a",
      writerStartIdentity: null,
    });
    await writeUpdateProgressMarker("dev", {
      state: "failed",
      error: "boom",
      targetVersion: "2.0.0",
      updatedAt: "2026-07-03T00:00:00.000Z",
      writerId: "writer-b",
      writerStartIdentity: null,
    });
    expect((await readUpdateProgressMarker("production"))?.state).toBe(
      "updating",
    );
    expect((await readUpdateProgressMarker("dev"))?.state).toBe("failed");
  });

  it("readUpdateProgressMarker returns null when no marker has ever been written", async () => {
    const { readUpdateProgressMarker } =
      await import("../update-progress-marker");
    expect(await readUpdateProgressMarker("production")).toBeNull();
  });

  it("a marker written without a writerId (older CLI) reads back with writerId null", async () => {
    const { readUpdateProgressMarker } =
      await import("../update-progress-marker");
    const { hostUpdateProgressMarkerPath } = await import("../../store/paths");
    const path = hostUpdateProgressMarkerPath("production");
    mkdirSync(dirname(path), { recursive: true });
    const legacyRecord = {
      state: "updating" as const,
      error: null,
      targetVersion: "1.4.0",
      updatedAt: "2026-07-03T00:00:00.000Z",
    };
    writeFileSync(path, `${JSON.stringify(legacyRecord, null, 2)}\n`, "utf8");
    expect(await readUpdateProgressMarker("production")).toEqual({
      ...legacyRecord,
      writerId: null,
      writerStartIdentity: null,
    });
  });

  it("progressRecord stamps the process identity and two records from this process share it", async () => {
    const { progressRecord, sameProgress } =
      await import("../update-progress-marker");
    const a = progressRecord({
      state: "updating",
      error: null,
      targetVersion: "1.4.0",
    });
    const b = progressRecord({
      state: "updating",
      error: null,
      targetVersion: "1.4.0",
    });
    expect(a.writerId).toMatch(/^\d+-[0-9a-f]{12}$/);
    expect(b.writerId).toBe(a.writerId);
    expect(sameProgress(a, { ...a, writerId: "someone-else" })).toBe(false);
    // The creation stamp is this process's own, as the shared reader
    // reports it (every CI platform produces one - the shared suite pins
    // that), and the comparator holds it like every other field.
    const { readProcessStartIdentity } =
      await import("../../store/process-identity");
    const own = readProcessStartIdentity(process.pid);
    expect(own).not.toBeNull();
    expect(a.writerStartIdentity).toBe(own);
    expect(b.writerStartIdentity).toBe(own);
    expect(
      sameProgress(a, { ...a, writerStartIdentity: `${own} recycled` }),
    ).toBe(false);
    expect(sameProgress(a, { ...a, writerStartIdentity: null })).toBe(false);
  });

  // Shared by the delete and replace conditional-swap suites: both back
  // `host update`'s marker reconciliation with the same compare-and-swap
  // primitive, and a scratch (`.reconcile-`) or staging (`.tmp-`) leftover in
  // either direction is the same kind of bug.
  const failed = {
    state: "failed" as const,
    error: "host did not become healthy",
    targetVersion: "1.4.0",
    updatedAt: "2026-07-03T00:00:00.000Z",
    writerId: "writer-a",
    writerStartIdentity: null,
  };

  function scratchAndStagingFiles(): string[] {
    const dir = join(workHome, ".traycer", "host");
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch (err) {
      if (
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        err.code === "ENOENT"
      ) {
        return [];
      }
      throw err;
    }
    return names.filter(
      (name) => name.includes(".reconcile-") || name.includes(".tmp-"),
    );
  }

  // The conditional delete backs `host update`'s stale-failure reconcile: it
  // decided from a marker it READ, and another updater can replace that
  // marker with a live `updating` before the unlink. Deleting unconditionally
  // there would erase the legacy path's only progress signal.
  describe("deleteUpdateProgressMarkerIfUnchanged", () => {
    it("clears the marker when it still reads exactly as expected", async () => {
      const {
        writeUpdateProgressMarker,
        readUpdateProgressMarker,
        deleteUpdateProgressMarkerIfUnchanged,
      } = await import("../update-progress-marker");
      await writeUpdateProgressMarker("production", failed);
      expect(
        await deleteUpdateProgressMarkerIfUnchanged("production", failed),
      ).toBe("cleared");
      expect(await readUpdateProgressMarker("production")).toBeNull();
    });

    it("leaves a marker that changed underneath - a live `updating` written by another updater survives", async () => {
      const {
        writeUpdateProgressMarker,
        readUpdateProgressMarker,
        deleteUpdateProgressMarkerIfUnchanged,
      } = await import("../update-progress-marker");
      await writeUpdateProgressMarker("production", failed);
      await writeUpdateProgressMarker("production", {
        state: "updating",
        error: null,
        targetVersion: "1.5.0",
        updatedAt: "2026-07-03T00:00:01.000Z",
        writerId: "writer-b",
        writerStartIdentity: null,
      });
      expect(
        await deleteUpdateProgressMarkerIfUnchanged("production", failed),
      ).toBe("changed");
      expect(await readUpdateProgressMarker("production")).toEqual({
        state: "updating",
        error: null,
        targetVersion: "1.5.0",
        updatedAt: "2026-07-03T00:00:01.000Z",
        writerId: "writer-b",
        writerStartIdentity: null,
      });
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("leaves no scratch behind on the cleared path either", async () => {
      const {
        writeUpdateProgressMarker,
        deleteUpdateProgressMarkerIfUnchanged,
      } = await import("../update-progress-marker");
      await writeUpdateProgressMarker("production", failed);
      await deleteUpdateProgressMarkerIfUnchanged("production", failed);
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("reports absent when there is no marker to clear", async () => {
      const { deleteUpdateProgressMarkerIfUnchanged } =
        await import("../update-progress-marker");
      expect(
        await deleteUpdateProgressMarkerIfUnchanged("production", failed),
      ).toBe("absent");
    });

    it("does not clear a byte-identical record written by ANOTHER writer in the same millisecond", async () => {
      const {
        writeUpdateProgressMarker,
        readUpdateProgressMarker,
        deleteUpdateProgressMarkerIfUnchanged,
      } = await import("../update-progress-marker");
      const theirRecord = { ...failed, writerId: "writer-b" };
      await writeUpdateProgressMarker("production", theirRecord);
      expect(
        await deleteUpdateProgressMarkerIfUnchanged("production", {
          ...theirRecord,
          writerId: "writer-a",
          writerStartIdentity: null,
        }),
      ).toBe("changed");
      expect(await readUpdateProgressMarker("production")).toEqual(theirRecord);
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    // Taking B's marker into scratch leaves the live path empty until restore.
    // The lock keeps C from claiming that gap and stranding B's live record.
    // Check at 150 ms, well before the 2 s lock deadline. A longer runner
    // stall can make C time out before release.
    it("holds the marker lock across the take and the restore: a create-if-absent racing a conditional clear WAITS, and the displaced live record is put back", async () => {
      let releaseTake: () => void = () => undefined;
      const takeHeld = new Promise<void>((resolve) => {
        releaseTake = resolve;
      });
      let takeReached: () => void = () => undefined;
      const takeStarted = new Promise<void>((resolve) => {
        takeReached = resolve;
      });
      vi.doMock("node:fs/promises", async (importOriginal) => {
        const actual =
          await importOriginal<typeof import("node:fs/promises")>();
        return {
          ...actual,
          // The take, then a pause with the live path empty and the lock
          // held - the window the lock exists to cover.
          rename: async (from: string, to: string) => {
            await actual.rename(from, to);
            if (to.includes(".reconcile-")) {
              takeReached();
              await takeHeld;
            }
          },
        };
      });
      try {
        const {
          writeUpdateProgressMarker,
          readUpdateProgressMarker,
          deleteUpdateProgressMarkerIfUnchanged,
          createUpdateProgressMarkerIfAbsent,
        } = await import("../update-progress-marker");
        const b = {
          state: "updating" as const,
          error: null,
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: "writer-b",
          writerStartIdentity: null,
        };
        await writeUpdateProgressMarker("production", b);
        // A clears "its" record - stale: the path holds B's.
        const clearByA = deleteUpdateProgressMarkerIfUnchanged("production", {
          ...b,
          writerId: "writer-a",
        });
        await takeStarted;
        // C claims the (momentarily empty) path.
        let cSettled = false;
        const claimByC = createUpdateProgressMarkerIfAbsent("production", {
          state: "updating",
          error: null,
          targetVersion: "1.8.0",
          updatedAt: "2026-07-03T00:03:00.000Z",
          writerId: "writer-c",
          writerStartIdentity: null,
        }).then((outcome) => {
          cSettled = true;
          return outcome;
        });
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(cSettled).toBe(false);
        releaseTake();
        expect(await clearByA).toBe("changed");
        expect(await claimByC).toBe("exists");
        expect(await readUpdateProgressMarker("production")).toEqual(b);
        expect(scratchAndStagingFiles()).toEqual([]);
      } finally {
        vi.doUnmock("node:fs/promises");
      }
    });

    it("restores via the wx fallback when link fails for a reason other than EEXIST", async () => {
      vi.doMock("node:fs/promises", async (importOriginal) => {
        const actual =
          await importOriginal<typeof import("node:fs/promises")>();
        return {
          ...actual,
          link: async () => {
            throw Object.assign(new Error("EPERM"), { code: "EPERM" });
          },
        };
      });
      try {
        const {
          writeUpdateProgressMarker,
          readUpdateProgressMarker,
          deleteUpdateProgressMarkerIfUnchanged,
        } = await import("../update-progress-marker");
        const a = {
          state: "updating" as const,
          error: null,
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: "writer-a",
          writerStartIdentity: null,
        };
        const b = {
          state: "updating" as const,
          error: null,
          targetVersion: "1.5.0",
          updatedAt: "2026-07-03T00:00:01.000Z",
          writerId: "writer-b",
          writerStartIdentity: null,
        };
        await writeUpdateProgressMarker("production", a);
        await writeUpdateProgressMarker("production", b);
        expect(
          await deleteUpdateProgressMarkerIfUnchanged("production", a),
        ).toBe("changed");
        expect(await readUpdateProgressMarker("production")).toEqual(b);
        expect(scratchAndStagingFiles()).toEqual([]);
      } finally {
        vi.doUnmock("node:fs/promises");
      }
    });

    it("reports `failed` (not `changed`) and retains the displaced marker in its scratch when neither restore route can land it", async () => {
      // Reporting `changed` would tell the caller another updater owns an
      // empty path.
      vi.doMock("node:fs/promises", async (importOriginal) => {
        const actual =
          await importOriginal<typeof import("node:fs/promises")>();
        return {
          ...actual,
          link: async () => {
            throw Object.assign(new Error("EPERM"), { code: "EPERM" });
          },
          writeFile: async (
            path: Parameters<typeof actual.writeFile>[0],
            data: Parameters<typeof actual.writeFile>[1],
            options: Parameters<typeof actual.writeFile>[2],
          ) => {
            if (
              typeof options === "object" &&
              options !== null &&
              "flag" in options &&
              options.flag === "wx"
            ) {
              throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
            }
            return actual.writeFile(path, data, options);
          },
        };
      });
      try {
        const {
          writeUpdateProgressMarker,
          readUpdateProgressMarker,
          deleteUpdateProgressMarkerIfUnchanged,
        } = await import("../update-progress-marker");
        const a = {
          state: "updating" as const,
          error: null,
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: "writer-a",
          writerStartIdentity: null,
        };
        const b = {
          state: "updating" as const,
          error: null,
          targetVersion: "1.5.0",
          updatedAt: "2026-07-03T00:00:01.000Z",
          writerId: "writer-b",
          writerStartIdentity: null,
        };
        await writeUpdateProgressMarker("production", a);
        await writeUpdateProgressMarker("production", b);
        expect(
          await deleteUpdateProgressMarkerIfUnchanged("production", a),
        ).toBe("failed");
        // Both link and exclusive write failed. Keep the displaced record
        // in scratch for recovery.
        expect(await readUpdateProgressMarker("production")).toBeNull();
        const scratchFiles = scratchAndStagingFiles().filter((name) =>
          name.includes(".reconcile-"),
        );
        expect(scratchFiles).toHaveLength(1);
        const scratchContents = readFileSync(
          join(workHome, ".traycer", "host", scratchFiles[0]),
          "utf8",
        );
        expect(JSON.parse(scratchContents)).toEqual(b);
      } finally {
        vi.doUnmock("node:fs/promises");
      }
    });
  });

  // Republish under the lock with exclusive creation. A read followed by
  // rename could overwrite a concurrent writer's bytes.
  describe("createUpdateProgressMarkerIfAbsent", () => {
    it("creates the marker when none exists, and the file decodes to `next`", async () => {
      const { createUpdateProgressMarkerIfAbsent, readUpdateProgressMarker } =
        await import("../update-progress-marker");
      const next = {
        state: "updating" as const,
        error: null,
        targetVersion: "1.6.0",
        updatedAt: "2026-07-03T00:00:00.000Z",
        writerId: "writer-a",
        writerStartIdentity: null,
      };
      expect(await createUpdateProgressMarkerIfAbsent("production", next)).toBe(
        "created",
      );
      expect(await readUpdateProgressMarker("production")).toEqual(next);
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("reports `exists` when a marker already stands, leaving its bytes byte-identical - the read-then-rename could not guarantee this", async () => {
      const { writeUpdateProgressMarker, createUpdateProgressMarkerIfAbsent } =
        await import("../update-progress-marker");
      const { hostUpdateProgressMarkerPath } =
        await import("../../store/paths");
      await writeUpdateProgressMarker("production", failed);
      const path = hostUpdateProgressMarkerPath("production");
      const before = readFileSync(path, "utf8");
      const next = {
        state: "updating" as const,
        error: null,
        targetVersion: "1.7.0",
        updatedAt: "2026-07-03T00:02:00.000Z",
        writerId: "writer-b",
        writerStartIdentity: null,
      };
      expect(await createUpdateProgressMarkerIfAbsent("production", next)).toBe(
        "exists",
      );
      expect(readFileSync(path, "utf8")).toBe(before);
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("leaves no stray `.tmp-*` staging file behind after either outcome", async () => {
      const { createUpdateProgressMarkerIfAbsent } =
        await import("../update-progress-marker");
      const created = {
        state: "updating" as const,
        error: null,
        targetVersion: "1.6.0",
        updatedAt: "2026-07-03T00:00:00.000Z",
        writerId: "writer-a",
        writerStartIdentity: null,
      };
      expect(
        await createUpdateProgressMarkerIfAbsent("production", created),
      ).toBe("created");
      expect(scratchAndStagingFiles()).toEqual([]);

      expect(
        await createUpdateProgressMarkerIfAbsent("production", {
          ...created,
          targetVersion: "1.7.0",
        }),
      ).toBe("exists");
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("replaces a MALFORMED file (a crash mid-write) instead of reporting `exists` forever", async () => {
      // Pairing a null read with `exists` would exhaust retries on every
      // update until someone removed the malformed file.
      const { createUpdateProgressMarkerIfAbsent, readUpdateProgressMarker } =
        await import("../update-progress-marker");
      const { hostUpdateProgressMarkerPath } =
        await import("../../store/paths");
      const path = hostUpdateProgressMarkerPath("production");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '{"state":"updating","targetVer');
      expect(await readUpdateProgressMarker("production")).toBeNull();
      const next = {
        state: "updating" as const,
        error: null,
        targetVersion: "1.6.0",
        updatedAt: "2026-07-03T00:00:00.000Z",
        writerId: "writer-a",
        writerStartIdentity: null,
      };
      expect(await createUpdateProgressMarkerIfAbsent("production", next)).toBe(
        "created",
      );
      expect(await readUpdateProgressMarker("production")).toEqual(next);
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("leaves an UNRECOGNISED record (a shape this CLI does not read) in place as `exists`", async () => {
      // An unknown state may belong to a newer writer whose liveness we
      // cannot judge. Preserve its bytes.
      const { createUpdateProgressMarkerIfAbsent, readUpdateProgressMarker } =
        await import("../update-progress-marker");
      const { hostUpdateProgressMarkerPath } =
        await import("../../store/paths");
      const path = hostUpdateProgressMarkerPath("production");
      mkdirSync(dirname(path), { recursive: true });
      const foreign =
        '{"state":"verifying","error":null,"targetVersion":"9.0.0","updatedAt":"2026-07-03T00:00:00.000Z","writerId":"7-ab"}';
      writeFileSync(path, foreign);
      expect(await readUpdateProgressMarker("production")).toBeNull();
      expect(
        await createUpdateProgressMarkerIfAbsent("production", {
          state: "updating",
          error: null,
          targetVersion: "1.6.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: "writer-a",
          writerStartIdentity: null,
        }),
      ).toBe("exists");
      expect(readFileSync(path, "utf8")).toBe(foreign);
      expect(scratchAndStagingFiles()).toEqual([]);
    });
  });

  describe("createUpdateProgressMarkerIfAbsent when the landing cannot happen", () => {
    it("answers `failed` (never `created`) when neither landing route finds the file or its directory, and leaves no staging file", async () => {
      // ENOENT on both link and the fallback read means no staging file
      // remains to recover. Creation still failed, so the caller must not
      // claim ownership of an empty path.
      vi.doMock("node:fs/promises", async (importOriginal) => {
        const actual =
          await importOriginal<typeof import("node:fs/promises")>();
        const enoent = (): never => {
          throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        };
        return {
          ...actual,
          link: async () => enoent(),
          readFile: async () => enoent(),
        };
      });
      try {
        const { createUpdateProgressMarkerIfAbsent, readUpdateProgressMarker } =
          await import("../update-progress-marker");
        const next = {
          state: "updating" as const,
          error: null,
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: "writer-a",
          writerStartIdentity: null,
        };
        expect(
          await createUpdateProgressMarkerIfAbsent("production", next),
        ).toBe("failed");
        expect(await readUpdateProgressMarker("production")).toBeNull();
        expect(scratchAndStagingFiles()).toEqual([]);
      } finally {
        vi.doUnmock("node:fs/promises");
      }
    });
  });

  // A failure stamp must compare against its own `updating` record or it
  // could overwrite a newer writer's progress.
  describe("replaceUpdateProgressMarkerIfUnchanged", () => {
    const expectedUpdating = {
      state: "updating" as const,
      error: null,
      targetVersion: "1.4.0",
      updatedAt: "2026-07-03T00:00:00.000Z",
      writerId: "writer-a",
      writerStartIdentity: null,
    };
    const failedNext = {
      state: "failed" as const,
      error: "host did not become healthy",
      targetVersion: "1.4.0",
      updatedAt: "2026-07-03T00:01:00.000Z",
      writerId: "writer-a",
      writerStartIdentity: null,
    };

    it("replaces the marker when it still reads exactly as expected", async () => {
      const {
        writeUpdateProgressMarker,
        readUpdateProgressMarker,
        replaceUpdateProgressMarkerIfUnchanged,
      } = await import("../update-progress-marker");
      await writeUpdateProgressMarker("production", expectedUpdating);
      expect(
        await replaceUpdateProgressMarkerIfUnchanged(
          "production",
          expectedUpdating,
          failedNext,
        ),
      ).toBe("replaced");
      expect(await readUpdateProgressMarker("production")).toEqual(failedNext);
    });

    it("leaves a marker that changed underneath - another updater's `updating` survives byte-for-byte", async () => {
      const {
        writeUpdateProgressMarker,
        readUpdateProgressMarker,
        replaceUpdateProgressMarkerIfUnchanged,
      } = await import("../update-progress-marker");
      await writeUpdateProgressMarker("production", expectedUpdating);
      const theirs = {
        state: "updating" as const,
        error: null,
        targetVersion: "1.5.0",
        updatedAt: "2026-07-03T00:00:01.000Z",
        writerId: "writer-b",
        writerStartIdentity: null,
      };
      await writeUpdateProgressMarker("production", theirs);
      expect(
        await replaceUpdateProgressMarkerIfUnchanged(
          "production",
          expectedUpdating,
          failedNext,
        ),
      ).toBe("changed");
      expect(await readUpdateProgressMarker("production")).toEqual(theirs);
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("treats an absent marker as changed - nothing is landed", async () => {
      const {
        readUpdateProgressMarker,
        replaceUpdateProgressMarkerIfUnchanged,
      } = await import("../update-progress-marker");
      expect(
        await replaceUpdateProgressMarkerIfUnchanged(
          "production",
          expectedUpdating,
          failedNext,
        ),
      ).toBe("changed");
      expect(await readUpdateProgressMarker("production")).toBeNull();
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("leaves no scratch or staging files behind on the replaced path", async () => {
      const {
        writeUpdateProgressMarker,
        replaceUpdateProgressMarkerIfUnchanged,
      } = await import("../update-progress-marker");
      await writeUpdateProgressMarker("production", expectedUpdating);
      await replaceUpdateProgressMarkerIfUnchanged(
        "production",
        expectedUpdating,
        failedNext,
      );
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("does not replace a byte-identical record written by ANOTHER writer in the same millisecond", async () => {
      const {
        writeUpdateProgressMarker,
        readUpdateProgressMarker,
        replaceUpdateProgressMarkerIfUnchanged,
      } = await import("../update-progress-marker");
      const theirRecord = { ...expectedUpdating, writerId: "writer-b" };
      await writeUpdateProgressMarker("production", theirRecord);
      expect(
        await replaceUpdateProgressMarkerIfUnchanged(
          "production",
          { ...expectedUpdating, writerId: "writer-a" },
          failedNext,
        ),
      ).toBe("changed");
      expect(await readUpdateProgressMarker("production")).toEqual(theirRecord);
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("still lands the replace via the wx fallback when link fails for a reason other than EEXIST", async () => {
      vi.doMock("node:fs/promises", async (importOriginal) => {
        const actual =
          await importOriginal<typeof import("node:fs/promises")>();
        return {
          ...actual,
          link: async () => {
            throw Object.assign(new Error("EPERM"), { code: "EPERM" });
          },
        };
      });
      try {
        const {
          writeUpdateProgressMarker,
          readUpdateProgressMarker,
          replaceUpdateProgressMarkerIfUnchanged,
        } = await import("../update-progress-marker");
        await writeUpdateProgressMarker("production", expectedUpdating);
        expect(
          await replaceUpdateProgressMarkerIfUnchanged(
            "production",
            expectedUpdating,
            failedNext,
          ),
        ).toBe("replaced");
        expect(await readUpdateProgressMarker("production")).toEqual(
          failedNext,
        );
        expect(scratchAndStagingFiles()).toEqual([]);
      } finally {
        vi.doUnmock("node:fs/promises");
      }
    });

    it("never throws even when every rm call rejects", async () => {
      vi.doMock("node:fs/promises", async (importOriginal) => {
        const actual =
          await importOriginal<typeof import("node:fs/promises")>();
        return {
          ...actual,
          rm: async () => {
            const err = Object.assign(new Error("EACCES"), {
              code: "EACCES",
            });
            throw err;
          },
        };
      });
      try {
        const {
          writeUpdateProgressMarker,
          readUpdateProgressMarker,
          deleteUpdateProgressMarkerIfUnchanged,
          replaceUpdateProgressMarkerIfUnchanged,
        } = await import("../update-progress-marker");
        // writeUpdateProgressMarker does not use rm, so it still works with
        // the mocked module.
        await writeUpdateProgressMarker("production", failed);
        await expect(
          deleteUpdateProgressMarkerIfUnchanged("production", failed),
        ).resolves.toBe("cleared");
        await writeUpdateProgressMarker("production", expectedUpdating);
        await expect(
          replaceUpdateProgressMarkerIfUnchanged(
            "production",
            expectedUpdating,
            failedNext,
          ),
        ).resolves.toBe("replaced");
        expect(await readUpdateProgressMarker("production")).toEqual(
          failedNext,
        );
      } finally {
        vi.doUnmock("node:fs/promises");
      }
    });

    // Stage before moving the live marker to scratch. A staging exception
    // must leave the original bytes in place and no temporary files.
    it('reports "failed" and leaves the live path untouched when the STAGING write throws, before the live record is ever taken', async () => {
      let plainWriteCalls = 0;
      vi.doMock("node:fs/promises", async (importOriginal) => {
        const actual =
          await importOriginal<typeof import("node:fs/promises")>();
        return {
          ...actual,
          writeFile: async (
            path: Parameters<typeof actual.writeFile>[0],
            data: Parameters<typeof actual.writeFile>[1],
            options: Parameters<typeof actual.writeFile>[2],
          ) => {
            const isWx =
              typeof options === "object" &&
              options !== null &&
              "flag" in options &&
              options.flag === "wx";
            // Target the failed record by content so extra setup writes
            // cannot shift the fault onto the initial updating record.
            if (!isWx && String(data).includes('"state": "failed"')) {
              plainWriteCalls += 1;
              throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
            }
            return actual.writeFile(path, data, options);
          },
        };
      });
      try {
        const {
          writeUpdateProgressMarker,
          readUpdateProgressMarker,
          replaceUpdateProgressMarkerIfUnchanged,
        } = await import("../update-progress-marker");
        await writeUpdateProgressMarker("production", expectedUpdating);
        expect(
          await replaceUpdateProgressMarkerIfUnchanged(
            "production",
            expectedUpdating,
            failedNext,
          ),
        ).toBe("failed");
        expect(await readUpdateProgressMarker("production")).toEqual(
          expectedUpdating,
        );
        expect(plainWriteCalls).toBe(1);
        expect(scratchAndStagingFiles()).toEqual([]);
      } finally {
        vi.doUnmock("node:fs/promises");
      }
    });
  });

  // Before taking the lock, defer to possible live writers. Discard a
  // replaced stale record so a dead writer's progress or an earlier
  // failure cannot mask the new outcome.
  describe("claimUpdateProgressMarkerBeforeLock", () => {
    const next = {
      state: "updating" as const,
      error: null,
      targetVersion: "1.8.0",
      updatedAt: "2026-07-03T00:03:00.000Z",
      writerId: "writer-next",
      writerStartIdentity: null,
    };

    it("publishes into an empty path", async () => {
      const { claimUpdateProgressMarkerBeforeLock, readUpdateProgressMarker } =
        await import("../update-progress-marker");
      expect(
        await claimUpdateProgressMarkerBeforeLock("production", next),
      ).toEqual({ outcome: "published" });
      expect(await readUpdateProgressMarker("production")).toEqual(next);
    });

    it("publishes over a MALFORMED file instead of deferring forever", async () => {
      // A null read followed by `exists` for a partial write would defer
      // every claim after three attempts.
      const { claimUpdateProgressMarkerBeforeLock, readUpdateProgressMarker } =
        await import("../update-progress-marker");
      const { hostUpdateProgressMarkerPath } =
        await import("../../store/paths");
      const path = hostUpdateProgressMarkerPath("production");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '{"state":"upd');
      expect(
        await claimUpdateProgressMarkerBeforeLock("production", next),
      ).toEqual({ outcome: "published" });
      expect(await readUpdateProgressMarker("production")).toEqual(next);
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("replaces a `failed` record regardless of its writerId - no writer is acting on a stamped failure - the replaced record is gone", async () => {
      const {
        writeUpdateProgressMarker,
        claimUpdateProgressMarkerBeforeLock,
        readUpdateProgressMarker,
      } = await import("../update-progress-marker");
      await writeUpdateProgressMarker("production", failed);
      expect(
        await claimUpdateProgressMarkerBeforeLock("production", next),
      ).toEqual({ outcome: "replaced-stale" });
      expect(await readUpdateProgressMarker("production")).toEqual(next);
    });

    // Windows lacks the `sleep` command used by deadPid().
    it.skipIf(process.platform === "win32")(
      "replaces an `updating` record whose writer process is dead - the replaced record is gone",
      async () => {
        const {
          writeUpdateProgressMarker,
          claimUpdateProgressMarkerBeforeLock,
          readUpdateProgressMarker,
        } = await import("../update-progress-marker");
        const pid = await deadPid();
        const deadWriterRecord = {
          state: "updating" as const,
          error: null,
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: `${pid}-abcdef`,
          writerStartIdentity: null,
        };
        await writeUpdateProgressMarker("production", deadWriterRecord);
        expect(
          await claimUpdateProgressMarkerBeforeLock("production", next),
        ).toEqual({ outcome: "replaced-stale" });
        expect(await readUpdateProgressMarker("production")).toEqual(next);
      },
    );

    it("defers to an `updating` record whose writer process is this very (live) process, leaving the file untouched", async () => {
      const {
        writeUpdateProgressMarker,
        claimUpdateProgressMarkerBeforeLock,
        readUpdateProgressMarker,
      } = await import("../update-progress-marker");
      const theirs = {
        state: "updating" as const,
        error: null,
        targetVersion: "1.4.0",
        updatedAt: "2026-07-03T00:00:00.000Z",
        writerId: `${process.pid}-abcdef`,
        writerStartIdentity: null,
      };
      await writeUpdateProgressMarker("production", theirs);
      expect(
        await claimUpdateProgressMarkerBeforeLock("production", next),
      ).toEqual({ outcome: "deferred" });
      expect(await readUpdateProgressMarker("production")).toEqual(theirs);
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("defers (fail-open) when the on-disk `updating` record has writerId null - an older CLI's marker, unprovable as abandoned", async () => {
      const { claimUpdateProgressMarkerBeforeLock, readUpdateProgressMarker } =
        await import("../update-progress-marker");
      const { hostUpdateProgressMarkerPath } =
        await import("../../store/paths");
      const path = hostUpdateProgressMarkerPath("production");
      mkdirSync(dirname(path), { recursive: true });
      const legacyRecord = {
        state: "updating" as const,
        error: null,
        targetVersion: "1.4.0",
        updatedAt: "2026-07-03T00:00:00.000Z",
      };
      writeFileSync(path, `${JSON.stringify(legacyRecord, null, 2)}\n`, "utf8");
      expect(
        await claimUpdateProgressMarkerBeforeLock("production", next),
      ).toEqual({ outcome: "deferred" });
      expect(await readUpdateProgressMarker("production")).toEqual({
        ...legacyRecord,
        writerId: null,
        writerStartIdentity: null,
      });
    });

    it("defers (fail-open) when the on-disk `updating` record's writerId is unparseable", async () => {
      const {
        writeUpdateProgressMarker,
        claimUpdateProgressMarkerBeforeLock,
        readUpdateProgressMarker,
      } = await import("../update-progress-marker");
      const theirs = {
        state: "updating" as const,
        error: null,
        targetVersion: "1.4.0",
        updatedAt: "2026-07-03T00:00:00.000Z",
        writerId: "not-a-pid",
        writerStartIdentity: null,
      };
      await writeUpdateProgressMarker("production", theirs);
      expect(
        await claimUpdateProgressMarkerBeforeLock("production", next),
      ).toEqual({ outcome: "deferred" });
      expect(await readUpdateProgressMarker("production")).toEqual(theirs);
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    // Create, replace and claim must distinguish I/O failure on both link
    // and exclusive write from contention, which callers retry or defer.
    function mockUnlandableWrites(): void {
      vi.doMock("node:fs/promises", async (importOriginal) => {
        const actual =
          await importOriginal<typeof import("node:fs/promises")>();
        return {
          ...actual,
          link: async () => {
            throw Object.assign(new Error("EPERM"), { code: "EPERM" });
          },
          writeFile: async (
            path: Parameters<typeof actual.writeFile>[0],
            data: Parameters<typeof actual.writeFile>[1],
            options: Parameters<typeof actual.writeFile>[2],
          ) => {
            if (
              typeof options === "object" &&
              options !== null &&
              "flag" in options &&
              options.flag === "wx"
            ) {
              throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
            }
            return actual.writeFile(path, data, options);
          },
        };
      });
    }

    // Fail only the first exclusive write so the stamp fails but the
    // restore from scratch can succeed.
    function mockStampFailsRestoreSucceeds(): void {
      let wxWriteCalls = 0;
      vi.doMock("node:fs/promises", async (importOriginal) => {
        const actual =
          await importOriginal<typeof import("node:fs/promises")>();
        return {
          ...actual,
          link: async () => {
            throw Object.assign(new Error("EPERM"), { code: "EPERM" });
          },
          writeFile: async (
            path: Parameters<typeof actual.writeFile>[0],
            data: Parameters<typeof actual.writeFile>[1],
            options: Parameters<typeof actual.writeFile>[2],
          ) => {
            if (
              typeof options === "object" &&
              options !== null &&
              "flag" in options &&
              options.flag === "wx"
            ) {
              wxWriteCalls += 1;
              if (wxWriteCalls === 1) {
                throw Object.assign(new Error("ENOSPC"), {
                  code: "ENOSPC",
                });
              }
            }
            return actual.writeFile(path, data, options);
          },
        };
      });
    }

    it('createUpdateProgressMarkerIfAbsent reports "failed" (not "exists") when neither the link nor the wx-create route can land it', async () => {
      mockUnlandableWrites();
      try {
        const { createUpdateProgressMarkerIfAbsent, readUpdateProgressMarker } =
          await import("../update-progress-marker");
        expect(
          await createUpdateProgressMarkerIfAbsent("production", next),
        ).toBe("failed");
        expect(await readUpdateProgressMarker("production")).toBeNull();
      } finally {
        vi.doUnmock("node:fs/promises");
      }
    });

    it('replaceUpdateProgressMarkerIfUnchanged reports "failed" and RESTORES the expected record when the stamp landing fails but the restore lands', async () => {
      mockStampFailsRestoreSucceeds();
      try {
        const {
          writeUpdateProgressMarker,
          replaceUpdateProgressMarkerIfUnchanged,
          readUpdateProgressMarker,
        } = await import("../update-progress-marker");
        const expected = {
          state: "updating" as const,
          error: null,
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: "writer-a",
          writerStartIdentity: null,
        };
        await writeUpdateProgressMarker("production", expected);
        expect(
          await replaceUpdateProgressMarkerIfUnchanged(
            "production",
            expected,
            next,
          ),
        ).toBe("failed");
        // The swap keeps the original bytes in scratch until the stamp
        // lands, so it can restore them here.
        expect(await readUpdateProgressMarker("production")).toEqual(expected);
      } finally {
        vi.doUnmock("node:fs/promises");
      }
    });

    it('replaceUpdateProgressMarkerIfUnchanged reports "failed" with an EMPTY live path when neither the stamp nor the restore can land', async () => {
      mockUnlandableWrites();
      try {
        const {
          writeUpdateProgressMarker,
          replaceUpdateProgressMarkerIfUnchanged,
          readUpdateProgressMarker,
        } = await import("../update-progress-marker");
        const expected = {
          state: "updating" as const,
          error: null,
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: "writer-a",
          writerStartIdentity: null,
        };
        await writeUpdateProgressMarker("production", expected);
        expect(
          await replaceUpdateProgressMarkerIfUnchanged(
            "production",
            expected,
            next,
          ),
        ).toBe("failed");
        // Persistent failure also blocks restoration. The marker layer
        // warns with the retained scratch file name.
        expect(await readUpdateProgressMarker("production")).toBeNull();
      } finally {
        vi.doUnmock("node:fs/promises");
      }
    });

    it('returns {outcome: "failed"} when its internal replace cannot land the claim', async () => {
      mockUnlandableWrites();
      try {
        const {
          writeUpdateProgressMarker,
          claimUpdateProgressMarkerBeforeLock,
          readUpdateProgressMarker,
        } = await import("../update-progress-marker");
        // A `failed` record replaces unconditionally regardless of writerId,
        // so this drives the claim straight into the replace call that then
        // fails to land.
        await writeUpdateProgressMarker("production", failed);
        expect(
          await claimUpdateProgressMarkerBeforeLock("production", next),
        ).toEqual({ outcome: "failed" });
        expect(await readUpdateProgressMarker("production")).toBeNull();
      } finally {
        vi.doUnmock("node:fs/promises");
      }
    });
  });

  // Test the liveness predicate independently of its callers.
  describe("updateProgressRecordHasLiveWriter", () => {
    it("a `failed` record is never live, even with a live pid's writerId", async () => {
      const { updateProgressRecordHasLiveWriter } =
        await import("../update-progress-marker");
      expect(
        updateProgressRecordHasLiveWriter({
          state: "failed",
          error: "host did not become healthy",
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: `${process.pid}-abcdef`,
          writerStartIdentity: null,
        }),
      ).toBe(false);
    });

    it("an `updating` record whose writer is this very (live) process is live", async () => {
      const { updateProgressRecordHasLiveWriter } =
        await import("../update-progress-marker");
      expect(
        updateProgressRecordHasLiveWriter({
          state: "updating",
          error: null,
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: `${process.pid}-abcdef`,
          writerStartIdentity: null,
        }),
      ).toBe(true);
    });

    it.skipIf(process.platform === "win32")(
      "an `updating` record whose writer process is dead is not live",
      async () => {
        const { updateProgressRecordHasLiveWriter } =
          await import("../update-progress-marker");
        const pid = await deadPid();
        expect(
          updateProgressRecordHasLiveWriter({
            state: "updating",
            error: null,
            targetVersion: "1.4.0",
            updatedAt: "2026-07-03T00:00:00.000Z",
            writerId: `${pid}-abcdef`,
            writerStartIdentity: null,
          }),
        ).toBe(false);
      },
    );

    it("an `updating` record with an unparseable writerId fails open as live", async () => {
      const { updateProgressRecordHasLiveWriter } =
        await import("../update-progress-marker");
      expect(
        updateProgressRecordHasLiveWriter({
          state: "updating",
          error: null,
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: "not-a-pid",
          writerStartIdentity: null,
        }),
      ).toBe(true);
    });
  });

  describe("updateProgressRecordHasProvenLiveWriter", () => {
    // Retaining a displaced marker for restore under the lock requires
    // positive evidence. Uncertainty suffices to defer before the lock.
    it("a record with NO writer id is not proven live (the fail-open predicate still calls it live)", async () => {
      const {
        updateProgressRecordHasLiveWriter,
        updateProgressRecordHasProvenLiveWriter,
      } = await import("../update-progress-marker");
      const record = {
        state: "updating" as const,
        error: null,
        targetVersion: "1.4.0",
        updatedAt: "2026-07-03T00:00:00.000Z",
        writerId: null,
        writerStartIdentity: null,
      };
      expect(updateProgressRecordHasProvenLiveWriter(record)).toBe(false);
      expect(updateProgressRecordHasLiveWriter(record)).toBe(true);
    });

    it("an unparseable writer id is not proven live", async () => {
      const { updateProgressRecordHasProvenLiveWriter } =
        await import("../update-progress-marker");
      expect(
        updateProgressRecordHasProvenLiveWriter({
          state: "updating",
          error: null,
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: "not-a-pid",
          writerStartIdentity: null,
        }),
      ).toBe(false);
    });

    it("this very (live) process's writer id is proven live; a `failed` with the same id is not", async () => {
      const { updateProgressRecordHasProvenLiveWriter } =
        await import("../update-progress-marker");
      const base = {
        error: null,
        targetVersion: "1.4.0",
        updatedAt: "2026-07-03T00:00:00.000Z",
        writerId: `${process.pid}-abcdef`,
        writerStartIdentity: null,
      };
      expect(
        updateProgressRecordHasProvenLiveWriter({
          state: "updating",
          ...base,
        }),
      ).toBe(true);
      expect(
        updateProgressRecordHasProvenLiveWriter({
          state: "failed",
          ...base,
          error: "host did not become healthy",
        }),
      ).toBe(false);
    });

    it.skipIf(process.platform === "win32")(
      "a dead writer process is not proven live",
      async () => {
        const { updateProgressRecordHasProvenLiveWriter } =
          await import("../update-progress-marker");
        const pid = await deadPid();
        expect(
          updateProgressRecordHasProvenLiveWriter({
            state: "updating",
            error: null,
            targetVersion: "1.4.0",
            updatedAt: "2026-07-03T00:00:00.000Z",
            writerId: `${pid}-abcdef`,
            writerStartIdentity: null,
          }),
        ).toBe(false);
      },
    );
  });

  describe("updateProgressRecordWrittenByThisProcess", () => {
    // The update-run suite mocks the writer comparison. A false negative
    // here aborts a healthy update on its own writes. A false positive
    // hides a competing updater.
    it("a record this process built reads as ours - identity, so a REWRITE still reads as ours", async () => {
      const { progressRecord, updateProgressRecordWrittenByThisProcess } =
        await import("../update-progress-marker");
      const mine = progressRecord({
        state: "updating",
        error: null,
        targetVersion: "1.4.0",
      });
      expect(mine.writerId).toMatch(
        new RegExp(`^${process.pid}-[0-9a-f]{12}$`),
      );
      expect(updateProgressRecordWrittenByThisProcess(mine)).toBe(true);
      // The writer ID belongs to the process so mirror rewrites stay ours.
      const rewrite = progressRecord({
        state: "failed",
        error: "stage lost",
        targetVersion: "9.9.9",
      });
      expect(rewrite.writerId).toBe(mine.writerId);
      expect(updateProgressRecordWrittenByThisProcess(rewrite)).toBe(true);
    });

    it("another writer's record reads as FOREIGN", async () => {
      const { updateProgressRecordWrittenByThisProcess } =
        await import("../update-progress-marker");
      expect(
        updateProgressRecordWrittenByThisProcess({
          state: "updating",
          error: null,
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          // Our own pid, a different hex: two `host update` runs can share a
          // pid across a recycle, so the random half is what separates them.
          writerId: `${process.pid}-000000000000`,
          writerStartIdentity: null,
        }),
      ).toBe(false);
    });

    it("a NULL writer id reads as FOREIGN, not as 'unknown, assume ours'", async () => {
      const { updateProgressRecordWrittenByThisProcess } =
        await import("../update-progress-marker");
      // Treat missing IDs as foreign to detect pre-1.3.0 writers that
      // ignore the lock.
      expect(
        updateProgressRecordWrittenByThisProcess({
          state: "updating",
          error: null,
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: null,
          writerStartIdentity: null,
        }),
      ).toBe(false);
    });
  });

  // An unreadable marker could be a root-owned file from a sudo update.
  // Treating it as absent or malformed risks replacing unknown bytes.
  // Create reports `exists` until the caller exhausts retries and warns.
  // Root can read mode 000, so skip the permission check there.
  describe.skipIf(
    process.platform === "win32" ||
      (typeof process.getuid === "function" && process.getuid() === 0),
  )("an UNREADABLE marker file", () => {
    const next = {
      state: "updating" as const,
      error: null,
      targetVersion: "1.6.0",
      updatedAt: "2026-07-03T00:00:00.000Z",
      writerId: "writer-a",
      writerStartIdentity: null,
    };
    const contents =
      '{"state":"updating","error":null,"targetVersion":"1.5.0","updatedAt":"2026-07-03T00:00:00.000Z","writerId":"7-ab"}';

    it("is left in place as `exists` by the create-if-absent", async () => {
      const { createUpdateProgressMarkerIfAbsent, readUpdateProgressMarker } =
        await import("../update-progress-marker");
      const { hostUpdateProgressMarkerPath } =
        await import("../../store/paths");
      const path = hostUpdateProgressMarkerPath("production");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, contents);
      chmodSync(path, 0o000);
      try {
        expect(await readUpdateProgressMarker("production")).toBeNull();
        expect(
          await createUpdateProgressMarkerIfAbsent("production", next),
        ).toBe("exists");
      } finally {
        chmodSync(path, 0o600);
      }
      expect(readFileSync(path, "utf8")).toBe(contents);
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("is deferred to by the pre-lock claim", async () => {
      const { claimUpdateProgressMarkerBeforeLock } =
        await import("../update-progress-marker");
      const { hostUpdateProgressMarkerPath } =
        await import("../../store/paths");
      const path = hostUpdateProgressMarkerPath("production");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, contents);
      chmodSync(path, 0o000);
      try {
        expect(
          await claimUpdateProgressMarkerBeforeLock("production", next),
        ).toEqual({ outcome: "deferred" });
      } finally {
        chmodSync(path, 0o600);
      }
      expect(readFileSync(path, "utf8")).toBe(contents);
      expect(scratchAndStagingFiles()).toEqual([]);
    });
  });

  // The OS reuses PIDs. A mismatched creation stamp identifies a dead
  // writer even when the PID is live, so the claim can replace its record.
  // Vary the stamp to simulate reuse without waiting for the OS.
  describe("writer identity - a live pid with another process's creation stamp is not the writer", () => {
    const next = {
      state: "updating" as const,
      error: null,
      targetVersion: "1.8.0",
      updatedAt: "2026-07-03T00:03:00.000Z",
      writerId: "writer-next",
      writerStartIdentity: null,
    };
    const ownWriterId = `${process.pid}-abcdef`;

    async function ownStamp(): Promise<string> {
      const { readProcessStartIdentity } =
        await import("../../store/process-identity");
      const own = readProcessStartIdentity(process.pid);
      expect(own).not.toBeNull();
      if (own === null) throw new Error("unreachable");
      return own;
    }

    // Keep the platform token valid while changing its payload.
    async function recycledStamp(): Promise<string> {
      return `${await ownStamp()} recycled`;
    }

    it("this process's pid with its own stamp is live and proven live (control)", async () => {
      const {
        updateProgressRecordHasLiveWriter,
        updateProgressRecordHasProvenLiveWriter,
      } = await import("../update-progress-marker");
      const record = {
        state: "updating" as const,
        error: null,
        targetVersion: "1.4.0",
        updatedAt: "2026-07-03T00:00:00.000Z",
        writerId: ownWriterId,
        writerStartIdentity: await ownStamp(),
      };
      expect(updateProgressRecordHasLiveWriter(record)).toBe(true);
      expect(updateProgressRecordHasProvenLiveWriter(record)).toBe(true);
    });

    it("this process's pid with another process's stamp is a recycled pid: not live, not proven live", async () => {
      const {
        updateProgressRecordHasLiveWriter,
        updateProgressRecordHasProvenLiveWriter,
      } = await import("../update-progress-marker");
      const record = {
        state: "updating" as const,
        error: null,
        targetVersion: "1.4.0",
        updatedAt: "2026-07-03T00:00:00.000Z",
        writerId: ownWriterId,
        writerStartIdentity: await recycledStamp(),
      };
      expect(updateProgressRecordHasLiveWriter(record)).toBe(false);
      expect(updateProgressRecordHasProvenLiveWriter(record)).toBe(false);
    });

    // Self checks use a cached stamp. The live parent exercises the fresh
    // liveness and stamp probes, where `alive-different` must count as dead.
    it("another live process's pid with a stamp that is not that process's own is a recycled pid; with its own stamp it is live (control)", async () => {
      const {
        updateProgressRecordHasLiveWriter,
        updateProgressRecordHasProvenLiveWriter,
      } = await import("../update-progress-marker");
      const { readProcessStartIdentity } =
        await import("../../store/process-identity");
      const parentStamp = readProcessStartIdentity(process.ppid);
      expect(parentStamp).not.toBeNull();
      const base = {
        state: "updating" as const,
        error: null,
        targetVersion: "1.4.0",
        updatedAt: "2026-07-03T00:00:00.000Z",
        writerId: `${process.ppid}-abcdef`,
      };
      const recycled = {
        ...base,
        writerStartIdentity: `${parentStamp} recycled`,
      };
      expect(updateProgressRecordHasLiveWriter(recycled)).toBe(false);
      expect(updateProgressRecordHasProvenLiveWriter(recycled)).toBe(false);
      const theirs = { ...base, writerStartIdentity: parentStamp };
      expect(updateProgressRecordHasLiveWriter(theirs)).toBe(true);
      expect(updateProgressRecordHasProvenLiveWriter(theirs)).toBe(true);
    });

    it("the pre-lock claim replaces an `updating` whose live pid carries another process's stamp, instead of deferring to it", async () => {
      const {
        writeUpdateProgressMarker,
        claimUpdateProgressMarkerBeforeLock,
        readUpdateProgressMarker,
      } = await import("../update-progress-marker");
      await writeUpdateProgressMarker("production", {
        state: "updating",
        error: null,
        targetVersion: "1.4.0",
        updatedAt: "2026-07-03T00:00:00.000Z",
        writerId: ownWriterId,
        writerStartIdentity: await recycledStamp(),
      });
      expect(
        await claimUpdateProgressMarkerBeforeLock("production", next),
      ).toEqual({ outcome: "replaced-stale" });
      expect(await readUpdateProgressMarker("production")).toEqual(next);
      expect(scratchAndStagingFiles()).toEqual([]);
    });

    it("a record whose stamp survives the file round trip is still held to it", async () => {
      // The on-disk bytes are what a later `host update` reads; a stamp
      // that did not survive the write or the parse would silently fall
      // back to the pid-alone rule and call the recycled pid live.
      const { writeUpdateProgressMarker, readUpdateProgressMarker } =
        await import("../update-progress-marker");
      const stamp = await recycledStamp();
      await writeUpdateProgressMarker("production", {
        state: "updating",
        error: null,
        targetVersion: "1.4.0",
        updatedAt: "2026-07-03T00:00:00.000Z",
        writerId: ownWriterId,
        writerStartIdentity: stamp,
      });
      const onDisk = await readUpdateProgressMarker("production");
      expect(onDisk).not.toBeNull();
      expect(onDisk?.writerStartIdentity).toBe(stamp);
    });

    // An older CLI or a failed writer probe can leave the stamp missing.
    // With a parseable writer ID, liveness then depends on the PID alone.

    it("a stamp that is not a well-formed token reads back as `null` at the parse boundary and the record is judged by the pid alone", async () => {
      const { readUpdateProgressMarker, updateProgressRecordHasLiveWriter } =
        await import("../update-progress-marker");
      const { hostUpdateProgressMarkerPath } =
        await import("../../store/paths");
      const path = hostUpdateProgressMarkerPath("production");
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(
        path,
        `${JSON.stringify(
          {
            state: "updating",
            error: null,
            targetVersion: "1.4.0",
            updatedAt: "2026-07-03T00:00:00.000Z",
            writerId: ownWriterId,
            writerStartIdentity: "not-a-token",
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      const onDisk = await readUpdateProgressMarker("production");
      expect(onDisk?.writerStartIdentity).toBeNull();
      expect(onDisk !== null && updateProgressRecordHasLiveWriter(onDisk)).toBe(
        true,
      );
    });

    it.skipIf(process.platform === "win32")(
      "a dead pid is dead whatever stamp the record carries - liveness is read before identity",
      async () => {
        const {
          updateProgressRecordHasLiveWriter,
          updateProgressRecordHasProvenLiveWriter,
        } = await import("../update-progress-marker");
        const record = {
          state: "updating" as const,
          error: null,
          targetVersion: "1.4.0",
          updatedAt: "2026-07-03T00:00:00.000Z",
          writerId: `${await deadPid()}-abcdef`,
          writerStartIdentity: await ownStamp(),
        };
        expect(updateProgressRecordHasLiveWriter(record)).toBe(false);
        expect(updateProgressRecordHasProvenLiveWriter(record)).toBe(false);
      },
    );
  });
});

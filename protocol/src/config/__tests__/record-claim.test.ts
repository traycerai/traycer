import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ownPidStartFingerprintAsync,
  queryPidStartFingerprintAsync,
} from "../credentials-lock";
import {
  readRecordProvingAbsence,
  reclaimOwnRecord,
  recordClaimPath,
  removeStaleRecordClaims,
} from "../record-claim";
import { NOT_REGULAR_CAUSES } from "../host-update-attempt-fs";
import { RECORD_MOTION_CAUSES, unreadableRecordVerdict } from "../record-claim";

const listing = vi.hoisted(() => ({
  before: null as (() => Promise<void>) | null,
  after: null as (() => Promise<void>) | null,
  beforeLink: null as (() => Promise<void>) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      const beforeLink = listing.beforeLink;
      listing.beforeLink = null;
      if (beforeLink !== null) await beforeLink();
      return actual.link(...args);
    },
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      const { before, after } = listing;
      listing.before = null;
      listing.after = null;
      if (before !== null) await before();
      const entries = await actual.readdir(...args);
      if (after !== null) await after();
      return entries;
    },
  };
});

let workDir: string;

beforeEach(() => {
  const root = "/home/hardikshingala/.traycer/t34c";
  mkdirSync(root, { recursive: true });
  workDir = mkdtempSync(join(root, "record-claim-test-"));
});

afterEach(() => {
  listing.before = null;
  listing.after = null;
  listing.beforeLink = null;
  rmSync(workDir, { recursive: true, force: true });
});

async function exitedPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => resolve());
  });
  if (child.pid === undefined) throw new Error("child process had no pid");
  return child.pid;
}

describe("record claim absence proof", () => {
  it.each(NOT_REGULAR_CAUSES)("classifies %s", (cause) => {
    const inMotion =
      cause === "attempt-record-appeared-at-open" ||
      cause === "attempt-record-swapped-at-open";
    expect(unreadableRecordVerdict(cause)).toBe(
      inMotion ? "in-motion" : "lasting",
    );
  });

  it.each(RECORD_MOTION_CAUSES)(
    "classifies %s as an in-motion record",
    (cause) => {
      expect(unreadableRecordVerdict(cause)).toBe("in-motion");
    },
  );

  it("classifies an errno cause as lasting", () => {
    expect(unreadableRecordVerdict("EIO")).toBe("lasting");
  });

  it("reads a held claim as in motion", async () => {
    const path = join(workDir, "supervisor.json");
    writeFileSync(
      recordClaimPath(path, "release", {
        pid: process.pid,
        fingerprint: await ownPidStartFingerprintAsync(),
      }),
      "owner",
    );

    const read = await readRecordProvingAbsence(path);
    expect(read).toMatchObject({
      kind: "unreadable",
      cause: "record-claimed-aside",
    });
    if (read.kind === "unreadable")
      expect(unreadableRecordVerdict(read.cause)).toBe("in-motion");
  });

  it("reads a record moved during claim listing as in motion", async () => {
    const path = join(workDir, "supervisor.json");
    const holder = {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    };
    const first = recordClaimPath(path, "release", holder);
    const second = recordClaimPath(path, "owed", holder);
    writeFileSync(first, "owner");
    const { link, rm } =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    listing.before = async () => {
      await link(first, path);
      await rm(first);
    };
    listing.after = async () => renameSync(path, second);

    const read = await readRecordProvingAbsence(path);
    expect(read).toMatchObject({
      kind: "unreadable",
      cause: "record-moved-during-read",
    });
    if (read.kind === "unreadable")
      expect(unreadableRecordVerdict(read.cause)).toBe("in-motion");
  });

  it("classifies lasting filesystem causes produced by the proving read", async () => {
    const symlink = join(workDir, "symlink.json");
    const directory = join(workDir, "directory.json");
    symlinkSync("missing-target", symlink);
    mkdirSync(directory);
    const symlinkRead = await readRecordProvingAbsence(symlink);
    const directoryRead = await readRecordProvingAbsence(directory);
    expect(symlinkRead).toMatchObject({
      kind: "unreadable",
      cause: "attempt-record-is-symlink",
    });
    expect(directoryRead).toMatchObject({
      kind: "unreadable",
      cause: "attempt-record-not-a-regular-file",
    });
    if (symlinkRead.kind === "unreadable")
      expect(unreadableRecordVerdict(symlinkRead.cause)).toBe("lasting");
    if (directoryRead.kind === "unreadable")
      expect(unreadableRecordVerdict(directoryRead.cause)).toBe("lasting");

    if (process.platform !== "win32") {
      const fifo = join(workDir, "fifo.json");
      const { execFileSync } = await import("node:child_process");
      execFileSync("mkfifo", [fifo]);
      const fifoRead = await readRecordProvingAbsence(fifo);
      expect(fifoRead).toMatchObject({
        kind: "unreadable",
        cause: "attempt-record-not-a-regular-file",
      });
      if (fifoRead.kind === "unreadable")
        expect(unreadableRecordVerdict(fifoRead.cause)).toBe("lasting");
    }

    if (typeof process.getuid === "function" && process.getuid() !== 0) {
      const unreadable = join(workDir, "unreadable.json");
      writeFileSync(unreadable, "record");
      chmodSync(unreadable, 0);
      const unreadableRead = await readRecordProvingAbsence(unreadable);
      expect(unreadableRead.kind).toBe("unreadable");
      if (unreadableRead.kind === "unreadable")
        expect(unreadableRecordVerdict(unreadableRead.cause)).toBe("lasting");
      chmodSync(unreadable, 0o600);
    }
  });

  it("reclaims an owner's text from a stale claim when its name is vacant", async () => {
    const path = join(workDir, "supervisor.json");
    const deadPid = await exitedPid();
    const claim = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: await queryPidStartFingerprintAsync(deadPid),
    });
    writeFileSync(claim, "owner");

    await reclaimOwnRecord(path, (text) => text === "owner");

    await expect(access(path)).resolves.toBeUndefined();
    await expect(access(claim)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "owner",
    });
  });

  it("leaves a stale claim whose text belongs to someone else", async () => {
    const path = join(workDir, "supervisor.json");
    const deadPid = await exitedPid();
    const claim = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    writeFileSync(claim, "someone else");

    await reclaimOwnRecord(path, (text) => text === "owner");

    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(claim)).resolves.toBeUndefined();
  });

  it("leaves an owner's text under a held claim", async () => {
    const path = join(workDir, "supervisor.json");
    const claim = recordClaimPath(path, "owed", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(claim, "owner");

    await reclaimOwnRecord(path, (text) => text === "owner");

    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(claim)).resolves.toBeUndefined();
  });

  it("removes the claim when a newer record takes the name before linking", async () => {
    const path = join(workDir, "supervisor.json");
    const deadPid = await exitedPid();
    const claim = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    writeFileSync(claim, "owner");
    listing.beforeLink = async () => {
      writeFileSync(path, "newer");
    };

    await reclaimOwnRecord(path, (text) => text === "owner");

    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "newer",
    });
    await expect(access(claim)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["sweep-first", "reclaim-first"] as const)(
    "keeps the newer owner write through the owner-side sweep and reclaim (%s)",
    async (order) => {
      const path = join(workDir, "supervisor.json");
      const deadPid = await exitedPid();
      const claim = recordClaimPath(path, "release", {
        pid: deadPid,
        fingerprint: null,
      });
      writeFileSync(claim, "claimed owner record");
      writeFileSync(path, "newer owner record");

      if (order === "sweep-first") {
        await removeStaleRecordClaims(path);
        await reclaimOwnRecord(path, (text) => text === "claimed owner record");
      } else {
        await reclaimOwnRecord(path, (text) => text === "claimed owner record");
        await removeStaleRecordClaims(path);
      }

      expect(await readRecordProvingAbsence(path)).toEqual({
        kind: "text",
        text: "newer owner record",
      });
      await expect(access(claim)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("treats a dead claimer as absent and removes only its stale claim on sweep", async () => {
    const path = join(workDir, "supervisor.json");
    const deadPid = await exitedPid();
    const deadFingerprint = await queryPidStartFingerprintAsync(deadPid);
    const stale = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: deadFingerprint,
    });
    const held = recordClaimPath(path, "owed", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(stale, "stale");
    expect(await readRecordProvingAbsence(path)).toEqual({ kind: "absent" });
    writeFileSync(held, "held");
    writeFileSync(path, "owner");
    await removeStaleRecordClaims(path);

    await expect(access(stale)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(held)).resolves.toBeUndefined();
  });

  it.skipIf(process.platform === "win32")(
    "treats a live pid with a different fingerprint as stale",
    async () => {
      const path = join(workDir, "supervisor-run.json");
      const claim = recordClaimPath(path, "inherit", {
        pid: process.pid,
        fingerprint: "different-process-start",
      });
      writeFileSync(claim, "stale");

      expect(await readRecordProvingAbsence(path)).toEqual({ kind: "absent" });
      writeFileSync(path, "owner");
      await removeStaleRecordClaims(path);

      await expect(access(claim)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("keeps a claim that took the owner's new record before the sweep, for the owner to take back", async () => {
    const path = join(workDir, "supervisor.json");
    const deadPid = await exitedPid();
    const claim = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: await queryPidStartFingerprintAsync(deadPid),
    });
    writeFileSync(path, "owner");
    listing.before = async () => {
      renameSync(path, claim);
    };

    await removeStaleRecordClaims(path);

    await expect(access(claim)).resolves.toBeUndefined();
    await reclaimOwnRecord(path, (text) => text === "owner");
    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "owner",
    });
  });

  it("holds a live matching claim and a live fingerprint-less legacy claim", async () => {
    const path = join(workDir, "desktop-presence.json");
    const fingerprint = await ownPidStartFingerprintAsync();
    const current = recordClaimPath(path, "release", {
      pid: process.pid,
      fingerprint,
    });
    const legacy = recordClaimPath(path, "release", {
      pid: process.pid,
      fingerprint: null,
    });
    writeFileSync(legacy, "legacy");

    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "unreadable",
      cause: "record-claimed-aside",
    });
    await expect(access(legacy)).resolves.toBeUndefined();
    await expect(access(current)).rejects.toMatchObject({ code: "ENOENT" });

    writeFileSync(current, "current");
    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "unreadable",
      cause: "record-claimed-aside",
    });
    await expect(access(current)).resolves.toBeUndefined();

    await removeStaleRecordClaims(path);

    await expect(access(current)).resolves.toBeUndefined();
    await expect(access(legacy)).resolves.toBeUndefined();
  });

  it("reads a record its claimer puts back between the first read and the claim listing", async () => {
    const path = join(workDir, "supervisor.json");
    const claim = recordClaimPath(path, "release", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(claim, "successor");
    listing.before = async () => {
      const { link, rm } =
        await vi.importActual<typeof import("node:fs/promises")>(
          "node:fs/promises",
        );
      await link(claim, path);
      await rm(claim);
    };

    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "successor",
    });
  });

  it("does not read a record as absent when one claimer puts it back before the listing and another claims it after", async () => {
    const path = join(workDir, "supervisor.json");
    const holder = {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    };
    const first = recordClaimPath(path, "release", holder);
    const second = recordClaimPath(path, "owed", holder);
    writeFileSync(first, "successor");
    const { link, rename, rm } =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    listing.before = async () => {
      await link(first, path);
      await rm(first);
    };
    listing.after = async () => {
      await rename(path, second);
    };

    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "unreadable",
      cause: "record-moved-during-read",
    });
  });

  it("does not read a record as absent when its listed claimer puts it back and exits and another claims it before the claimer is judged", async () => {
    const path = join(workDir, "supervisor.json");
    const departed = recordClaimPath(path, "release", {
      pid: await exitedPid(),
      fingerprint: null,
    });
    const next = recordClaimPath(path, "owed", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(departed, "successor");
    const { link, rename, rm } =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    listing.after = async () => {
      await link(departed, path);
      await rm(departed);
      await rename(path, next);
    };

    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "unreadable",
      cause: "record-claimed-aside",
    });
  });
});

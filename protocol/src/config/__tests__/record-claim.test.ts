import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { access, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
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
  type ClaimedRecordVerdict,
  type ClassifyClaimedRecord,
} from "../record-claim";
import { NOT_REGULAR_CAUSES } from "../host-update-attempt-fs";
import { RECORD_MOTION_CAUSES, unreadableRecordVerdict } from "../record-claim";

const listing = vi.hoisted(() => ({
  before: null as (() => Promise<void>) | null,
  after: null as (() => Promise<void>) | null,
  beforeLink: null as (() => Promise<void>) | null,
  beforeRename: null as (() => Promise<void>) | null,
  failRm: null as ((path: string) => boolean) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      const failRm = listing.failRm;
      if (failRm !== null && failRm(String(args[0]))) {
        listing.failRm = null;
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      }
      return actual.rm(...args);
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      const beforeRename = listing.beforeRename;
      listing.beforeRename = null;
      if (beforeRename !== null) await beforeRename();
      return actual.rename(...args);
    },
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
  workDir = mkdtempSync(join(tmpdir(), "record-claim-test-"));
});

afterEach(() => {
  listing.before = null;
  listing.after = null;
  listing.beforeLink = null;
  listing.beforeRename = null;
  listing.failRm = null;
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

function classifyAs(
  verdicts: Readonly<Record<string, ClaimedRecordVerdict>>,
): ClassifyClaimedRecord {
  return async (text) => verdicts[text] ?? "other";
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

  it("reclaims the owner's latest record from a stale claim when its name is vacant", async () => {
    const path = join(workDir, "supervisor.json");
    const deadPid = await exitedPid();
    const claim = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: await queryPidStartFingerprintAsync(deadPid),
    });
    writeFileSync(claim, "latest");

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest" }),
      "decline",
    );

    await expect(access(claim)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "latest",
    });
  });

  it("takes back the latest past superseded claims, and leaves them for the sweep", async () => {
    const path = join(workDir, "supervisor.json");
    const deadPid = await exitedPid();
    const latest = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    const older = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    writeFileSync(latest, "latest");
    writeFileSync(older, "older");

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest", older: "superseded" }),
      "decline",
    );

    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "latest",
    });
    await expect(access(older)).resolves.toBeUndefined();
  });

  it("takes nothing while a stale claim holds another process's record that may still run", async () => {
    const path = join(workDir, "desktop-presence.json");
    const deadPid = await exitedPid();
    const own = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    const theirs = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    writeFileSync(own, "latest");
    writeFileSync(theirs, "theirs");

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest" }),
      "decline",
    );

    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(own)).resolves.toBeUndefined();
    await expect(access(theirs)).resolves.toBeUndefined();
  });

  it("takes its own back beside a stale claim holding another process's record that may still run, and leaves that claim, when told to", async () => {
    const path = join(workDir, "desktop-presence.json");
    const deadPid = await exitedPid();
    const own = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    const theirs = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    writeFileSync(own, "latest");
    writeFileSync(theirs, "theirs");

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest" }),
      "take-own",
    );

    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "latest",
    });
    await expect(access(own)).rejects.toMatchObject({ code: "ENOENT" });
    expect(readFileSync(theirs, "utf8")).toBe("theirs");
  });

  it("replaces a superseded record at the name with the owner's latest from a stale claim", async () => {
    const path = join(workDir, "desktop-presence.json");
    const own = recordClaimPath(path, "release", {
      pid: await exitedPid(),
      fingerprint: null,
    });
    writeFileSync(path, "gone");
    writeFileSync(own, "latest");

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest", gone: "superseded" }),
      "take-own",
    );

    expect(readFileSync(path, "utf8")).toBe("latest");
    await expect(access(own)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([
    ["a record of a process that may still run", "theirs"],
    ["its own latest record", "latest"],
  ])("keeps %s at the name", async (_label, atName) => {
    const path = join(workDir, "desktop-presence.json");
    const own = recordClaimPath(path, "release", {
      pid: await exitedPid(),
      fingerprint: null,
    });
    writeFileSync(path, atName);
    writeFileSync(own, "latest");

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest" }),
      "take-own",
    );

    expect(readFileSync(path, "utf8")).toBe(atName);
    expect(readFileSync(own, "utf8")).toBe("latest");
  });

  it("puts back a record published just before the superseded one is claimed aside, and keeps the owner's claim", async () => {
    const path = join(workDir, "supervisor-run.json");
    const own = recordClaimPath(path, "release", {
      pid: await exitedPid(),
      fingerprint: null,
    });
    writeFileSync(path, "gone");
    writeFileSync(own, "latest");
    listing.beforeRename = async () => {
      writeFileSync(path, "fresh");
    };

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest", gone: "superseded" }),
      "take-own",
    );

    expect(readFileSync(path, "utf8")).toBe("fresh");
    expect(readFileSync(own, "utf8")).toBe("latest");
    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "fresh",
    });
  });

  it("puts the superseded record back when the owner's record cannot be linked into the vacant name", async () => {
    const path = join(workDir, "supervisor-run.json");
    const own = recordClaimPath(path, "release", {
      pid: await exitedPid(),
      fingerprint: null,
    });
    writeFileSync(path, "gone");
    writeFileSync(own, "latest");
    listing.beforeLink = async () => {
      throw Object.assign(new Error("link refused"), { code: "EPERM" });
    };

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest", gone: "superseded" }),
      "take-own",
    );

    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "gone",
    });
    expect(readFileSync(own, "utf8")).toBe("latest");
    expect(
      readdirSync(workDir).filter((entry) => entry !== basename(own)),
    ).toEqual(["supervisor-run.json"]);
  });

  it("keeps both claims when every link into the vacant name fails, and the next reclaim finishes once links work", async () => {
    const path = join(workDir, "supervisor-run.json");
    const own = recordClaimPath(path, "release", {
      pid: await exitedPid(),
      fingerprint: null,
    });
    writeFileSync(path, "gone");
    writeFileSync(own, "latest");
    const refuseLink = async (): Promise<void> => {
      listing.beforeLink = refuseLink;
      throw Object.assign(new Error("link refused"), { code: "EIO" });
    };
    listing.beforeLink = refuseLink;

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest", gone: "superseded" }),
      "take-own",
    );
    listing.beforeLink = null;

    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    const claims = readdirSync(workDir).filter(
      (entry) => entry !== basename(own),
    );
    expect(claims).toHaveLength(1);
    expect(readFileSync(join(workDir, claims[0] ?? ""), "utf8")).toBe("gone");
    expect(readFileSync(own, "utf8")).toBe("latest");
    expect(await readRecordProvingAbsence(path)).toMatchObject({
      kind: "unreadable",
      cause: "record-claimed-aside",
    });

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest", gone: "superseded" }),
      "take-own",
    );

    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "latest",
    });
    expect(readdirSync(workDir)).toEqual(["supervisor-run.json"]);
  });

  it("removes the superseded record it displaced on the next reclaim when its first removal fails, and never brings it back", async () => {
    const path = join(workDir, "supervisor-run.json");
    const own = recordClaimPath(path, "release", {
      pid: await exitedPid(),
      fingerprint: null,
    });
    writeFileSync(path, "gone");
    writeFileSync(own, "latest");
    const classify = classifyAs({ latest: "own-latest", gone: "superseded" });
    listing.failRm = (target) => target !== own;

    await reclaimOwnRecord(path, classify, "take-own");

    expect(readFileSync(path, "utf8")).toBe("latest");
    const displaced = readdirSync(workDir).filter(
      (entry) => entry !== "supervisor-run.json",
    );
    expect(displaced).toHaveLength(1);
    expect(readFileSync(join(workDir, displaced[0] ?? ""), "utf8")).toBe(
      "gone",
    );

    rmSync(path);
    await reclaimOwnRecord(path, classify, "take-own");

    expect(readdirSync(workDir)).toEqual([]);
  });

  it("removes a claim it linked back on the next reclaim when its first removal fails", async () => {
    const path = join(workDir, "supervisor-run.json");
    const own = recordClaimPath(path, "release", {
      pid: await exitedPid(),
      fingerprint: null,
    });
    writeFileSync(path, "gone");
    writeFileSync(own, "latest");
    const classify = classifyAs({ latest: "own-latest", gone: "superseded" });
    listing.beforeRename = async () => {
      writeFileSync(path, "fresh");
    };
    listing.failRm = (target) => target !== own;

    await reclaimOwnRecord(path, classify, "take-own");

    expect(readFileSync(path, "utf8")).toBe("fresh");
    expect(readdirSync(workDir)).toHaveLength(3);

    await reclaimOwnRecord(path, classify, "take-own");

    expect(readFileSync(path, "utf8")).toBe("fresh");
    expect(readdirSync(workDir).sort()).toEqual(
      [basename(own), "supervisor-run.json"].sort(),
    );
  });

  it("leaves the name to a record published after the superseded one is claimed aside, and removes that one", async () => {
    const path = join(workDir, "supervisor-run.json");
    const own = recordClaimPath(path, "release", {
      pid: await exitedPid(),
      fingerprint: null,
    });
    writeFileSync(path, "gone");
    writeFileSync(own, "latest");
    listing.beforeLink = async () => {
      writeFileSync(path, "fresh");
    };

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest", gone: "superseded" }),
      "take-own",
    );

    expect(readFileSync(path, "utf8")).toBe("fresh");
    expect(readFileSync(own, "utf8")).toBe("latest");
    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "fresh",
    });
    expect(
      readdirSync(workDir).filter((entry) => entry !== basename(own)),
    ).toEqual(["supervisor-run.json"]);
  });

  it.each(["sweep-first", "reclaim-first"] as const)(
    "ends with the owner's latest record under its name and no claim, whichever of the sweep and the reclaim runs first (%s)",
    async (order) => {
      const path = join(workDir, "supervisor.json");
      const deadPid = await exitedPid();
      const latest = recordClaimPath(path, "release", {
        pid: deadPid,
        fingerprint: null,
      });
      const older = recordClaimPath(path, "release", {
        pid: deadPid,
        fingerprint: null,
      });
      writeFileSync(latest, "latest");
      writeFileSync(older, "older");
      const classify = classifyAs({
        latest: "own-latest",
        older: "superseded",
      });

      if (order === "sweep-first") {
        await removeStaleRecordClaims(path, classify);
        await reclaimOwnRecord(path, classify, "decline");
      } else {
        await reclaimOwnRecord(path, classify, "decline");
        await removeStaleRecordClaims(path, classify);
      }

      expect(await readRecordProvingAbsence(path)).toEqual({
        kind: "text",
        text: "latest",
      });
      await expect(access(latest)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(access(older)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("leaves an owner's latest record under a held claim", async () => {
    const path = join(workDir, "supervisor.json");
    const claim = recordClaimPath(path, "owed", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(claim, "latest");

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest" }),
      "decline",
    );

    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(claim)).resolves.toBeUndefined();
  });

  it("takes nothing while another claim of the record is held", async () => {
    const path = join(workDir, "supervisor.json");
    const deadPid = await exitedPid();
    const stale = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    const held = recordClaimPath(path, "release", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(stale, "latest");
    writeFileSync(held, "theirs");

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest" }),
      "decline",
    );

    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(stale)).resolves.toBeUndefined();
    await expect(access(held)).resolves.toBeUndefined();
  });

  it("takes nothing when a record is published and claimed aside after its listing, and that claimer's put-back keeps it", async () => {
    const path = join(workDir, "desktop-presence.json");
    const deadPid = await exitedPid();
    const own = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    const othersClaim = recordClaimPath(path, "release", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(own, "latest");
    listing.after = async () => {
      writeFileSync(path, "theirs");
      renameSync(path, othersClaim);
    };

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest" }),
      "decline",
    );

    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(own)).resolves.toBeUndefined();
    await link(othersClaim, path);
    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "theirs",
    });
  });

  it("leaves its claim when a record takes the name before the link", async () => {
    const path = join(workDir, "supervisor.json");
    const deadPid = await exitedPid();
    const claim = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    writeFileSync(claim, "latest");
    listing.beforeLink = async () => {
      writeFileSync(path, "written meanwhile");
    };

    await reclaimOwnRecord(
      path,
      classifyAs({ latest: "own-latest" }),
      "decline",
    );

    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "written meanwhile",
    });
    await expect(access(claim)).resolves.toBeUndefined();
  });

  it("sweeps a superseded stale claim and keeps a held one", async () => {
    const path = join(workDir, "supervisor.json");
    const deadPid = await exitedPid();
    const stale = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: await queryPidStartFingerprintAsync(deadPid),
    });
    const held = recordClaimPath(path, "owed", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(stale, "gone");
    expect(await readRecordProvingAbsence(path)).toEqual({ kind: "absent" });
    writeFileSync(held, "gone");
    writeFileSync(path, "latest");

    await removeStaleRecordClaims(path, classifyAs({ gone: "superseded" }));

    await expect(access(stale)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(held)).resolves.toBeUndefined();
  });

  it("keeps a stale claim holding another process's record that may still run, though the name is filled", async () => {
    const path = join(workDir, "desktop-presence.json");
    const deadPid = await exitedPid();
    const theirs = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    writeFileSync(theirs, "theirs");
    writeFileSync(path, "latest");

    await removeStaleRecordClaims(path, classifyAs({ latest: "own-latest" }));

    await expect(access(theirs)).resolves.toBeUndefined();
  });

  it.skipIf(process.platform === "win32")(
    "treats a live pid with a different fingerprint as stale",
    async () => {
      const path = join(workDir, "supervisor-run.json");
      const claim = recordClaimPath(path, "inherit", {
        pid: process.pid,
        fingerprint: "different-process-start",
      });
      writeFileSync(claim, "gone");

      expect(await readRecordProvingAbsence(path)).toEqual({ kind: "absent" });
      await removeStaleRecordClaims(path, classifyAs({ gone: "superseded" }));

      await expect(access(claim)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("keeps a claim that took the owner's latest record before the sweep, for the owner to take back", async () => {
    const path = join(workDir, "supervisor.json");
    const deadPid = await exitedPid();
    const claim = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: await queryPidStartFingerprintAsync(deadPid),
    });
    const classify = classifyAs({ latest: "own-latest" });
    writeFileSync(path, "latest");
    listing.before = async () => {
      renameSync(path, claim);
    };

    await removeStaleRecordClaims(path, classify);

    await expect(access(claim)).resolves.toBeUndefined();
    await reclaimOwnRecord(path, classify, "decline");
    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "text",
      text: "latest",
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

    await removeStaleRecordClaims(
      path,
      classifyAs({ current: "superseded", legacy: "superseded" }),
    );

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

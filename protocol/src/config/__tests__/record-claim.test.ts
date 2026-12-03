import { spawn } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { access } from "node:fs/promises";
import { tmpdir } from "node:os";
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
  workDir = mkdtempSync(join(tmpdir(), "record-claim-test-"));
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
    writeFileSync(stale, "owner");
    writeFileSync(held, "someone else");

    await reclaimOwnRecord(path, (text) => text === "owner");

    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(stale)).resolves.toBeUndefined();
    await expect(access(held)).resolves.toBeUndefined();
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

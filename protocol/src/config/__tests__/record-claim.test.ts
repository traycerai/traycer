import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ownPidStartFingerprintAsync,
  queryPidStartFingerprintAsync,
} from "../credentials-lock";
import {
  listRecordSync,
  readRecordProvingAbsence,
  recordClaimPath,
  removeStaleRecordClaims,
  republishOwnRecord,
  RECORD_MOTION_CAUSES,
  unreadableRecordVerdict,
} from "../record-claim";
import { NOT_REGULAR_CAUSES } from "../host-update-attempt-fs";

const hooks = vi.hoisted(() => ({
  beforeLink: null as (() => Promise<void>) | null,
  beforeRead: null as (() => Promise<void>) | null,
  afterRead: null as (() => Promise<void>) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      const beforeLink = hooks.beforeLink;
      hooks.beforeLink = null;
      if (beforeLink !== null) await beforeLink();
      return actual.link(...args);
    },
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      const beforeRead = hooks.beforeRead;
      const afterRead = hooks.afterRead;
      hooks.beforeRead = null;
      hooks.afterRead = null;
      if (beforeRead !== null) await beforeRead();
      const result = await actual.readdir(...args);
      if (afterRead !== null) await afterRead();
      return result;
    },
  };
});

let workDir: string;
beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "record-claim-test-"));
});
afterEach(() => {
  hooks.beforeLink = null;
  hooks.beforeRead = null;
  hooks.afterRead = null;
  rmSync(workDir, { recursive: true, force: true });
});

async function exitedPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", () => resolve());
  });
  if (child.pid === undefined) throw new Error("child process had no pid");
  return child.pid;
}

function claim(path: string, pid: number): string {
  return recordClaimPath(path, "release", { pid, fingerprint: null });
}

function expectNoTemporaryFiles(): void {
  expect(
    readdirSync(workDir).filter((entry) => entry.endsWith(".tmp")),
  ).toEqual([]);
}

describe("republishOwnRecord", () => {
  it("writes the latest into a vacant name without claims", async () => {
    const path = join(workDir, "record.json");
    expect(
      await republishOwnRecord({
        path,
        latest: "latest",
        isSuperseded: async () => false,
        replace: async (target, text) => writeFileSync(target, text),
      }),
    ).toBe(true);
    expect(readFileSync(path, "utf8")).toBe("latest");
    expectNoTemporaryFiles();
  });

  it("does not publish while a claim is held", async () => {
    const path = join(workDir, "record.json");
    const held = recordClaimPath(path, "owed", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(held, "held");
    expect(
      await republishOwnRecord({
        path,
        latest: "latest",
        isSuperseded: async () => false,
        replace: async (target, text) => writeFileSync(target, text),
      }),
    ).toBe(false);
    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    expectNoTemporaryFiles();
  });

  it("does not publish when a listed claimer puts the record back and exits and another claims it before the claimer is judged", async () => {
    const path = join(workDir, "record.json");
    const departed = claim(path, await exitedPid());
    const next = recordClaimPath(path, "owed", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(departed, "successor");
    hooks.afterRead = async () => {
      const actual =
        await vi.importActual<typeof import("node:fs/promises")>(
          "node:fs/promises",
        );
      await actual.link(departed, path);
      await actual.rm(departed);
      await actual.rename(path, next);
    };

    expect(
      await republishOwnRecord({
        path,
        latest: "latest",
        isSuperseded: async () => false,
        replace: async (target, text) => writeFileSync(target, text),
      }),
    ).toBe(false);
    await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(readFileSync(next, "utf8")).toBe("successor");
    await expect(access(departed)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("replaces a superseded record at the name", async () => {
    const path = join(workDir, "record.json");
    writeFileSync(path, "gone");
    expect(
      await republishOwnRecord({
        path,
        latest: "latest",
        isSuperseded: async (text) => text === "gone",
        replace: async (target, text) => writeFileSync(target, text),
      }),
    ).toBe(true);
    expect(readFileSync(path, "utf8")).toBe("latest");
    expectNoTemporaryFiles();
  });

  it("leaves a record its process wrote again before it was found gone", async () => {
    const path = join(workDir, "record.json");
    writeFileSync(path, "running");

    const published = await republishOwnRecord({
      path,
      latest: "latest",
      isSuperseded: async () => {
        writeFileSync(path, "last write");
        return true;
      },
      replace: async (target, text) => writeFileSync(target, text),
    });

    expect(published).toBe(false);
    expect(readFileSync(path, "utf8")).toBe("last write");
  });

  it("leaves another live process's record byte for byte", async () => {
    const path = join(workDir, "record.json");
    writeFileSync(path, "another live record\n");
    const before = readFileSync(path);
    expect(
      await republishOwnRecord({
        path,
        latest: "latest",
        isSuperseded: async () => false,
        replace: async (target, text) => writeFileSync(target, text),
      }),
    ).toBe(false);
    expect(readFileSync(path)).toEqual(before);
    expectNoTemporaryFiles();
  });

  it("leaves the latest at the same inode", async () => {
    const path = join(workDir, "record.json");
    writeFileSync(path, "latest");
    const before = statSync(path).ino;
    const replace = vi.fn(async () => undefined);
    expect(
      await republishOwnRecord({
        path,
        latest: "latest",
        isSuperseded: async () => false,
        replace,
      }),
    ).toBe(true);
    expect(statSync(path).ino).toBe(before);
    expect(replace).not.toHaveBeenCalled();
    expectNoTemporaryFiles();
  });

  it("lets a record that takes the vacant name during linking win", async () => {
    const path = join(workDir, "record.json");
    hooks.beforeLink = async () => writeFileSync(path, "winner");
    expect(
      await republishOwnRecord({
        path,
        latest: "latest",
        isSuperseded: async () => false,
        replace: async (target, text) => writeFileSync(target, text),
      }),
    ).toBe(false);
    expect(readFileSync(path, "utf8")).toBe("winner");
    expectNoTemporaryFiles();
  });

  it("sweeps the owner claim after publishing and keeps a stale claim holding another live record", async () => {
    const path = join(workDir, "record.json");
    const ownerClaim = claim(path, await exitedPid());
    const otherClaim = claim(path, await exitedPid());
    writeFileSync(ownerClaim, "owner");
    writeFileSync(otherClaim, "other");
    expect(
      await republishOwnRecord({
        path,
        latest: "owner",
        isSuperseded: async (text) => text === "owner",
        replace: async (target, text) => writeFileSync(target, text),
      }),
    ).toBe(true);
    await expect(access(ownerClaim)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(otherClaim)).resolves.toBeUndefined();
    expect(readFileSync(otherClaim, "utf8")).toBe("other");
    expect(readFileSync(path, "utf8")).toBe("owner");
    expectNoTemporaryFiles();
  });
});

describe("record absence proof", () => {
  it("counts a stale claim whose record may still run as presence", async () => {
    const path = join(workDir, "record.json");
    writeFileSync(claim(path, await exitedPid()), "live record");
    expect(await readRecordProvingAbsence(path, async () => false)).toEqual({
      kind: "unreadable",
      cause: "record-claimed-aside",
    });
  });

  it("does not count a stale claim holding a gone record as presence", async () => {
    const path = join(workDir, "record.json");
    writeFileSync(claim(path, await exitedPid()), "gone record");
    expect(await readRecordProvingAbsence(path, async () => true)).toEqual({
      kind: "absent",
    });
  });

  it("reads a dead claimer's claim that cannot be read as unreadable for that claim's own cause, unless another claim is presence", async () => {
    const path = join(workDir, "record.json");
    mkdirSync(claim(path, await exitedPid()));
    const alone = await readRecordProvingAbsence(path, async () => false);
    writeFileSync(claim(path, process.pid), "held");
    const besideHeld = await readRecordProvingAbsence(path, async () => false);

    expect(alone).toEqual({
      kind: "unreadable",
      cause: "attempt-record-not-a-regular-file",
    });
    expect(besideHeld).toEqual({
      kind: "unreadable",
      cause: "record-claimed-aside",
    });
  });

  it.each([
    {
      shown: "a record published",
      expected: { kind: "text", text: "published" },
      publish: (path: string) => writeFileSync(path, "published"),
    },
    {
      shown: "a claim made",
      expected: { kind: "unreadable", cause: "record-claimed-aside" },
      publish: (path: string) =>
        writeFileSync(claim(path, process.pid), "published"),
    },
  ])(
    "counts $shown after the listing beside a dead claimer's claim that cannot be read",
    async ({ expected, publish }) => {
      const path = join(workDir, "record.json");
      mkdirSync(claim(path, await exitedPid()));
      hooks.afterRead = async () => publish(path);

      expect(await readRecordProvingAbsence(path, async () => true)).toEqual(
        expected,
      );
    },
  );

  it("does not treat a claim removed after the listing as presence", async () => {
    const path = join(workDir, "record.json");
    const stale = claim(path, await exitedPid());
    writeFileSync(stale, "record");
    hooks.afterRead = async () => {
      const actual =
        await vi.importActual<typeof import("node:fs/promises")>(
          "node:fs/promises",
        );
      await actual.rm(stale, { force: true });
    };
    expect(await readRecordProvingAbsence(path, async () => false)).toEqual({
      kind: "absent",
    });
  });

  it("uses the claimed record verdict in the synchronous listing", async () => {
    const path = join(workDir, "record.json");
    writeFileSync(claim(path, await exitedPid()), "live record");
    expect(
      listRecordSync(
        path,
        () => "gone",
        () => false,
      ),
    ).toBe("claim-held");
    expect(
      listRecordSync(
        path,
        () => "gone",
        () => true,
      ),
    ).toBe("neither");
  });

  it("counts a live claimer's fingerprint-less claim as presence", async () => {
    const path = join(workDir, "record.json");
    writeFileSync(claim(path, process.pid), "legacy");
    expect(
      await readRecordProvingAbsence(path, async () => true),
    ).toMatchObject({ kind: "unreadable", cause: "record-claimed-aside" });
  });

  // Windows reads no fingerprint, so its claims are all the case above.
  it.skipIf(process.platform === "win32")(
    "counts a live claimer's claim with its own fingerprint as presence",
    async () => {
      const path = join(workDir, "record.json");
      const fingerprint = await ownPidStartFingerprintAsync();
      expect(fingerprint).not.toBeNull();
      writeFileSync(
        recordClaimPath(path, "release", { pid: process.pid, fingerprint }),
        "current",
      );
      expect(
        await readRecordProvingAbsence(path, async () => true),
      ).toMatchObject({ kind: "unreadable", cause: "record-claimed-aside" });
    },
  );

  it("reads a record its claimer puts back between the first read and claim listing", async () => {
    const path = join(workDir, "record.json");
    const held = recordClaimPath(path, "release", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(held, "successor");
    hooks.beforeRead = async () => {
      const actual =
        await vi.importActual<typeof import("node:fs/promises")>(
          "node:fs/promises",
        );
      await actual.link(held, path);
      await actual.rm(held);
    };
    expect(await readRecordProvingAbsence(path, async () => false)).toEqual({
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
    hooks.beforeRead = async () => {
      await link(first, path);
      await rm(first);
    };
    hooks.afterRead = async () => {
      await rename(path, second);
    };

    expect(await readRecordProvingAbsence(path, async () => true)).toEqual({
      kind: "unreadable",
      cause: "record-moved-during-read",
    });
    expect(readFileSync(second, "utf8")).toBe("successor");
    await expect(access(first)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reads a record the first listing showed as moved when the second listing fails", async () => {
    const path = join(workDir, "supervisor.json");
    const { rename } =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    writeFileSync(claim(path, await exitedPid()), "gone");
    hooks.beforeRead = async () => writeFileSync(path, "successor");
    hooks.afterRead = async () => {
      await rename(path, claim(path, process.pid));
      hooks.beforeRead = async () => {
        throw Object.assign(new Error("listing failed"), { code: "EIO" });
      };
    };

    expect(await readRecordProvingAbsence(path, async () => true)).toEqual({
      kind: "unreadable",
      cause: "record-moved-during-read",
    });
  });

  it("does not read a record as absent when its listed claimer puts it back and exits and another claims it before the claimer is judged", async () => {
    const path = join(workDir, "supervisor.json");
    const departed = claim(path, await exitedPid());
    const next = recordClaimPath(path, "owed", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(departed, "successor");
    const { link, rename, rm } =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    hooks.afterRead = async () => {
      await link(departed, path);
      await rm(departed);
      await rename(path, next);
    };

    expect(await readRecordProvingAbsence(path, async () => true)).toEqual({
      kind: "unreadable",
      cause: "record-claimed-aside",
    });
    expect(readFileSync(next, "utf8")).toBe("successor");
    await expect(access(departed)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform === "win32")(
    "treats a live pid with a different fingerprint as a dead claimer",
    async () => {
      const path = join(workDir, "supervisor-run.json");
      const reused = recordClaimPath(path, "inherit", {
        pid: process.pid,
        fingerprint: "different-process-start",
      });
      writeFileSync(reused, "gone");

      expect(await readRecordProvingAbsence(path, async () => true)).toEqual({
        kind: "absent",
      });
      await removeStaleRecordClaims(path, async () => true);

      await expect(access(reused)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );
});

describe("removeStaleRecordClaims", () => {
  it("removes a dead claimer's superseded record, and keeps one that may still run and a held claim", async () => {
    const path = join(workDir, "supervisor.json");
    const deadPid = await exitedPid();
    const stale = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: await queryPidStartFingerprintAsync(deadPid),
    });
    const theirs = claim(path, deadPid);
    const held = recordClaimPath(path, "owed", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(path, "latest");
    writeFileSync(stale, "gone");
    writeFileSync(theirs, "theirs");
    writeFileSync(held, "gone");

    await removeStaleRecordClaims(path, async (text) => text === "gone");

    await expect(access(stale)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(theirs)).resolves.toBeUndefined();
    await expect(access(held)).resolves.toBeUndefined();
  });
});

describe("unreadableRecordVerdict", () => {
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

    const read = await readRecordProvingAbsence(path, async () => true);
    expect(read).toMatchObject({
      kind: "unreadable",
      cause: "record-claimed-aside",
    });
    if (read.kind === "unreadable")
      expect(unreadableRecordVerdict(read.cause)).toBe("in-motion");
  });

  describe("a lasting filesystem cause the proving read produces", () => {
    const asRoot =
      typeof process.getuid === "function" && process.getuid() === 0;
    const onWindows = process.platform === "win32";

    async function expectLasting(path: string, cause: string): Promise<void> {
      expect(await readRecordProvingAbsence(path, async () => true)).toEqual({
        kind: "unreadable",
        cause,
      });
      expect(unreadableRecordVerdict(cause)).toBe("lasting");
    }

    it("a directory", async () => {
      const path = join(workDir, "supervisor.json");
      mkdirSync(path);
      await expectLasting(path, "attempt-record-not-a-regular-file");
    });

    it.skipIf(onWindows)("a symlink", async () => {
      const path = join(workDir, "supervisor.json");
      symlinkSync("missing-target", path);
      await expectLasting(path, "attempt-record-is-symlink");
    });

    it.skipIf(onWindows)("a FIFO", async () => {
      const path = join(workDir, "supervisor.json");
      execFileSync("mkfifo", [path]);
      await expectLasting(path, "attempt-record-not-a-regular-file");
    });

    it.skipIf(onWindows || asRoot)(
      "a file without read permission",
      async () => {
        const path = join(workDir, "supervisor.json");
        writeFileSync(path, "record");
        chmodSync(path, 0);
        await expectLasting(path, "EACCES");
      },
    );

    it.skipIf(onWindows || asRoot)(
      "a vacant name in a directory that cannot be listed",
      async () => {
        const home = join(workDir, "unlistable");
        mkdirSync(home);
        chmodSync(home, 0o300);
        try {
          await expectLasting(join(home, "supervisor.json"), "EACCES");
        } finally {
          chmodSync(home, 0o700);
        }
      },
    );
  });
});

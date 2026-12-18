import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CRASH_REPORT_SPOOL_MAX_AGE_MS,
  CRASH_REPORT_SPOOL_MAX_ATTEMPTS,
  CRASH_REPORT_SPOOL_MAX_RECORDS,
  CRASH_REPORT_SPOOL_MAX_RECORD_BYTES,
  CRASH_REPORT_SPOOL_MAX_TOTAL_BYTES,
  crashReportSpoolDir,
  isSandboxHostDataDir,
  isUsableReportingAddress,
  listSpooledCrashReports,
  readSpooledCrashReport,
  recordSpooledCrashReportAttempt,
  spoolCrashReport,
  type SpooledReport,
} from "../crash-report-spool";

// The real module, with a failure that a test switches on and `afterEach`
// switches off: `rename` refuses, or `writeFile` leaves its file and fails.
const injected = vi.hoisted(() => ({
  failRename: false,
  failWriteAfterCreate: false,
  failBoundedRead: false,
}));

// The bounded reader, failing as a system call does while the flag is on.
vi.mock("../host-update-attempt-fs", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../host-update-attempt-fs")>();
  return {
    ...actual,
    readRegularFileBytesNoFollowSync: (
      ...args: Parameters<typeof actual.readRegularFileBytesNoFollowSync>
    ) => {
      if (injected.failBoundedRead) {
        throw Object.assign(new Error("injected read failure"), {
          code: "EIO",
        });
      }
      return actual.readRegularFileBytesNoFollowSync(...args);
    },
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (injected.failRename) throw new Error("injected rename failure");
      return actual.rename(...args);
    },
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      await actual.writeFile(...args);
      if (injected.failWriteAfterCreate) {
        throw new Error("injected write failure");
      }
    },
  };
});

const URL_OK =
  "https://o1.ingest.sentry.io/api/2/envelope/?sentry_version=7&sentry_key=public";
const DSN_OK = "https://public@o1.ingest.sentry.io/2";
// The addresses the host half allows: its own and the CLI's.
const HOST_DSN = "https://hostkey@o1.ingest.sentry.io/2";
const CLI_DSN = "https://clikey@o1.ingest.sentry.io/5";
const ALLOWED = [HOST_DSN, CLI_DSN];
const ORIGIN = "https://o1.ingest.sentry.io";
const T0 = 1_800_000_000_000;

let root: string;
let dir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "crash-spool-"));
  dir = crashReportSpoolDir(root);
});

afterEach(async () => {
  injected.failRename = false;
  injected.failWriteAfterCreate = false;
  injected.failBoundedRead = false;
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

const recordName = (writtenAt: number, id: string): string =>
  `${String(writtenAt).padStart(13, "0")}-${id}-a0.envelope`;

/** Write a record file as another process could, bypassing the writer. */
async function placeRecord(name: string, content: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), content);
}

async function readOnly(
  addresses: readonly string[],
): Promise<SpooledReport | null> {
  const entries = await listSpooledCrashReports(dir, T0 + 10);
  const [entry, ...others] = entries;
  if (entry === undefined || others.length > 0) {
    throw new Error("expected exactly one record");
  }
  return readSpooledCrashReport(dir, entry, addresses);
}

describe("crash report spool", () => {
  it("round-trips a string body and a binary body byte for byte", async () => {
    const binary = Uint8Array.from([0, 255, 10, 13, 0x80, 1]);
    expect(await spoolCrashReport(dir, URL_OK, '{"a":"é"}\n{}', T0)).toBe(true);
    expect(await spoolCrashReport(dir, URL_OK, binary, T0 + 1)).toBe(true);

    const entries = await listSpooledCrashReports(dir, T0 + 2);
    const [first, second] = await Promise.all(
      entries.map((entry) => readSpooledCrashReport(dir, entry, [DSN_OK])),
    );
    expect(entries).toHaveLength(2);
    if (first?.kind !== "deliver" || second?.kind !== "deliver") {
      throw new Error("expected both records to be delivered");
    }
    expect(first.url).toBe(URL_OK);
    expect(Buffer.from(first.body).toString("utf8")).toBe('{"a":"é"}\n{}');
    expect(Array.from(second.body)).toEqual(Array.from(binary));
  });

  it("drops the oldest records past the count cap", async () => {
    for (let i = 0; i < CRASH_REPORT_SPOOL_MAX_RECORDS + 3; i += 1) {
      await spoolCrashReport(dir, URL_OK, `r${i}`, T0 + i);
    }
    const entries = await listSpooledCrashReports(dir, T0 + 100);
    expect(entries).toHaveLength(CRASH_REPORT_SPOOL_MAX_RECORDS);
    expect(entries[0]?.writtenAt).toBe(T0 + 3);
  });

  it("drops the oldest records past the total size cap", async () => {
    const body = new Uint8Array(CRASH_REPORT_SPOOL_MAX_RECORD_BYTES - 200);
    const fits = Math.floor(
      CRASH_REPORT_SPOOL_MAX_TOTAL_BYTES / (body.length + 60),
    );
    for (let i = 0; i < fits + 2; i += 1) {
      await spoolCrashReport(dir, URL_OK, body, T0 + i);
    }
    const entries = await listSpooledCrashReports(dir, T0 + 100);
    const total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    expect(total).toBeLessThanOrEqual(CRASH_REPORT_SPOOL_MAX_TOTAL_BYTES);
    expect(entries.at(-1)?.writtenAt).toBe(T0 + fits + 1);
    expect(entries[0]?.writtenAt).toBeGreaterThan(T0);
  });

  it("keeps raw directory count and size bounded after concurrent small and large writes", async () => {
    const smallWrites = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        spoolCrashReport(dir, URL_OK, `small-${i}`, T0 + i),
      ),
    );
    const afterSmallWrites = await readdir(dir);
    expect(smallWrites.every(Boolean)).toBe(true);
    expect(afterSmallWrites.length).toBeGreaterThan(0);
    expect
      .soft(afterSmallWrites.length)
      .toBeLessThanOrEqual(CRASH_REPORT_SPOOL_MAX_RECORDS);

    const largeBody = new Uint8Array(200 * 1024);
    const largeWrites = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        spoolCrashReport(dir, URL_OK, largeBody, T0 + 100 + i),
      ),
    );
    const afterLargeWrites = await readdir(dir);
    const totalBytes = (
      await Promise.all(afterLargeWrites.map((name) => stat(join(dir, name))))
    ).reduce((sum, stats) => sum + stats.size, 0);

    expect(largeWrites.every(Boolean)).toBe(true);
    expect(afterLargeWrites.length).toBeGreaterThan(0);
    expect
      .soft(afterLargeWrites.length)
      .toBeLessThanOrEqual(CRASH_REPORT_SPOOL_MAX_RECORDS);
    expect(totalBytes).toBeGreaterThan(0);
    expect
      .soft(totalBytes)
      .toBeLessThanOrEqual(CRASH_REPORT_SPOOL_MAX_TOTAL_BYTES);
  });

  it("refuses a record over the per-record size with nothing written", async () => {
    const big = new Uint8Array(CRASH_REPORT_SPOOL_MAX_RECORD_BYTES);
    expect(await spoolCrashReport(dir, URL_OK, big, T0)).toBe(false);
    expect(await listSpooledCrashReports(dir, T0)).toEqual([]);
    await expect(readdir(dir)).rejects.toThrow();
  });

  it.each([
    ["plain http", "http://o1.ingest.sentry.io/api/2/envelope/"],
    ["credentials", "https://user:pw@o1.ingest.sentry.io/api/2/envelope/"],
    ["a username only", "https://user@o1.ingest.sentry.io/api/2/envelope/"],
    ["a newline", "https://o1.ingest.sentry.io/api/2/\nenvelope/"],
    ["not a URL", "not a url"],
  ])("refuses a URL with %s and writes nothing", async (_label, url) => {
    expect(await spoolCrashReport(dir, url, "x", T0)).toBe(false);
    await expect(readdir(dir)).rejects.toThrow();
  });

  it("removes a record past the age limit", async () => {
    await spoolCrashReport(dir, URL_OK, "x", T0);
    expect(
      await listSpooledCrashReports(dir, T0 + CRASH_REPORT_SPOOL_MAX_AGE_MS),
    ).toHaveLength(1);
    expect(
      await listSpooledCrashReports(
        dir,
        T0 + CRASH_REPORT_SPOOL_MAX_AGE_MS + 1,
      ),
    ).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });

  it("counts attempts in the name and removes the record at the limit", async () => {
    await spoolCrashReport(dir, URL_OK, "x", T0);
    for (let n = 0; n < CRASH_REPORT_SPOOL_MAX_ATTEMPTS - 1; n += 1) {
      const [entry] = await listSpooledCrashReports(dir, T0);
      expect(entry?.attempts).toBe(n);
      await recordSpooledCrashReportAttempt(dir, entry!);
    }
    const [last] = await listSpooledCrashReports(dir, T0);
    expect(last?.attempts).toBe(CRASH_REPORT_SPOOL_MAX_ATTEMPTS - 1);
    await recordSpooledCrashReportAttempt(dir, last!);
    expect(await listSpooledCrashReports(dir, T0)).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });

  it("leaves no temporary file or record when publishing the record fails", async () => {
    injected.failRename = true;
    expect(await spoolCrashReport(dir, URL_OK, "x", T0)).toBe(false);
    expect(await readdir(dir)).toEqual([]);
  });

  it("leaves no temporary file or record when the write fails after creating the file", async () => {
    injected.failWriteAfterCreate = true;
    expect(await spoolCrashReport(dir, URL_OK, "x", T0)).toBe(false);
    expect(await readdir(dir)).toEqual([]);
  });

  it("removes a temporary file older than a minute and keeps a fresh one or any other name", async () => {
    await mkdir(dir, { recursive: true });
    const stale = `.tmp-${T0 - 61_000}-aaaaaaaaaaaa`;
    const fresh = `.tmp-${T0 - 1_000}-bbbbbbbbbbbb`;
    const notes = ".tmp-notes";
    for (const name of [stale, fresh, notes]) {
      await writeFile(join(dir, name), "x");
    }

    expect(await listSpooledCrashReports(dir, T0)).toEqual([]);
    expect((await readdir(dir)).sort()).toEqual([fresh, notes].sort());
  });

  it.each([
    [
      "another origin",
      "https://attacker.example/api/2/envelope/?sentry_key=hostkey",
    ],
    ["a path that is not an envelope", `${ORIGIN}/upload?sentry_key=hostkey`],
    ["another project id", `${ORIGIN}/api/999999/envelope/?sentry_key=hostkey`],
    [
      "the right project with another key",
      `${ORIGIN}/api/2/envelope/?sentry_key=attackerkey&sentry_version=7`,
    ],
    ["no key", `${ORIGIN}/api/2/envelope/?sentry_version=7`],
    [
      "an extra query parameter",
      `${ORIGIN}/api/2/envelope/?sentry_key=hostkey&x=1`,
    ],
    [
      "a repeated query parameter",
      `${ORIGIN}/api/2/envelope/?sentry_key=hostkey&sentry_key=hostkey`,
    ],
    [
      "another API version",
      `${ORIGIN}/api/2/envelope/?sentry_key=hostkey&sentry_version=6`,
    ],
    [
      "a sentry_client of more than 64 characters on one side",
      `${ORIGIN}/api/2/envelope/?sentry_key=hostkey&sentry_client=${"a".repeat(65)}/1`,
    ],
    [
      "a sentry_client with a space",
      `${ORIGIN}/api/2/envelope/?sentry_key=hostkey&sentry_client=sentry%20javascript/1`,
    ],
    [
      "a sentry_client with a line break",
      `${ORIGIN}/api/2/envelope/?sentry_key=hostkey&sentry_client=x%0d%0a/1`,
    ],
    ["a fragment", `${ORIGIN}/api/2/envelope/?sentry_key=hostkey#f`],
    ["an empty fragment", `${ORIGIN}/api/2/envelope/?sentry_key=hostkey#`],
  ])("refuses a record addressed elsewhere: %s", async (_label, url) => {
    expect(await spoolCrashReport(dir, url, "x", T0)).toBe(true);

    expect(await readOnly(ALLOWED)).toEqual({ kind: "refused" });
  });

  it("refuses a record that carries credentials", async () => {
    await placeRecord(
      recordName(T0, "aaaaaaaaaaaa"),
      `https://u:p@o1.ingest.sentry.io/api/2/envelope/?sentry_key=hostkey\nbody`,
    );

    expect(await readOnly(ALLOWED)).toEqual({ kind: "refused" });
  });

  it("refuses every record when no allowed address is usable", async () => {
    expect(await spoolCrashReport(dir, URL_OK, "x", T0)).toBe(true);

    expect(
      await readOnly(["http://public@o1.ingest.sentry.io/2", "not an address"]),
    ).toEqual({ kind: "refused" });
    expect(await readOnly([])).toEqual({ kind: "refused" });
  });

  it("delivers a record addressed to the second allowed address, byte for byte", async () => {
    const url = `${ORIGIN}/api/5/envelope/?sentry_version=7&sentry_key=clikey&sentry_client=sentry.javascript.node%2F10.78.1`;
    const body = Uint8Array.from([1, 2, 10, 255]);
    expect(await spoolCrashReport(dir, url, body, T0)).toBe(true);

    expect(await readOnly(ALLOWED)).toEqual({ kind: "deliver", url, body });
  });

  it("delivers the matched address's rebuilt URL, not the record's spelling", async () => {
    await placeRecord(
      recordName(T0, "aaaaaaaaaaaa"),
      "HTTPS://O1.INGEST.SENTRY.IO:443/api/2/envelope/?sentry_key=hostkey\nbody",
    );

    expect(await readOnly(ALLOWED)).toEqual({
      kind: "deliver",
      url: `${ORIGIN}/api/2/envelope/?sentry_version=7&sentry_key=hostkey`,
      body: Uint8Array.from(Buffer.from("body")),
    });
  });

  it.each([
    {
      outcome: "deliver",
      content: `${ORIGIN}/api/2/envelope/?sentry_key=hostkey\nbody`,
      expected: {
        kind: "deliver",
        url: `${ORIGIN}/api/2/envelope/?sentry_version=7&sentry_key=hostkey`,
        body: Uint8Array.from(Buffer.from("body")),
      },
    },
    {
      outcome: "refused",
      content: `${ORIGIN}/api/3/envelope/?sentry_key=hostkey\nbody`,
      expected: { kind: "refused" },
    },
    {
      outcome: "unreadable, with no newline",
      content: `${ORIGIN}/api/2/envelope/?sentry_key=hostkey`,
      expected: { kind: "unreadable" },
    },
    {
      outcome: "unreadable, with a first line that is not a URL",
      content: "not a url\nbody",
      expected: { kind: "unreadable" },
    },
  ])("reads a record as $outcome", async ({ content, expected }) => {
    await placeRecord(recordName(T0, "aaaaaaaaaaaa"), content);

    expect(await readOnly(ALLOWED)).toEqual(expected);
  });

  it("reads a record that is gone as null", async () => {
    await placeRecord(recordName(T0, "aaaaaaaaaaaa"), "x\ny");
    const [entry] = await listSpooledCrashReports(dir, T0);
    if (entry === undefined) throw new Error("expected one record");
    await rm(join(dir, entry.name));

    expect(await readSpooledCrashReport(dir, entry, ALLOWED)).toBeNull();
  });

  it("reads a record in a spool folder that is gone as null", async () => {
    const entry = {
      name: recordName(T0, "aaaaaaaaaaaa"),
      writtenAt: T0,
      attempts: 0,
      bytes: 3,
    };

    expect(await readSpooledCrashReport(dir, entry, ALLOWED)).toBeNull();
  });

  it.each([
    HOST_DSN,
    `${HOST_DSN}\n`,
    "https://hostkey@o1.ingest.sentry.io/2?x=1",
    "https://hostkey@o1.ingest.sentry.io/2#f",
    "https://hostkey@o1.ingest.sentry.io/2abc",
    "https://hostkey@o1.ingest.sentry.io:8443/2",
    "https://hostkey@o1.ingest.sentry.io/prefix/2",
  ])("reads %j as a usable reporting address", (address) => {
    expect(isUsableReportingAddress(address)).toBe(true);
  });

  it.each([
    "http://hostkey@o1.ingest.sentry.io/2",
    "not an address",
    "https://k@o1.ingest.sentry.io/abc",
    ` ${HOST_DSN}`,
    `\n${HOST_DSN}`,
    `\uFEFF${HOST_DSN}`,
    "https://hostkey@o1.ingest.sentry.io/pre?q/2",
    "https://hostkey@o1.ingest.sentry.io/pre#f/2",
    "https://hostkey@o1.ingest.sentry.io/2?x=a/3",
    "https://hostkey@o1.ingest.sentry.io/2#f/3",
  ])("reads %j as an unusable reporting address", (address) => {
    expect(isUsableReportingAddress(address)).toBe(false);
  });

  it("delivers a record for an allowed address with a trailing line break", async () => {
    await placeRecord(
      recordName(T0, "aaaaaaaaaaaa"),
      `${ORIGIN}/api/2/envelope/?sentry_key=hostkey\nbody`,
    );

    expect(await readOnly([`${HOST_DSN}\n`])).toMatchObject({
      kind: "deliver",
      url: `${ORIGIN}/api/2/envelope/?sentry_version=7&sentry_key=hostkey`,
    });
  });

  it("removes a record whose read keeps failing once its attempts are spent, even one dated in the future", async () => {
    // A record that never ages out: only the attempt count can end it.
    const name = "9999999999999-aaaaaaaaaaaa-a0.envelope";
    await placeRecord(name, `${URL_OK}\nx`);
    injected.failBoundedRead = true;

    for (let pass = 0; pass < CRASH_REPORT_SPOOL_MAX_ATTEMPTS; pass += 1) {
      const [entry, ...others] = await listSpooledCrashReports(dir, T0);
      if (entry === undefined || others.length > 0) {
        throw new Error(`expected the one record on pass ${pass}`);
      }
      expect(entry.attempts).toBe(pass);

      expect(await readSpooledCrashReport(dir, entry, [DSN_OK])).toBeNull();
      await recordSpooledCrashReportAttempt(dir, entry);
    }

    expect(await listSpooledCrashReports(dir, T0)).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });

  it("reads a record that grew past the record limit as unreadable", async () => {
    expect(await spoolCrashReport(dir, URL_OK, "x", T0)).toBe(true);
    const [entry] = await listSpooledCrashReports(dir, T0);
    if (entry === undefined) throw new Error("expected one record");
    await appendFile(
      join(dir, entry.name),
      new Uint8Array(CRASH_REPORT_SPOOL_MAX_RECORD_BYTES),
    );

    expect(await readSpooledCrashReport(dir, entry, [DSN_OK])).toEqual({
      kind: "unreadable",
    });
  });

  it("does not replace a temporary file another writer already created", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    await mkdir(dir, { recursive: true });
    const taken = join(dir, `.tmp-${T0}-i00000000000`);
    await writeFile(taken, "other");

    expect(await spoolCrashReport(dir, URL_OK, "x", T0)).toBe(false);

    expect(await readFile(taken, "utf8")).toBe("other");
    expect(await listSpooledCrashReports(dir, T0)).toEqual([]);
  });

  it("does not spool into a symlinked folder or touch what it points at", async () => {
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere);
    const recordNamed = `${String(T0 - 1_000).padStart(13, "0")}-aaaaaaaaaaaa-a0.envelope`;
    await writeFile(join(elsewhere, ".tmp-notes"), "keep");
    await writeFile(join(elsewhere, recordNamed), "keep");
    await symlink(elsewhere, dir);

    expect(await spoolCrashReport(dir, URL_OK, "x", T0)).toBe(false);
    expect(await listSpooledCrashReports(dir, T0 + 1)).toEqual([]);

    expect((await readdir(elsewhere)).sort()).toEqual(
      [".tmp-notes", recordNamed].sort(),
    );
    expect(await readFile(join(elsewhere, ".tmp-notes"), "utf8")).toBe("keep");
    expect(await readFile(join(elsewhere, recordNamed), "utf8")).toBe("keep");
  });

  it("does not read a symlinked record, and removes the link but not its target", async () => {
    await mkdir(dir, { recursive: true });
    const target = join(root, "outside.txt");
    await writeFile(target, `${URL_OK}\nsecret`);
    const name = `${String(T0).padStart(13, "0")}-aaaaaaaaaaaa-a0.envelope`;
    await symlink(target, join(dir, name));
    const entry = { name, writtenAt: T0, attempts: 0, bytes: 10 };

    expect(await readSpooledCrashReport(dir, entry, [DSN_OK])).toEqual({
      kind: "unreadable",
    });
    expect(await listSpooledCrashReports(dir, T0)).toEqual([]);

    expect(await readdir(dir)).toEqual([]);
    expect(await readFile(target, "utf8")).toBe(`${URL_OK}\nsecret`);
  });

  it("names records by the grammar alone, with no part of the request", async () => {
    await spoolCrashReport(dir, URL_OK, "secret-body", T0);
    const names = await readdir(dir);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^\d{13}-[a-z0-9]{12}-a0\.envelope$/);
    expect(names[0]?.startsWith(String(T0))).toBe(true);
  });
});

describe("isSandboxHostDataDir", () => {
  it("is true for the marker reading sandbox", async () => {
    await writeFile(join(root, "host-kind"), "sandbox\n");
    expect(isSandboxHostDataDir(root)).toBe(true);
  });

  it("is false when absent or reading anything else", async () => {
    expect(isSandboxHostDataDir(root)).toBe(false);
    await writeFile(join(root, "host-kind"), "desktop\n");
    expect(isSandboxHostDataDir(root)).toBe(false);
    await writeFile(join(root, "host-kind"), "sandbox and more");
    expect(isSandboxHostDataDir(root)).toBe(false);
  });

  it("is false when the marker is a symlink to a sandbox file", async () => {
    await mkdir(join(root, "elsewhere"));
    await writeFile(join(root, "elsewhere", "real"), "sandbox\n");
    await symlink(join(root, "elsewhere", "real"), join(root, "host-kind"));
    expect(isSandboxHostDataDir(root)).toBe(false);
  });
});

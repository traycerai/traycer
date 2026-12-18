import {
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
  listSpooledCrashReports,
  readSpooledCrashReport,
  recordSpooledCrashReportAttempt,
  spoolCrashReport,
} from "../crash-report-spool";

// The real module, with a failure that a test switches on and `afterEach`
// switches off: `rename` refuses, or `writeFile` leaves its file and fails.
const injected = vi.hoisted(() => ({
  failRename: false,
  failWriteAfterCreate: false,
}));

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

const URL_OK = "https://o1.ingest.sentry.io/api/2/envelope/";
const DSN_OK = "https://public@o1.ingest.sentry.io/2";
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
  await rm(root, { recursive: true, force: true });
});

describe("crash report spool", () => {
  it("round-trips a string body and a binary body byte for byte", async () => {
    const binary = Uint8Array.from([0, 255, 10, 13, 0x80, 1]);
    expect(await spoolCrashReport(dir, URL_OK, '{"a":"é"}\n{}', T0)).toBe(true);
    expect(await spoolCrashReport(dir, URL_OK, binary, T0 + 1)).toBe(true);

    const entries = await listSpooledCrashReports(dir, T0 + 2);
    const [first, second] = await Promise.all(
      entries.map((entry) => readSpooledCrashReport(dir, entry, DSN_OK)),
    );
    expect(entries).toHaveLength(2);
    expect(first?.url).toBe(URL_OK);
    expect(Buffer.from(first?.body ?? []).toString("utf8")).toBe(
      '{"a":"é"}\n{}',
    );
    expect(Array.from(second?.body ?? [])).toEqual(Array.from(binary));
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
    ["another origin", "https://attacker.example/api/2/envelope/", DSN_OK],
    [
      "a path that is not an envelope",
      "https://o1.ingest.sentry.io/upload",
      DSN_OK,
    ],
    [
      "a reporting address that is not https",
      URL_OK,
      "http://public@o1.ingest.sentry.io/2",
    ],
  ])(
    "refuses to read a record whose endpoint is elsewhere: %s",
    async (_label, url, reportingAddress) => {
      expect(await spoolCrashReport(dir, url, "x", T0)).toBe(true);
      const [entry] = await listSpooledCrashReports(dir, T0);

      expect(entry).toBeDefined();
      expect(await readSpooledCrashReport(dir, entry!, reportingAddress)).toBe(
        null,
      );
    },
  );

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

    expect(await readSpooledCrashReport(dir, entry, DSN_OK)).toBe(null);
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

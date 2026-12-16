import { lstatSync, readFileSync } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

// A small on-disk queue of crash and error reports from a sandbox that had no
// path out when they were made.
//
// On a sandbox the host's own reports leave only through the host-owned
// transport, which exists while the sandbox runtime is up. Before it (early
// boot), after it (shutdown), and for the CLI supervisor at any time, a send
// would take the process's own path, which the team's egress policy judges.
// Instead the sender writes the exact request it would have sent here, and
// the host delivers it through its transport once that is up. A record holds
// the endpoint URL and the serialized envelope, byte for byte: nothing the
// direct send would not have carried.
//
// Written by the CLI supervisor and the host, drained by the host only. Every
// function here is best-effort and never throws.

/** The spool directory inside a host data directory. */
export const CRASH_REPORT_SPOOL_DIRNAME = "crash-spool";

/** The image marker that makes a host data directory a sandbox's. */
export const SANDBOX_HOST_KIND_MARKER_FILENAME = "host-kind";

export const CRASH_REPORT_SPOOL_MAX_RECORDS = 32;
export const CRASH_REPORT_SPOOL_MAX_TOTAL_BYTES = 1024 * 1024;
export const CRASH_REPORT_SPOOL_MAX_RECORD_BYTES = 256 * 1024;
export const CRASH_REPORT_SPOOL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Delivery attempts before a record is dropped. */
export const CRASH_REPORT_SPOOL_MAX_ATTEMPTS = 5;

const MAX_URL_LENGTH = 2048;
// `<written at, ms>-<random>-a<attempts made>.envelope`: no account, host or
// team identifier, and names sort oldest first.
const RECORD_NAME = /^(\d{13})-([a-z0-9]{12})-a(\d)\.envelope$/;

export function crashReportSpoolDir(hostDataDir: string): string {
  return join(hostDataDir, CRASH_REPORT_SPOOL_DIRNAME);
}

/**
 * Whether the platform image marked `hostDataDir` as a sandbox's: the marker
 * is a regular file reading `sandbox` (the host's `establishHostKind` reads
 * the same file). `false` for anything else, a read error included.
 */
export function isSandboxHostDataDir(hostDataDir: string): boolean {
  const path = join(hostDataDir, SANDBOX_HOST_KIND_MARKER_FILENAME);
  try {
    const stats = lstatSync(path);
    if (!stats.isFile() || stats.size > 16) return false;
    const text = readFileSync(path, "utf8");
    return text === "sandbox" || text === "sandbox\n" || text === "sandbox\r\n";
  } catch {
    return false;
  }
}

export interface SpooledReportEntry {
  readonly name: string;
  readonly writtenAt: number;
  readonly attempts: number;
  readonly bytes: number;
}

export interface SpooledReport {
  readonly url: string;
  readonly body: Uint8Array;
}

function recordName(writtenAt: number, id: string, attempts: number): string {
  return `${String(writtenAt).padStart(13, "0")}-${id}-a${attempts}.envelope`;
}

function parseRecordName(
  name: string,
): { writtenAt: number; id: string; attempts: number } | null {
  const match = RECORD_NAME.exec(name);
  if (match === null) return null;
  return {
    writtenAt: Number(match[1]),
    id: match[2],
    attempts: Number(match[3]),
  };
}

/** An `https:` endpoint with no credentials in it, the only kind spooled. */
function isSpoolableUrl(url: string): boolean {
  if (url.length > MAX_URL_LENGTH || /[\r\n]/.test(url)) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.username === "" &&
    parsed.password === ""
  );
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    const stats = await stat(path);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

/**
 * The records in the spool, oldest first, after dropping what the bounds do
 * not allow: records past the age limit or the attempt limit, anything that is
 * not a record, and then the oldest until the count and total size fit with
 * `room` more records of `roomBytes` in all.
 */
async function pruneSpool(
  dir: string,
  now: number,
  room: number,
  roomBytes: number,
): Promise<SpooledReportEntry[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const kept: SpooledReportEntry[] = [];
  for (const name of names.sort()) {
    const parsed = parseRecordName(name);
    const path = join(dir, name);
    if (parsed === null) {
      // A writer's temporary file stays until it is old: it may be mid-write.
      if (name.startsWith(".tmp-")) {
        const writtenAt = Number(name.split("-")[1]);
        if (!(now - writtenAt < 60_000)) await removeQuietly(path);
      }
      continue;
    }
    const bytes = await sizeOf(path);
    if (
      bytes === null ||
      bytes > CRASH_REPORT_SPOOL_MAX_RECORD_BYTES ||
      parsed.attempts >= CRASH_REPORT_SPOOL_MAX_ATTEMPTS ||
      now - parsed.writtenAt > CRASH_REPORT_SPOOL_MAX_AGE_MS
    ) {
      await removeQuietly(path);
      continue;
    }
    kept.push({
      name,
      writtenAt: parsed.writtenAt,
      attempts: parsed.attempts,
      bytes,
    });
  }
  let total = kept.reduce((sum, entry) => sum + entry.bytes, 0);
  while (
    kept.length > 0 &&
    (kept.length + room > CRASH_REPORT_SPOOL_MAX_RECORDS ||
      total + roomBytes > CRASH_REPORT_SPOOL_MAX_TOTAL_BYTES)
  ) {
    const oldest = kept.shift();
    if (oldest === undefined) break;
    total -= oldest.bytes;
    await removeQuietly(join(dir, oldest.name));
  }
  return kept;
}

async function removeQuietly(path: string): Promise<void> {
  await rm(path, { force: true }).catch(() => undefined);
}

function encodeRecord(url: string, body: string | Uint8Array): Uint8Array {
  const head = Buffer.from(`${url}\n`, "utf8");
  const payload =
    typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(body);
  return Buffer.concat([head, payload]);
}

/**
 * Keep one request for later. Dropped, without a write, when it alone is over
 * the record limit or its URL is not a plain `https:` endpoint; otherwise the
 * oldest records go to make room. Resolves `true` once the record is on disk.
 */
export async function spoolCrashReport(
  dir: string,
  url: string,
  body: string | Uint8Array,
  now: number,
): Promise<boolean> {
  if (!isSpoolableUrl(url)) return false;
  const record = encodeRecord(url, body);
  if (record.byteLength > CRASH_REPORT_SPOOL_MAX_RECORD_BYTES) return false;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await pruneSpool(dir, now, 1, record.byteLength);
    const id = Math.random().toString(36).slice(2).padEnd(12, "0").slice(0, 12);
    const temporary = join(dir, `.tmp-${now}-${id}`);
    await writeFile(temporary, record, { mode: 0o600 });
    await rename(temporary, join(dir, recordName(now, id, 0))).catch(
      async (error: unknown) => {
        await removeQuietly(temporary);
        throw error;
      },
    );
    return true;
  } catch {
    return false;
  }
}

/** The records still held, oldest first, after the bounds are applied. */
export function listSpooledCrashReports(
  dir: string,
  now: number,
): Promise<readonly SpooledReportEntry[]> {
  return pruneSpool(dir, now, 0, 0);
}

/** One record's request; `null` for a record that is gone or malformed. */
export async function readSpooledCrashReport(
  dir: string,
  entry: SpooledReportEntry,
): Promise<SpooledReport | null> {
  let bytes: Buffer;
  try {
    bytes = await readFile(join(dir, entry.name));
  } catch {
    return null;
  }
  if (bytes.byteLength > CRASH_REPORT_SPOOL_MAX_RECORD_BYTES) return null;
  const newline = bytes.indexOf(0x0a);
  if (newline <= 0) return null;
  const url = bytes.subarray(0, newline).toString("utf8");
  if (!isSpoolableUrl(url)) return null;
  return { url, body: new Uint8Array(bytes.subarray(newline + 1)) };
}

/** The record was delivered, or can never be: remove it. */
export async function deleteSpooledCrashReport(
  dir: string,
  entry: SpooledReportEntry,
): Promise<void> {
  await removeQuietly(join(dir, entry.name));
}

/**
 * A delivery attempt failed in a way that may pass: count it. The record is
 * removed once {@link CRASH_REPORT_SPOOL_MAX_ATTEMPTS} attempts are spent.
 */
export async function recordSpooledCrashReportAttempt(
  dir: string,
  entry: SpooledReportEntry,
): Promise<void> {
  const parsed = parseRecordName(entry.name);
  const path = join(dir, entry.name);
  if (
    parsed === null ||
    parsed.attempts + 1 >= CRASH_REPORT_SPOOL_MAX_ATTEMPTS
  ) {
    await removeQuietly(path);
    return;
  }
  await rename(
    path,
    join(dir, recordName(parsed.writtenAt, parsed.id, parsed.attempts + 1)),
  ).catch(() => undefined);
}

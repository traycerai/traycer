import { lstat, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "./credentials-fs";
import {
  readRegularFileBytesNoFollowSync,
  type RegularFileBytesRead,
} from "./host-update-attempt-fs";

// A small on-disk queue of crash and error reports from a sandbox that had no
// path out when they were made.
//
// On a sandbox the host's own reports leave only through the host-owned
// transport, which exists while the sandbox runtime is up. Before it (early
// boot), after it (shutdown), and for the CLI at any time, a send would take
// the process's own path, which the team's egress policy judges. Instead the
// sender writes the exact request it would have sent here, and the host
// delivers it through its transport once that is up. A record holds the
// endpoint URL and the serialized envelope, byte for byte: nothing the direct
// send would not have carried.
//
// Written by the CLI and the host, drained by the host only. Every function
// here is best-effort and never throws.
//
// A record's endpoint is only a claim: anything that can write the host data
// directory can place a record. So the reader returns a record only when its
// endpoint is an envelope endpoint of the reporting address the drainer is
// configured with, and the drainer never posts a body somewhere a record
// chose. The spool directory, its records and its temporary files are used
// only as they are: a symbolic link in their place is refused, never followed.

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
// `.tmp-<written at, ms>-<random>`, a writer's file before it is published.
const TEMPORARY_NAME = /^\.tmp-(\d{1,16})-[a-z0-9]{12}$/;
const TEMPORARY_FILE_GRACE_MS = 60_000;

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
    const marker = readRegularFileBytesNoFollowSync(path, 16);
    if (marker.kind !== "bytes") return false;
    const text = marker.bytes.toString("utf8");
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

/**
 * Whether `url` is an envelope endpoint of the reporting service at
 * `reportingAddress` (`https://<key>@<host>[/<path>]/<project>`): the same
 * origin, and the path `[/<path>]/api/<project id>/envelope/`. Any project id
 * is accepted, so one drainer can deliver records whose writers report to
 * different projects of that service.
 */
function isEnvelopeEndpointOf(url: string, reportingAddress: string): boolean {
  let endpoint: URL;
  let address: URL;
  try {
    endpoint = new URL(url);
    address = new URL(reportingAddress);
  } catch {
    return false;
  }
  if (address.protocol !== "https:" || endpoint.origin !== address.origin) {
    return false;
  }
  const prefix = address.pathname.slice(0, address.pathname.lastIndexOf("/"));
  if (!endpoint.pathname.startsWith(`${prefix}/`)) return false;
  return /^\/api\/\d+\/envelope\/$/.test(
    endpoint.pathname.slice(prefix.length),
  );
}

/** The spool directory itself, not a symbolic link to one. */
async function isSpoolDirectory(dir: string): Promise<boolean> {
  try {
    return (await lstat(dir)).isDirectory();
  } catch {
    return false;
  }
}

/** A regular file's size; `null` for anything else, a symbolic link included. */
async function regularFileSize(path: string): Promise<number | null> {
  try {
    const stats = await lstat(path);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

/**
 * The records in the spool, oldest first, after dropping what the bounds do
 * not allow: expired, oversized or exhausted records, then the oldest until
 * the count and total size fit.
 */
export async function listSpooledCrashReports(
  dir: string,
  now: number,
): Promise<readonly SpooledReportEntry[]> {
  if (!(await isSpoolDirectory(dir))) return [];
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
      // Any other name is not the spool's, and stays.
      const temporary = TEMPORARY_NAME.exec(name);
      if (
        temporary !== null &&
        now - Number(temporary[1]) >= TEMPORARY_FILE_GRACE_MS
      ) {
        await removeQuietly(path);
      }
      continue;
    }
    const bytes = await regularFileSize(path);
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
    (kept.length > CRASH_REPORT_SPOOL_MAX_RECORDS ||
      total > CRASH_REPORT_SPOOL_MAX_TOTAL_BYTES)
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
 * the record limit, its URL is not a plain `https:` endpoint, or the spool
 * directory is a symbolic link; otherwise the oldest records go to make room.
 * Resolves `true` once the record is on disk.
 */
export async function spoolCrashReport(
  dir: string,
  url: string,
  body: string | Uint8Array,
  now: number,
): Promise<boolean> {
  if (!isSpoolableUrl(url)) return false;
  const size = Buffer.byteLength(url) + 1 + Buffer.byteLength(body);
  if (size > CRASH_REPORT_SPOOL_MAX_RECORD_BYTES) return false;
  const record = encodeRecord(url, body);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await isSpoolDirectory(dir))) return false;
    const id = Math.random().toString(36).slice(2).padEnd(12, "0").slice(0, 12);
    const temporary = join(dir, `.tmp-${now}-${id}`);
    try {
      await writeFile(temporary, record, { mode: 0o600, flag: "wx" });
    } catch (error) {
      // A name already taken is another file, not this call's to remove.
      if (errorCode(error) !== "EEXIST") await removeQuietly(temporary);
      return false;
    }
    try {
      await rename(temporary, join(dir, recordName(now, id, 0)));
    } catch {
      await removeQuietly(temporary);
      return false;
    }
    // Prune after publication so the last writer sees every concurrent rename.
    await listSpooledCrashReports(dir, now);
    return true;
  } catch {
    return false;
  }
}

/**
 * One record's request, when its endpoint is an envelope endpoint of
 * `reportingAddress`, the reporting address (DSN) the drainer is configured
 * with. `null` for a record that is gone, malformed, over the record limit, a
 * symbolic link, or addressed anywhere else: deliver only what this returns.
 */
export async function readSpooledCrashReport(
  dir: string,
  entry: SpooledReportEntry,
  reportingAddress: string,
): Promise<SpooledReport | null> {
  if (parseRecordName(entry.name) === null) return null;
  if (!(await isSpoolDirectory(dir))) return null;
  let read: RegularFileBytesRead;
  try {
    read = readRegularFileBytesNoFollowSync(
      join(dir, entry.name),
      CRASH_REPORT_SPOOL_MAX_RECORD_BYTES,
    );
  } catch {
    return null;
  }
  if (read.kind !== "bytes") return null;
  const newline = read.bytes.indexOf(0x0a);
  if (newline <= 0) return null;
  const url = read.bytes.subarray(0, newline).toString("utf8");
  if (!isSpoolableUrl(url) || !isEnvelopeEndpointOf(url, reportingAddress)) {
    return null;
  }
  return { url, body: new Uint8Array(read.bytes.subarray(newline + 1)) };
}

/** The record was delivered, or can never be: remove it. */
export async function deleteSpooledCrashReport(
  dir: string,
  entry: SpooledReportEntry,
): Promise<void> {
  if (parseRecordName(entry.name) === null) return;
  if (!(await isSpoolDirectory(dir))) return;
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
  if (parsed === null || !(await isSpoolDirectory(dir))) return;
  const path = join(dir, entry.name);
  if (parsed.attempts + 1 >= CRASH_REPORT_SPOOL_MAX_ATTEMPTS) {
    await removeQuietly(path);
    return;
  }
  await rename(
    path,
    join(dir, recordName(parsed.writtenAt, parsed.id, parsed.attempts + 1)),
  ).catch(() => undefined);
}

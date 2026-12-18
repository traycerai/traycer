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
// A record's endpoint is only a claim: any process in a sandbox can write the
// spool, so a record never picks where its body goes. The reader takes the
// reporting addresses the drainer allows (its own and the CLI's) and delivers
// a record only when its endpoint is exactly one of their envelope endpoints:
// the same origin, that address's own project path and its public key, with
// no query parameter beyond the SDK's own, no credentials and no fragment. It
// then hands back that address's envelope URL, rebuilt as the SDK builds it,
// never the record's text. A record addressed anywhere else is `refused`; one
// that can't be read as a record (malformed, over the record limit, not a
// regular file) is `unreadable`. The drainer deletes both, and can count each
// kind. A read that fails in a way that may pass (too many open files, an I/O
// or permission error) reports the record as gone; the drainer counts an
// attempt on it as on a failed delivery, so one whose read keeps failing goes
// at the attempt limit. An allowed address the drainer can't deliver to makes
// every record for it `refused`: check each with `isUsableReportingAddress`
// once, at start. The
// spool directory, its records and its temporary files are used only as they
// are: a symbolic link in their place is refused, never followed.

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

/**
 * What reading one record found. `deliver`: post `body` to `url`, the matched
 * allowed address's own envelope URL. `refused`: addressed to anything else.
 * `unreadable`: malformed, over the record limit, or not a regular file.
 */
export type SpooledReport =
  | {
      readonly kind: "deliver";
      readonly url: string;
      readonly body: Uint8Array;
    }
  | { readonly kind: "refused" }
  | { readonly kind: "unreadable" };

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

// The SDK's reporting address grammar (`dsnFromString` in `@sentry/core`):
// `<protocol>://<public key>[:<secret>]@<host>[:<port>]/[<path>/]<project id>`.
// Read as the SDK reads it: the match ends at a line break, and the project id
// is the leading digits of the last segment.
const REPORTING_ADDRESS =
  /^(?:(\w+):)\/\/(?:(\w+)(?::(\w+)?)?@)((?:\[[:.%\w]+\]|[\w.-]+))(?::(\d+))?\/(.+)/;
// The SDK's envelope API version, the `sentry_version` it sends.
const SENTRY_API_VERSION = "7";
// `sentry_client`, `<sdk name>/<sdk version>`, the only value a record keeps.
const SENTRY_CLIENT = /^[\w.-]{1,64}\/[\w.+-]{1,64}$/;
const SDK_QUERY_PARAMETERS = new Set([
  "sentry_key",
  "sentry_version",
  "sentry_client",
]);

/** An allowed reporting address, as the SDK reads it. */
interface ReportingAddress {
  /** The envelope URL without its query, as the SDK builds it. */
  readonly endpoint: string;
  /** `endpoint` parsed, to compare a record's endpoint with. */
  readonly origin: string;
  readonly pathname: string;
  readonly publicKey: string;
}

function parseReportingAddress(address: string): ReportingAddress | null {
  const match = REPORTING_ADDRESS.exec(address);
  if (match === null) return null;
  const [, protocol, publicKey, , host, port, location] = match;
  if (protocol !== "https" || publicKey === undefined || host === undefined) {
    return null;
  }
  const segments = (location ?? "").split("/");
  const projectId = /^\d+/.exec(segments.pop() ?? "")?.[0];
  if (projectId === undefined) return null;
  const path = segments.join("/");
  const endpoint = `https://${host}${port === undefined ? "" : `:${port}`}${path === "" ? "" : `/${path}`}/api/${projectId}/envelope/`;
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return null;
  }
  // A `?` or `#` in the path would put a query or a fragment in the SDK's own
  // URL for this address, which no record may carry.
  if (parsed.search !== "" || parsed.hash !== "") return null;
  return {
    endpoint,
    origin: parsed.origin,
    pathname: parsed.pathname,
    publicKey,
  };
}

/**
 * Whether the drainer can deliver to `address` at all: an `https:` reporting
 * address, read as the SDK reads it. Every record for an address that is not
 * comes back `refused`, like one addressed elsewhere, so check each allowed
 * address once, at start, and report an unusable one apart.
 */
export function isUsableReportingAddress(address: string): boolean {
  return parseReportingAddress(address) !== null;
}

/**
 * The envelope URL to deliver a record to: `address`'s own, rebuilt with the
 * query the SDK sends, when the record's endpoint is exactly that address's.
 * `null` for any other endpoint.
 */
function deliveryUrl(recorded: URL, address: ReportingAddress): string | null {
  if (
    recorded.origin !== address.origin ||
    recorded.pathname !== address.pathname ||
    recorded.username !== "" ||
    recorded.password !== ""
  ) {
    return null;
  }
  const query = recorded.searchParams;
  for (const name of new Set(query.keys())) {
    if (!SDK_QUERY_PARAMETERS.has(name) || query.getAll(name).length !== 1) {
      return null;
    }
  }
  const version = query.get("sentry_version");
  const client = query.get("sentry_client");
  if (
    query.get("sentry_key") !== address.publicKey ||
    (version !== null && version !== SENTRY_API_VERSION) ||
    (client !== null && !SENTRY_CLIENT.test(client))
  ) {
    return null;
  }
  const rebuilt = new URLSearchParams({
    sentry_version: SENTRY_API_VERSION,
    sentry_key: address.publicKey,
  });
  if (client !== null) rebuilt.set("sentry_client", client);
  return `${address.endpoint}?${rebuilt.toString()}`;
}

/** Whether `dir` is the spool directory itself, absent, or anything else. */
async function spoolDirectoryState(
  dir: string,
): Promise<"directory" | "absent" | "other"> {
  try {
    return (await lstat(dir)).isDirectory() ? "directory" : "other";
  } catch (error) {
    return errorCode(error) === "ENOENT" ? "absent" : "other";
  }
}

/** The spool directory itself, not a symbolic link to one. */
async function isSpoolDirectory(dir: string): Promise<boolean> {
  return (await spoolDirectoryState(dir)) === "directory";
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
 * One record, read for delivery against `allowedReportingAddresses`, the
 * reporting addresses (DSNs) the drainer may post to. See {@link SpooledReport}
 * for the outcomes. `null` when the record is gone, or its read failed in a
 * way that may pass: count an attempt with
 * {@link recordSpooledCrashReportAttempt}, as for a failed delivery (for a
 * record that is gone it does nothing). Post only a `deliver`.
 */
export async function readSpooledCrashReport(
  dir: string,
  entry: SpooledReportEntry,
  allowedReportingAddresses: readonly string[],
): Promise<SpooledReport | null> {
  if (parseRecordName(entry.name) === null) return { kind: "unreadable" };
  const state = await spoolDirectoryState(dir);
  if (state === "absent") return null;
  if (state === "other") return { kind: "unreadable" };
  let read: RegularFileBytesRead;
  try {
    read = readRegularFileBytesNoFollowSync(
      join(dir, entry.name),
      CRASH_REPORT_SPOOL_MAX_RECORD_BYTES,
    );
  } catch (error) {
    // The reader's own error, with no system code, is a record over the limit.
    // A system error (too many open files, an I/O or permission error) may
    // pass: the drainer counts an attempt, and the record is tried again.
    return errorCode(error) === null ? { kind: "unreadable" } : null;
  }
  if (read.kind === "absent") return null;
  if (read.kind === "not-regular") return { kind: "unreadable" };
  const newline = read.bytes.indexOf(0x0a);
  if (newline <= 0) return { kind: "unreadable" };
  const line = read.bytes.subarray(0, newline).toString("utf8");
  let recorded: URL;
  try {
    recorded = new URL(line);
  } catch {
    return { kind: "unreadable" };
  }
  // The parser drops an empty fragment, so the text is checked for one.
  if (line.includes("#")) return { kind: "refused" };
  for (const allowed of allowedReportingAddresses) {
    const address = parseReportingAddress(allowed);
    const url = address === null ? null : deliveryUrl(recorded, address);
    if (url !== null) {
      return {
        kind: "deliver",
        url,
        body: new Uint8Array(read.bytes.subarray(newline + 1)),
      };
    }
  }
  return { kind: "refused" };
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
 * A delivery attempt, or a read, failed in a way that may pass: count it. The
 * record is removed once {@link CRASH_REPORT_SPOOL_MAX_ATTEMPTS} attempts are
 * spent. A record that is already gone is left as it is.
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

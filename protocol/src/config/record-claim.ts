import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { link, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  holderProvablyDead,
  isHolderProvablyDead,
  queryPidStartFingerprint,
} from "./credentials-lock";
import {
  errorCode,
  NOT_REGULAR_CAUSES,
  readRegularFileNoFollow,
  readRegularFileNoFollowProvingAbsence,
  type NotRegularCause,
  type RegularFileNoFollowRead,
} from "./host-update-attempt-fs";

/**
 * A host-lifecycle record claimed aside: `supervisor.json`,
 * `supervisor-run.json` or `desktop-presence.json` renamed to a private name
 * beside it by a writer that checks whose record it is before removing or
 * rewriting it, and links it back when it is not theirs.
 *
 * While a record sits under such a name its canonical name is vacant, so a
 * reader that decides on `absent` asks {@link readRecordProvingAbsence}, which
 * counts a claim as presence while its claimer may still be running, or the
 * process its record names may.
 *
 * The name is `<record>.<pid>.<fingerprint>.<uuid>.<suffix>`: the claimer's
 * pid and start fingerprint, so a reader can tell a claim left by a process
 * that died from one in progress by the store lock's own rule
 * ({@link holderProvablyDead}). The fingerprint is base64url, and is left out
 * where it cannot be read (Windows), giving `<record>.<pid>.<uuid>.<suffix>`:
 * the only name 1.5.4 and earlier write, so their claims are recognised too.
 */
export const RECORD_CLAIM_SUFFIXES = ["release", "owed", "inherit"] as const;
export type RecordClaimSuffix = (typeof RECORD_CLAIM_SUFFIXES)[number];

/** The process a claim names. */
export interface RecordClaimHolder {
  readonly pid: number;
  /** `queryPidStartFingerprintAsync`'s answer; `null` when unreadable. */
  readonly fingerprint: string | null;
}

export function recordClaimPath(
  recordPath: string,
  suffix: RecordClaimSuffix,
  holder: RecordClaimHolder,
): string {
  const fingerprint =
    holder.fingerprint === null
      ? ""
      : `.${Buffer.from(holder.fingerprint, "utf8").toString("base64url")}`;
  return `${recordPath}.${holder.pid}${fingerprint}.${randomUUID()}.${suffix}`;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const CLAIM_TAIL = new RegExp(
  `^\\.([1-9][0-9]*)(?:\\.([A-Za-z0-9_-]+))?\\.${UUID}\\.(?:${RECORD_CLAIM_SUFFIXES.join("|")})$`,
);

/** The holder a directory entry names, when it is a claim of `recordName`. */
function claimHolderOf(
  recordName: string,
  entry: string,
): RecordClaimHolder | null {
  if (!entry.startsWith(recordName)) return null;
  const match = CLAIM_TAIL.exec(entry.slice(recordName.length));
  if (match === null) return null;
  const pid = Number(match[1]);
  if (!Number.isSafeInteger(pid)) return null;
  const encoded = match[2];
  return {
    pid,
    fingerprint:
      encoded === undefined
        ? null
        : Buffer.from(encoded, "base64url").toString("utf8"),
  };
}

function claimsAmong(
  recordName: string,
  entries: readonly string[],
): readonly { entry: string; holder: RecordClaimHolder }[] {
  const claims: { entry: string; holder: RecordClaimHolder }[] = [];
  for (const entry of entries) {
    const holder = claimHolderOf(recordName, entry);
    if (holder !== null) claims.push({ entry, holder });
  }
  return claims;
}

/**
 * Whether a record's text describes nothing that may still run: the process
 * it names is provably gone, or it is no record. Supplied by each reader for
 * its own format.
 */
export type RecordIsGone = (text: string) => Promise<boolean>;

/**
 * What the listings of a record's directory show, read for a decision on the
 * record being absent:
 *
 * - `claim-held` - a claim of the record whose claimer is not provably dead,
 *   a stale claim whose record is not provably gone ({@link RecordIsGone}), or
 *   a claim that appeared after the first listing. A claim is stale only when
 *   the store lock would break a holder recorded the same way
 *   (`holderProvablyDead`): its pid is gone, or it runs a process with another
 *   start fingerprint. A claim with no fingerprint and a live pid is held.
 * - `record-listed` - the record under its own name in a listing, and no
 *   claim held.
 * - `neither`.
 *
 * A stale claim is judged by the record in it because its claimer may have
 * died with a running process's record aside. Until that process writes it
 * again ({@link republishOwnRecord}; 1.5.4 and earlier never do), the claim
 * is the only evidence of it.
 *
 * A claimer is judged after the listing that showed its claim, so by then it
 * may have put the record back and another may have claimed it. When the
 * first listing held claims and none counted as presence, the directory is
 * listed again, and a claim that was not in the first listing is held.
 */
export type RecordListing = "claim-held" | "record-listed" | "neither";

/** The directory could not be listed, with the cause. */
interface UnprovenListing {
  readonly unproven: string;
}

interface ListedRecord {
  readonly listing: RecordListing;
  /**
   * Why the listings cannot prove the record absent: the directory could not
   * be listed, or a stale claim could not be read. `null` when they can.
   * Whatever they did show still counts.
   */
  readonly unproven: string | null;
}

/** The directory's entries; `[]` when it is missing. */
async function readEntries(
  recordPath: string,
): Promise<readonly string[] | UnprovenListing> {
  try {
    return await readdir(dirname(recordPath));
  } catch (cause) {
    return isMissingDirectory(cause)
      ? []
      : { unproven: errorCode(cause) ?? String(cause) };
  }
}

function readEntriesSync(recordPath: string): string[] | null {
  try {
    return readdirSync(dirname(recordPath));
  } catch (cause) {
    return isMissingDirectory(cause) ? [] : null;
  }
}

/** The listings' verdict once no claim in `first` counted as presence. */
function settleListing(
  recordName: string,
  first: readonly string[],
  firstClaims: readonly { entry: string }[],
  second: readonly string[],
): RecordListing {
  if (firstClaims.length === 0) {
    return first.includes(recordName) ? "record-listed" : "neither";
  }
  const judged = new Set(firstClaims.map(({ entry }) => entry));
  if (claimsAmong(recordName, second).some(({ entry }) => !judged.has(entry))) {
    return "claim-held";
  }
  return first.includes(recordName) || second.includes(recordName)
    ? "record-listed"
    : "neither";
}

async function listRecord(
  recordPath: string,
  recordIsGone: RecordIsGone,
): Promise<ListedRecord> {
  const first = await readEntries(recordPath);
  if ("unproven" in first) {
    return { listing: "neither", unproven: first.unproven };
  }
  const recordName = basename(recordPath);
  const claims = claimsAmong(recordName, first);
  let unproven: string | null = null;
  for (const { entry, holder } of claims) {
    if (!(await holderProvablyDead(holder.pid, holder.fingerprint))) {
      return { listing: "claim-held", unproven: null };
    }
    const read = await readRegularFileNoFollow(
      join(dirname(recordPath), entry),
    );
    // A claim gone since the listing is settled by the second one.
    if (read.kind === "absent") continue;
    if (read.kind === "unreadable") {
      unproven ??= read.cause;
    } else if (!(await recordIsGone(read.text))) {
      return { listing: "claim-held", unproven: null };
    }
  }
  const second = claims.length === 0 ? first : await readEntries(recordPath);
  if ("unproven" in second) {
    return {
      listing: first.includes(recordName) ? "record-listed" : "neither",
      unproven: unproven ?? second.unproven,
    };
  }
  return {
    listing: settleListing(recordName, first, claims, second),
    unproven,
  };
}

/**
 * The read for a decision that acts on a host-lifecycle record being absent:
 * {@link readRegularFileNoFollowProvingAbsence}, and an `absent` answer only
 * when the record's directory, listed after that read, shows neither the
 * record nor a claim that counts as presence ({@link RecordListing}), and the
 * record's name is still vacant when read once more. A record claimed aside
 * reads `unreadable` (`record-claimed-aside`), and so does one the listing
 * showed but the last read did not (`record-moved-during-read`): a claimer
 * put it back before the listing, and another claimed it again after. A
 * directory that cannot be listed, or a stale claim that cannot be read,
 * proves nothing either way: `unreadable` with that failure's cause, unless
 * what could be listed or the last read shows the record after all.
 *
 * Every put-back links the record to its name before it removes its claim,
 * so a record that is there throughout - under its name or a held claim - is
 * in the listing under one of the two, unless the listing itself misses an
 * entry renamed while it runs. On Linux a directory that fits in one
 * directory read, as the host home does, is listed under the lock a rename
 * in it takes; a larger directory, or another system, has no such promise.
 */
export async function readRecordProvingAbsence(
  recordPath: string,
  recordIsGone: RecordIsGone,
): Promise<RegularFileNoFollowRead> {
  const read = await readRegularFileNoFollowProvingAbsence(recordPath);
  if (read.kind !== "absent") return read;
  const { listing, unproven } = await listRecord(recordPath, recordIsGone);
  if (listing === "claim-held") {
    return { kind: "unreadable", cause: "record-claimed-aside" };
  }
  const again = await readRegularFileNoFollowProvingAbsence(recordPath);
  if (again.kind !== "absent") return again;
  if (listing === "record-listed") {
    return { kind: "unreadable", cause: "record-moved-during-read" };
  }
  return unproven === null ? again : { kind: "unreadable", cause: unproven };
}

/** The `unreadable` causes {@link readRecordProvingAbsence} adds to its read's. */
export const RECORD_MOTION_CAUSES = [
  "record-claimed-aside",
  "record-moved-during-read",
] as const;

type NamedUnreadableCause =
  | NotRegularCause
  | (typeof RECORD_MOTION_CAUSES)[number];

/**
 * What an `unreadable` answer of {@link readRecordProvingAbsence} says.
 *
 * - `in-motion`: a writer is at work on the name - the record is claimed
 *   aside, was moved during the read, or appeared or was replaced at the
 *   open. It clears when that writer finishes, within its few operations.
 *   Two claims of a dead claimer last longer: one holding a running process's
 *   record, until that process writes it again ({@link republishOwnRecord})
 *   or, from 1.5.4, exits; and one on Windows or from 1.5.4 whose claimer's
 *   pid another process now has, until that process exits.
 * - `lasting`: the name holds something none of our writers leaves there (a
 *   link, a directory or another special file), or the read failed (a
 *   permission or I/O error). Waiting does not clear it; the next
 *   supervisor's write replaces any of them but a directory.
 *
 * A decision that would refuse or wait on a record it cannot read does so
 * only on `in-motion`, and takes `lasting` as it takes no record.
 */
export type UnreadableRecordVerdict = "in-motion" | "lasting";

const NAMED_UNREADABLE_CAUSES: ReadonlySet<string> = new Set<string>([
  ...NOT_REGULAR_CAUSES,
  ...RECORD_MOTION_CAUSES,
]);

function isNamedUnreadableCause(cause: string): cause is NamedUnreadableCause {
  return NAMED_UNREADABLE_CAUSES.has(cause);
}

function namedUnreadableVerdict(
  cause: NamedUnreadableCause,
): UnreadableRecordVerdict {
  switch (cause) {
    case "record-claimed-aside":
    case "record-moved-during-read":
    case "attempt-record-appeared-at-open":
    case "attempt-record-swapped-at-open":
      return "in-motion";
    case "attempt-record-is-symlink":
    case "attempt-record-not-a-regular-file":
      return "lasting";
  }
}

/**
 * The verdict on an `unreadable` cause. Every cause the reads name has one
 * here; any other cause is the error a failed open or read threw, `lasting`.
 */
export function unreadableRecordVerdict(
  cause: string,
): UnreadableRecordVerdict {
  return isNamedUnreadableCause(cause)
    ? namedUnreadableVerdict(cause)
    : "lasting";
}

/**
 * {@link listRecord} for a synchronous actuator, with the caller's spawn-free
 * existence probe standing in for the lock's asynchronous one, and its own
 * judgement of the record in a stale claim. The claimer's decision is the
 * same {@link isHolderProvablyDead}. A caller follows it as
 * {@link readRecordProvingAbsence} does: `claim-held` is presence, which a
 * directory that cannot be listed answers here too, and otherwise the record
 * is read once more, `record-listed` with that read absent being presence
 * too.
 */
export function listRecordSync(
  recordPath: string,
  processExists: (pid: number) => "exists" | "gone" | "unknown",
  claimedRecordIsGone: (claimPath: string) => boolean,
): RecordListing {
  const first = readEntriesSync(recordPath);
  if (first === null) return "claim-held";
  const recordName = basename(recordPath);
  const claims = claimsAmong(recordName, first);
  const held = claims.some(
    ({ entry, holder }) =>
      !isHolderProvablyDead({
        alive: processExists(holder.pid) !== "gone",
        recordedFingerprint: holder.fingerprint,
        currentFingerprint: queryPidStartFingerprint(holder.pid),
      }) || !claimedRecordIsGone(join(dirname(recordPath), entry)),
  );
  if (held) return "claim-held";
  const second = claims.length === 0 ? first : readEntriesSync(recordPath);
  if (second === null) return "claim-held";
  return settleListing(recordName, first, claims, second);
}

/**
 * Whether a record other than the owner's latest write can be nobody's
 * current one: {@link RecordIsGone}, or an older write of the owner's own.
 * Nothing on disk orders two records of different processes, so one whose
 * process may still run is never superseded.
 */
export type RecordIsSuperseded = (text: string) => Promise<boolean>;

/**
 * Remove the stale claims of `recordPath` that hold a superseded record.
 * Called by the record's owner right after it has written the record, so
 * any claim naming the owner itself is behind the name. A claim is stale when
 * its claimer is provably dead by the rule {@link readRecordProvingAbsence}
 * reads it by. A held claim is its claimer's. Best-effort.
 */
export async function removeStaleRecordClaims(
  recordPath: string,
  isSuperseded: RecordIsSuperseded,
): Promise<void> {
  const entries = await readEntries(recordPath);
  if ("unproven" in entries) return;
  for (const { entry, holder } of claimsAmong(basename(recordPath), entries)) {
    if (!(await holderProvablyDead(holder.pid, holder.fingerprint))) continue;
    const claim = join(dirname(recordPath), entry);
    const read = await readRegularFileNoFollow(claim).catch(() => null);
    if (read?.kind !== "text" || !(await isSuperseded(read.text))) continue;
    await rm(claim, { force: true }).catch(() => undefined);
  }
}

export interface OwnRecord {
  readonly path: string;
  /** Exactly the text of the owner's latest write. */
  readonly latest: string;
  readonly isSuperseded: RecordIsSuperseded;
  /** The owner's own publish: an atomic replace. */
  readonly replace: (path: string, text: string) => Promise<void>;
}

/**
 * Put the owner's latest record back at its name, when something other than
 * the owner took it away: a second owner that published over it and then
 * exited, or was killed, or a claimer that died with it aside. The owner does
 * not write its record again on its own, so it calls this on its own
 * schedule.
 *
 * - The name is vacant and no claim is held: the latest is linked in, so a
 *   record written meanwhile wins. A held claim's claimer is at work, and
 *   will put its record back or remove its own.
 * - The name holds a superseded record: replaced as every publish replaces,
 *   once a second read shows the same record. The process it names may have
 *   written once more and exited while it was being judged; a process proven
 *   gone cannot write after that.
 * - Anything else - a record of another process that may still run, or one
 *   that cannot be read - is left. The owner's returns once that process is
 *   gone.
 *
 * Answers whether the name holds the owner's latest. Throws what `replace`
 * does.
 */
export async function republishOwnRecord(own: OwnRecord): Promise<boolean> {
  const current = await readRegularFileNoFollow(own.path);
  if (current.kind === "unreadable") return false;
  if (current.kind === "text") {
    if (current.text === own.latest) return true;
    if (!(await own.isSuperseded(current.text))) return false;
    const judged = await readRegularFileNoFollow(own.path);
    if (judged.kind !== "text" || judged.text !== current.text) return false;
    await own.replace(own.path, own.latest);
  } else if (
    !(await vacantAndUnclaimed(own.path)) ||
    !(await writeWhileVacant(own.path, own.latest))
  ) {
    return false;
  }
  await removeStaleRecordClaims(own.path, own.isSuperseded);
  return true;
}

/**
 * Whether the name is vacant with no claim held. Listed again when a stale
 * claim had to be judged, as {@link RecordListing} is: that claimer may have
 * put the record back meanwhile, and another may have claimed it.
 */
async function vacantAndUnclaimed(recordPath: string): Promise<boolean> {
  const first = await readEntries(recordPath);
  if ("unproven" in first) return false;
  const recordName = basename(recordPath);
  const claims = claimsAmong(recordName, first);
  for (const { holder } of claims) {
    if (!(await holderProvablyDead(holder.pid, holder.fingerprint))) {
      return false;
    }
  }
  const second = claims.length === 0 ? first : await readEntries(recordPath);
  if ("unproven" in second) return false;
  return settleListing(recordName, first, claims, second) === "neither";
}

/** Write `text` at `path` only while nothing is there. */
async function writeWhileVacant(path: string, text: string): Promise<boolean> {
  const temporary = join(dirname(path), `.${process.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, text, { encoding: "utf8", mode: 0o600 });
    await link(temporary, path);
    return true;
  } catch {
    return false;
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

function isMissingDirectory(cause: unknown): boolean {
  return cause instanceof Error && "code" in cause && cause.code === "ENOENT";
}

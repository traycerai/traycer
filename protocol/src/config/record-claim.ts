import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  holderProvablyDead,
  isHolderProvablyDead,
  queryPidStartFingerprint,
} from "./credentials-lock";
import {
  readRegularFileNoFollowProvingAbsence,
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
 * counts a claim whose claimer may still be running as presence.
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

/** The claims of `recordPath` in its directory; `null` when it cannot be listed. */
async function listRecordClaims(
  recordPath: string,
): Promise<readonly { entry: string; holder: RecordClaimHolder }[] | null> {
  let entries: string[];
  try {
    entries = await readdir(dirname(recordPath));
  } catch (cause) {
    return isMissingDirectory(cause) ? [] : null;
  }
  return claimsAmong(basename(recordPath), entries);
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
 * What one listing of a record's directory shows, read for a decision on the
 * record being absent:
 *
 * - `claim-held` - a claim of the record whose claimer is not provably dead,
 *   or a directory that could not be listed. A claim is stale only when the
 *   store lock would break a holder recorded the same way
 *   (`holderProvablyDead`): its pid is gone, or it runs a process with
 *   another start fingerprint. A claim with no fingerprint and a live pid is
 *   held.
 * - `record-listed` - the record under its own name, and no claim held.
 * - `neither`.
 */
export type RecordListing = "claim-held" | "record-listed" | "neither";

async function listRecord(recordPath: string): Promise<RecordListing> {
  let entries: string[];
  try {
    entries = await readdir(dirname(recordPath));
  } catch (cause) {
    return isMissingDirectory(cause) ? "neither" : "claim-held";
  }
  const recordName = basename(recordPath);
  for (const { holder } of claimsAmong(recordName, entries)) {
    if (!(await holderProvablyDead(holder.pid, holder.fingerprint))) {
      return "claim-held";
    }
  }
  return entries.includes(recordName) ? "record-listed" : "neither";
}

/**
 * The read for a decision that acts on a host-lifecycle record being absent:
 * {@link readRegularFileNoFollowProvingAbsence}, and an `absent` answer only
 * when the record's directory, listed after that read, shows neither the
 * record nor a held claim of it, and the record's name is still vacant when
 * read once more. A record claimed aside reads `unreadable`
 * (`record-claimed-aside`), and so does one the listing showed but the last
 * read did not (`record-moved-during-read`): a claimer put it back before the
 * listing, and another claimed it again after.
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
): Promise<RegularFileNoFollowRead> {
  const read = await readRegularFileNoFollowProvingAbsence(recordPath);
  if (read.kind !== "absent") return read;
  const listing = await listRecord(recordPath);
  if (listing === "claim-held") {
    return { kind: "unreadable", cause: "record-claimed-aside" };
  }
  const again = await readRegularFileNoFollowProvingAbsence(recordPath);
  if (again.kind === "absent" && listing === "record-listed") {
    return { kind: "unreadable", cause: "record-moved-during-read" };
  }
  return again;
}

/**
 * {@link listRecord} for a synchronous actuator, with the caller's spawn-free
 * existence probe standing in for the lock's asynchronous one; the decision
 * is the same {@link isHolderProvablyDead}. A caller follows it as
 * {@link readRecordProvingAbsence} does: `claim-held` is presence, and
 * otherwise the record is read once more, `record-listed` with that read
 * absent being presence too.
 */
export function listRecordSync(
  recordPath: string,
  processExists: (pid: number) => "exists" | "gone" | "unknown",
): RecordListing {
  let entries: string[];
  try {
    entries = readdirSync(dirname(recordPath));
  } catch (cause) {
    return isMissingDirectory(cause) ? "neither" : "claim-held";
  }
  const recordName = basename(recordPath);
  const held = claimsAmong(recordName, entries).some(
    ({ holder }) =>
      !isHolderProvablyDead({
        alive: processExists(holder.pid) !== "gone",
        recordedFingerprint: holder.fingerprint,
        currentFingerprint: queryPidStartFingerprint(holder.pid),
      }),
  );
  if (held) return "claim-held";
  return entries.includes(recordName) ? "record-listed" : "neither";
}

/**
 * Remove the stale claims of `recordPath`: those whose claimer is provably
 * dead by the same rule {@link readRecordProvingAbsence} reads them by. The
 * one place a stale claim is removed, called by the record's owner right
 * after it has written the record. A held claim is left to its claimer: one
 * that renamed the owner's new record aside between that write and this
 * sweep holds the only copy, and links it back.
 * Best-effort.
 */
export async function removeStaleRecordClaims(
  recordPath: string,
): Promise<void> {
  const claims = await listRecordClaims(recordPath);
  if (claims === null) return;
  const directory = dirname(recordPath);
  await Promise.all(
    claims.map(async ({ entry, holder }) => {
      if (!(await holderProvablyDead(holder.pid, holder.fingerprint))) return;
      await rm(join(directory, entry), { force: true }).catch(() => undefined);
    }),
  );
}

function isMissingDirectory(cause: unknown): boolean {
  return cause instanceof Error && "code" in cause && cause.code === "ENOENT";
}

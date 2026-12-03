import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { link, lstat, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  holderProvablyDead,
  isHolderProvablyDead,
  ownPidStartFingerprintAsync,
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
 * What the listings of a record's directory show, read for a decision on the
 * record being absent:
 *
 * - `claim-held` - a claim of the record whose claimer is not provably dead,
 *   or a claim that appeared after the first listing. A claim is stale only
 *   when the store lock would break a holder recorded the same way
 *   (`holderProvablyDead`): its pid is gone, or it runs a process with
 *   another start fingerprint. A claim with no fingerprint and a live pid is
 *   held.
 * - `record-listed` - the record under its own name in a listing, and no
 *   claim held.
 * - `neither`.
 *
 * A claimer is judged after the listing that showed its claim, so by then it
 * may have put the record back and another may have claimed it. When the
 * first listing held claims and every one was stale, the directory is listed
 * again, and a claim that was not in the first listing is held.
 */
export type RecordListing = "claim-held" | "record-listed" | "neither";

/** A directory that could not be listed, with the error's code. */
interface UnlistableDirectory {
  readonly unlistable: string;
}

/** The directory's entries; `[]` when it is missing. */
async function readEntries(
  recordPath: string,
): Promise<readonly string[] | UnlistableDirectory> {
  try {
    return await readdir(dirname(recordPath));
  } catch (cause) {
    return isMissingDirectory(cause)
      ? []
      : { unlistable: errorCode(cause) ?? String(cause) };
  }
}

function readEntriesSync(recordPath: string): string[] | null {
  try {
    return readdirSync(dirname(recordPath));
  } catch (cause) {
    return isMissingDirectory(cause) ? [] : null;
  }
}

/** The listing's verdict once every claim in `first` was judged stale. */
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
): Promise<RecordListing | UnlistableDirectory> {
  const first = await readEntries(recordPath);
  if ("unlistable" in first) return first;
  const recordName = basename(recordPath);
  const claims = claimsAmong(recordName, first);
  for (const { holder } of claims) {
    if (!(await holderProvablyDead(holder.pid, holder.fingerprint))) {
      return "claim-held";
    }
  }
  const second = claims.length === 0 ? first : await readEntries(recordPath);
  if ("unlistable" in second) return second;
  return settleListing(recordName, first, claims, second);
}

/**
 * The read for a decision that acts on a host-lifecycle record being absent:
 * {@link readRegularFileNoFollowProvingAbsence}, and an `absent` answer only
 * when the record's directory, listed after that read, shows neither the
 * record nor a held claim of it, and the record's name is still vacant when
 * read once more. A record claimed aside reads `unreadable`
 * (`record-claimed-aside`), and so does one the listing showed but the last
 * read did not (`record-moved-during-read`): a claimer put it back before the
 * listing, and another claimed it again after. A directory that cannot be
 * listed proves nothing either way: `unreadable` with that error's code.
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
  if (typeof listing === "object") {
    return { kind: "unreadable", cause: listing.unlistable };
  }
  if (listing === "claim-held") {
    return { kind: "unreadable", cause: "record-claimed-aside" };
  }
  const again = await readRegularFileNoFollowProvingAbsence(recordPath);
  if (again.kind === "absent" && listing === "record-listed") {
    return { kind: "unreadable", cause: "record-moved-during-read" };
  }
  return again;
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
 *   open. It clears when that writer finishes, within its few operations;
 *   only a claim on Windows or from 1.5.4, whose dead claimer's pid another
 *   process now has, holds until that process exits.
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
 * existence probe standing in for the lock's asynchronous one; the decision
 * is the same {@link isHolderProvablyDead}. A caller follows it as
 * {@link readRecordProvingAbsence} does: `claim-held` is presence, which a
 * directory that cannot be listed answers here too, and otherwise the record
 * is read once more, `record-listed` with that read absent being presence
 * too.
 */
export function listRecordSync(
  recordPath: string,
  processExists: (pid: number) => "exists" | "gone" | "unknown",
): RecordListing {
  const first = readEntriesSync(recordPath);
  if (first === null) return "claim-held";
  const recordName = basename(recordPath);
  const claims = claimsAmong(recordName, first);
  const held = claims.some(
    ({ holder }) =>
      !isHolderProvablyDead({
        alive: processExists(holder.pid) !== "gone",
        recordedFingerprint: holder.fingerprint,
        currentFingerprint: queryPidStartFingerprint(holder.pid),
      }),
  );
  if (held) return "claim-held";
  const second = claims.length === 0 ? first : readEntriesSync(recordPath);
  if (second === null) return "claim-held";
  return settleListing(recordName, first, claims, second);
}

/**
 * What a record held under a claim is to the record's owner, which supplies
 * the answer for its own format:
 *
 * - `own-latest`: exactly the text of the owner's own latest write.
 * - `superseded`: a record that cannot be anyone's current one, whatever the
 *   order of the writes - one whose own process (the supervisor or desktop it
 *   names) is provably gone, an older write of the owner's own, or text that
 *   is no record at all.
 * - `other`: anything else - a record of another process that may still run.
 *   Nothing orders it against the owner's, so it is never removed and never
 *   overwritten here.
 */
export type ClaimedRecordVerdict = "own-latest" | "superseded" | "other";

export type ClassifyClaimedRecord = (
  text: string,
) => Promise<ClaimedRecordVerdict>;

/** What `reclaimOwnRecord` does when a stale claim holds another owner's record that may still run. */
export type ContestedReclaim = "decline" | "take-own";

/**
 * The claims of `recordPath`: whether any is held, and each stale one with
 * its text (`null` when it cannot be read). `null` when the directory cannot
 * be listed.
 */
async function readClaims(recordPath: string): Promise<{
  readonly anyHeld: boolean;
  readonly stale: ReadonlyArray<{
    readonly path: string;
    readonly text: string | null;
  }>;
} | null> {
  const entries = await readEntries(recordPath);
  if ("unlistable" in entries) return null;
  const directory = dirname(recordPath);
  let anyHeld = false;
  const stale: Array<{ readonly path: string; readonly text: string | null }> =
    [];
  for (const { entry, holder } of claimsAmong(basename(recordPath), entries)) {
    if (!(await holderProvablyDead(holder.pid, holder.fingerprint))) {
      anyHeld = true;
      continue;
    }
    const path = join(directory, entry);
    const read = await readRegularFileNoFollow(path).catch(() => null);
    stale.push({ path, text: read?.kind === "text" ? read.text : null });
  }
  return { anyHeld, stale };
}

/**
 * Remove the stale claims of `recordPath` that hold a `superseded` record.
 * A claim is stale when its claimer is provably dead by the rule
 * {@link readRecordProvingAbsence} reads it by. The one place a stale claim is
 * removed, called by the record's owner right after it has written the
 * record.
 *
 * A stale claim can hold the only copy of a record that is still current: a
 * claimer that renamed a live process's record aside and died before linking
 * it back. Nothing on disk orders two records of different processes, so a
 * filled name does not prove that record superseded. Only what `classify`
 * calls `superseded` is removed - a record whose process is provably gone
 * describes nothing running, and an older write of the owner's own is behind
 * its latest. Every other claim stays, for its owner's
 * {@link reclaimOwnRecord}, or for this sweep once that owner is gone. A held
 * claim is its claimer's. Best-effort.
 */
export async function removeStaleRecordClaims(
  recordPath: string,
  classify: ClassifyClaimedRecord,
): Promise<void> {
  const claims = await readClaims(recordPath);
  if (claims === null) return;
  for (const claim of claims.stale) {
    if (claim.text === null) continue;
    if ((await classify(claim.text)) !== "superseded") continue;
    await rm(claim.path, { force: true }).catch(() => undefined);
  }
}

/**
 * Take the owner's record back from a claim whose claimer died holding it.
 *
 * A claimer that renames a record aside to check whose it is links it back
 * when it is not its own; one that dies in between leaves that record under
 * its claim, the canonical name vacant, and every proving read answering
 * `absent` once the claim is stale. The record's owner does not write it
 * again on its own, so it calls this on its own schedule.
 *
 * The claim holding the owner's latest write (`own-latest`) is put back at
 * the name, and then that claim is gone, only while all of these hold:
 *
 * - the name is vacant, or holds a record the owner calls `superseded` (an
 *   older write of its own, or one of a process provably gone);
 * - no claim of the record is held - that claimer is at work and will put
 *   its record back;
 * - no stale claim holds a record that cannot be read;
 * - with `contested` at `"decline"`, no stale claim holds an `other` record.
 *   Such a record may be newer than the owner's, and nothing orders the two,
 *   so the owner takes nothing until that record's owner takes it back or is
 *   gone. With `"take-own"`, the owner takes its own back and leaves that
 *   claim where it is, for its owner: an owner whose record must not read as
 *   absent while it runs (a desktop's presence) passes it, since two owners
 *   that each decline for the other would leave the name vacant for both.
 *
 * The claims are listed again just before the put-back, and a claim that
 * appeared since stops it. A superseded record at the name is first claimed
 * aside under this process's own claim, and read there: when it is not the
 * record that was judged, it is linked back, so a live owner that runs beside
 * one that died holding the name is not hidden for good, and nothing newer is
 * overwritten. The owner's claim is then linked into the vacant name. A
 * record written to the name meanwhile wins, since `link` refuses an
 * existing name, and the owner's claim is left where it is.
 *
 * What remains is a writer that publishes and a claimer that claims its
 * record aside between that second listing and the link. The claimer's
 * put-back then finds the name taken by the owner's record and keeps the
 * other record under its claim: nothing is lost, but the name holds the
 * owner's record rather than that one until its owner writes again. A 1.5.4
 * claimer's put-back removes its claim when the name is taken, so against
 * 1.5.4 that record is lost. A claim of this process that cannot be
 * settled - its record cannot go back (a third record took the name and it
 * is not superseded, or the link fails), or the claim cannot be removed -
 * stays, and each later call for that record finishes that step first
 * (`keptClaims`). Best-effort.
 */
export async function reclaimOwnRecord(
  recordPath: string,
  classify: ClassifyClaimedRecord,
  contested: ContestedReclaim,
): Promise<void> {
  for (const [claimed, kept] of keptClaims) {
    if (kept.recordPath !== recordPath) continue;
    if (kept.step === "remove") await removeClaim(claimed, recordPath);
    else await putBack(claimed, recordPath, classify);
  }
  const current = await readRegularFileNoFollow(recordPath).catch(() => null);
  if (current === null || current.kind === "unreadable") return;
  const claims = await readClaims(recordPath);
  if (claims === null || claims.anyHeld || claims.stale.length === 0) return;
  const replacing = current.kind === "text" ? current.text : null;
  if (replacing !== null && (await classify(replacing)) !== "superseded") {
    return;
  }
  let own: string | null = null;
  for (const claim of claims.stale) {
    if (claim.text === null) return;
    const verdict = await classify(claim.text);
    if (verdict === "other" && contested === "decline") return;
    if (verdict === "own-latest") own ??= claim.path;
  }
  if (own === null) return;
  const again = await readClaims(recordPath);
  const listed = new Set(claims.stale.map((claim) => claim.path));
  if (
    again === null ||
    again.anyHeld ||
    again.stale.some((claim) => !listed.has(claim.path))
  ) {
    return;
  }
  let displaced: string | null = null;
  if (replacing !== null) {
    displaced = recordClaimPath(recordPath, "release", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    try {
      await rename(recordPath, displaced);
    } catch {
      return;
    }
    const claimed = await readRegularFileNoFollow(displaced).catch(() => null);
    if (claimed?.kind !== "text" || claimed.text !== replacing) {
      await putBack(displaced, recordPath, classify);
      return;
    }
  }
  const installed = await link(own, recordPath).then(
    () => true,
    () => false,
  );
  if (installed) await rm(own, { force: true }).catch(() => undefined);
  if (displaced === null) return;
  // Not installed: a record written to the name meanwhile wins, and the
  // owner's stays claimed; any other failure leaves the name vacant, so the
  // superseded record goes back rather than leaving nothing to read.
  if (installed) await removeClaim(displaced, recordPath);
  else await putBack(displaced, recordPath, classify);
}

/**
 * The claims this process holds that are still to be settled, by claim
 * path: the record path each belongs to, and what is left to do - link it
 * back (`put-back`), or remove it once its record is back or superseded
 * (`remove`). This process holds them, so no reclaim takes them; the next
 * `reclaimOwnRecord` of that record does that step first. A claim leaves
 * only once it is gone.
 */
const keptClaims = new Map<
  string,
  { readonly recordPath: string; readonly step: "put-back" | "remove" }
>();

/**
 * Link a record this process claimed aside back to its vacant name, then
 * remove the claim. When a record took the name meanwhile, the claim is
 * removed when that record is the same file or the claimed one is
 * `superseded`; otherwise, and when the link fails for any other reason, it
 * stays under the claim, which reads as in motion rather than absent.
 */
async function putBack(
  claimed: string,
  recordPath: string,
  classify: ClassifyClaimedRecord,
): Promise<void> {
  try {
    await link(claimed, recordPath);
  } catch (err) {
    if (
      errorCode(err) !== "EEXIST" ||
      !(await takenByItOrSuperseded(claimed, recordPath, classify))
    ) {
      await settle(claimed, recordPath, "put-back");
      return;
    }
  }
  await removeClaim(claimed, recordPath);
}

async function takenByItOrSuperseded(
  claimed: string,
  recordPath: string,
  classify: ClassifyClaimedRecord,
): Promise<boolean> {
  const [held, named] = await Promise.all([
    lstat(claimed).catch(() => null),
    lstat(recordPath).catch(() => null),
  ]);
  if (
    held !== null &&
    named !== null &&
    held.ino === named.ino &&
    held.dev === named.dev
  ) {
    return true;
  }
  const read = await readRegularFileNoFollow(claimed).catch(() => null);
  return read?.kind === "text" && (await classify(read.text)) === "superseded";
}

async function removeClaim(claimed: string, recordPath: string): Promise<void> {
  await rm(claimed, { force: true }).catch(() => undefined);
  await settle(claimed, recordPath, "remove");
}

/** Forget `claimed` once it is gone; otherwise keep it with `step` left to do. */
async function settle(
  claimed: string,
  recordPath: string,
  step: "put-back" | "remove",
): Promise<void> {
  const gone = await lstat(claimed).then(
    () => false,
    (err: unknown) => errorCode(err) === "ENOENT",
  );
  if (gone) keptClaims.delete(claimed);
  else keptClaims.set(claimed, { recordPath, step });
}

function isMissingDirectory(cause: unknown): boolean {
  return cause instanceof Error && "code" in cause && cause.code === "ENOENT";
}

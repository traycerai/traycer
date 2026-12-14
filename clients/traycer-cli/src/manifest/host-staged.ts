import { constants } from "node:fs";
import {
  type FileHandle,
  lstat,
  open,
  rename,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { HostStagedRecord as SharedHostStagedRecord } from "@traycer/protocol/config/installation";
import {
  HOST_STAGED_RECORD_SCHEMA_VERSION as SHARED_HOST_STAGED_RECORD_SCHEMA_VERSION,
  isStructurallyValidStagedExecutablePath,
  readHostStagedRecordAt as readSharedHostStagedRecordAt,
} from "@traycer/protocol/config/installation";
import type { Environment } from "../runner/environment";
import { createCliLogger } from "../logger";
import { mldsaCountersignatureRequired } from "../registry/trusted-keys";
import { CLI_ERROR_CODES, cliError, isErrnoException } from "../runner/errors";
import { hostStagedDir } from "../store/paths";

// The staged-store sidecar (`staged.json`) - Host Update Layer Redesign
// Tech Plan, "CLI: two-phase split with a staged store". Carries
// EVERYTHING needed to materialize `install.json` at apply time except
// the fields minted at materialization (`installId`, `installedAt` - the
// latter not modeled here yet; ticket 2 wires apply's materialization).
//
// Unlike `HostInstallRecord`'s reader, this one is DELIBERATELY tolerant:
// a malformed or unknown-`schemaVersion` sidecar returns `null` rather
// than throwing, so a corrupt/foreign-version staged dir is simply
// treated as "no valid stage" and reconciled away (deleted) rather than
// crashing every locked command that runs the stage reconcile.

export const HOST_STAGED_RECORD_SCHEMA_VERSION =
  SHARED_HOST_STAGED_RECORD_SCHEMA_VERSION;
export type HostStagedRecord = SharedHostStagedRecord;
export { isStructurallyValidStagedExecutablePath };

// Reads and validates the sidecar at an explicit directory (rather than
// always the canonical `hostStagedDir(environment)`) so the same tolerant
// parser can validate a `staged.old-*` aside candidate during reconcile's
// aside-recovery step, not just the live `staged/` dir.
export async function readHostStagedRecordAt(
  stagedDirPath: string,
): Promise<HostStagedRecord | null> {
  return readSharedHostStagedRecordAt(stagedDirPath);
}

// The stage every update decision may act on. A registry stage that a build
// requiring the ML-DSA countersignature knows did not pass it reads as no
// stage at all, so each planner takes its nothing-staged path and downloads
// the host again through both checks; reconcile deletes the tree itself. A
// stage whose evidence cannot be read proves nothing either way, so no
// decision is taken on it: neither applying it nor treating its slot as
// empty. The command stops, and the stage is left as it is.
export async function readHostStagedRecord(
  environment: Environment,
): Promise<HostStagedRecord | null> {
  const logger = createCliLogger(environment);
  const stagedDir = hostStagedDir(environment);
  const record = await readHostStagedRecordAt(stagedDir);
  const countersignature =
    record === null
      ? null
      : await stageCountersignatureEligibility(stagedDir, record);
  logger.debug("Host staged record read completed", {
    environment,
    found: record !== null,
    countersignature,
    version: record?.version ?? null,
  });
  if (countersignature === "unreadable") {
    throw unreadableStageEvidenceError(environment);
  }
  return countersignature === "eligible" ? record : null;
}

export function unreadableStageEvidenceError(environment: Environment): Error {
  const stagedDir = hostStagedDir(environment);
  const evidencePath = join(stagedDir, COUNTERSIGNATURE_EVIDENCE_FILENAME);
  return cliError({
    code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
    message: `staged host: ${evidencePath} cannot be read, so the staged host can be neither applied nor replaced; restore read access to it, or delete ${stagedDir} to download the host again`,
    details: { stagedDir },
    exitCode: 1,
  });
}

// The stage as it stands on disk, for plans and bookkeeping that take no
// decision on its bytes: one known to have failed the ML-DSA check reads as
// none, and one whose evidence cannot be read keeps its identity. Every
// decision to apply, keep or replace a stage reads `readHostStagedRecord`.
export interface ObservedHostStage {
  readonly record: HostStagedRecord;
  // False when the evidence cannot be read: the stage's identity is known,
  // whether it can be applied is not.
  readonly evidenceReadable: boolean;
}

export async function observeHostStage(
  environment: Environment,
): Promise<ObservedHostStage | null> {
  const stagedDir = hostStagedDir(environment);
  const record = await readHostStagedRecordAt(stagedDir);
  if (record === null) return null;
  const countersignature = await stageCountersignatureEligibility(
    stagedDir,
    record,
  );
  if (countersignature === "ineligible") return null;
  return { record, evidenceReadable: countersignature === "eligible" };
}

// A build that requires the ML-DSA countersignature stages a registry host
// only after its registry client verified both signatures, and says so with
// this file beside `staged.json`. A CLI that checked minisign alone never
// writes it. The stage directory is the extracted archive, so the archive
// may carry an entry at this name: the writer creates the file exclusively
// and the reader accepts only a regular file holding exactly the evidence.
const COUNTERSIGNATURE_EVIDENCE_FILENAME = "staged.mldsa.json";
const EVIDENCE_KEYS = ["archiveSha256", "stageId"];

export async function writeStageCountersignatureEvidence(
  stagedDirPath: string,
  record: HostStagedRecord,
): Promise<void> {
  if (!mldsaCountersignatureRequired()) return;
  try {
    await writeFile(
      join(stagedDirPath, COUNTERSIGNATURE_EVIDENCE_FILENAME),
      `${JSON.stringify({ stageId: record.stageId, archiveSha256: record.archiveSha256 })}\n`,
      { encoding: "utf8", mode: 0o600, flag: "wx" },
    );
  } catch (err) {
    if (!isErrnoException(err) || err.code !== "EEXIST") throw err;
    throw cliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      message: `host archive: contains '${COUNTERSIGNATURE_EVIDENCE_FILENAME}', a name the CLI reserves for its own stage evidence`,
      details: { stagedDirPath },
      exitCode: 1,
    });
  }
}

// `ineligible`: the evidence is known to be absent or wrong, so the stage may
// never be applied. `unreadable`: reading it failed, which proves nothing
// either way; the stage is neither applied nor discarded for that.
type StageCountersignatureEligibility =
  | "eligible"
  | "ineligible"
  | "unreadable";

export async function stageCountersignatureEligibility(
  stagedDirPath: string,
  record: HostStagedRecord,
): Promise<StageCountersignatureEligibility> {
  if (!mldsaCountersignatureRequired() || record.source.kind !== "registry") {
    return "eligible";
  }
  if (record.stageId === null) return "ineligible";
  const bytes = await readStageEvidence(
    join(stagedDirPath, COUNTERSIGNATURE_EVIDENCE_FILENAME),
  );
  if (bytes === "unreadable") return "unreadable";
  if (bytes === null) return "ineligible";
  let evidence: unknown;
  try {
    evidence = JSON.parse(bytes.toString("utf8"));
  } catch {
    return "ineligible";
  }
  const matches =
    evidence !== null &&
    typeof evidence === "object" &&
    Object.keys(evidence).sort().join() === EVIDENCE_KEYS.join() &&
    "stageId" in evidence &&
    evidence.stageId === record.stageId &&
    "archiveSha256" in evidence &&
    evidence.archiveSha256 === record.archiveSha256;
  return matches ? "eligible" : "ineligible";
}

// Real evidence is about 120 bytes.
const EVIDENCE_MAX_BYTES = 1024;
const EVIDENCE_OPEN_FLAGS =
  constants.O_RDONLY |
  (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0) |
  (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0);

// The entry's bytes; null when no regular file of evidence size stands at the
// name (nothing there, a link, a FIFO, an oversized file).
async function readStageEvidence(
  path: string,
): Promise<Buffer | null | "unreadable"> {
  let handle: FileHandle;
  try {
    handle = await open(path, EVIDENCE_OPEN_FLAGS);
  } catch (err) {
    // ELOOP is O_NOFOLLOW refusing a link at the name.
    const code = isErrnoException(err) ? err.code : null;
    return code === "ENOENT" || code === "ELOOP" ? null : "unreadable";
  }
  let result: Buffer | null | "unreadable";
  try {
    result = await readOpenedStageEvidence(handle, path);
  } catch {
    result = "unreadable";
  }
  try {
    await handle.close();
  } catch {
    return "unreadable";
  }
  return result;
}

async function readOpenedStageEvidence(
  handle: FileHandle,
  path: string,
): Promise<Buffer | null> {
  // Where `open` cannot refuse links (Windows) the entry itself must be the
  // regular file, not only what it leads to.
  if (!(await handle.stat()).isFile() || !(await lstat(path)).isFile()) {
    return null;
  }
  // Up to one byte past the cap, across short reads, until end of file.
  const buffer = Buffer.alloc(EVIDENCE_MAX_BYTES + 1);
  let length = 0;
  while (length < buffer.length) {
    const { bytesRead } = await handle.read(
      buffer,
      length,
      buffer.length - length,
      length,
    );
    if (bytesRead === 0) break;
    length += bytesRead;
  }
  return length > EVIDENCE_MAX_BYTES ? null : buffer.subarray(0, length);
}

// Writes the sidecar atomically at an explicit directory - used both to
// write into a not-yet-promoted temp dir (before it is renamed wholesale
// into `staged/`) and, in principle, directly at `hostStagedDir`.
export async function writeHostStagedRecordAt(
  stagedDirPath: string,
  record: HostStagedRecord,
): Promise<void> {
  const target = join(stagedDirPath, "staged.json");
  const tmp = `${target}.tmp`;
  await writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(tmp, target);
}

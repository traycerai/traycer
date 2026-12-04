import { lstat, readFile, rename, writeFile } from "node:fs/promises";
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
// requiring the ML-DSA countersignature cannot show passed it reads as no
// stage at all, so each planner takes its nothing-staged path and downloads
// the host again through both checks; reconcile deletes the tree itself.
export async function readHostStagedRecord(
  environment: Environment,
): Promise<HostStagedRecord | null> {
  const logger = createCliLogger(environment);
  const stagedDir = hostStagedDir(environment);
  const record = await readHostStagedRecordAt(stagedDir);
  const lacksCountersignature =
    record !== null && (await stageLacksCountersignature(stagedDir, record));
  logger.debug("Host staged record read completed", {
    environment,
    found: record !== null,
    lacksCountersignature,
    version: record?.version ?? null,
  });
  return lacksCountersignature ? null : record;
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

export async function stageLacksCountersignature(
  stagedDirPath: string,
  record: HostStagedRecord,
): Promise<boolean> {
  if (!mldsaCountersignatureRequired() || record.source.kind !== "registry") {
    return false;
  }
  if (record.stageId === null) return true;
  const evidencePath = join(stagedDirPath, COUNTERSIGNATURE_EVIDENCE_FILENAME);
  let evidence: unknown;
  try {
    if (!(await lstat(evidencePath)).isFile()) return true;
    evidence = JSON.parse(await readFile(evidencePath, "utf8"));
  } catch {
    return true;
  }
  return !(
    evidence !== null &&
    typeof evidence === "object" &&
    Object.keys(evidence).sort().join() === EVIDENCE_KEYS.join() &&
    "stageId" in evidence &&
    evidence.stageId === record.stageId &&
    "archiveSha256" in evidence &&
    evidence.archiveSha256 === record.archiveSha256
  );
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

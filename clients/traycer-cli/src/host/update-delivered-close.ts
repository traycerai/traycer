import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { readHostHeldVersion } from "@traycer/protocol/config/installation";
import { isStrictlyNewerHostVersion } from "@traycer-clients/shared/host-version/compare-host-versions";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import {
  readHostInstallRecord,
  type HostInstallRecord,
} from "../manifest/host-install";
import {
  readHostStagedRecordAt,
  type HostStagedRecord,
} from "../manifest/host-staged";
import { checkStagedHostFloor } from "../installer/apply";
import type {
  HostDownloadOutcome,
  StageMaintenanceContenderOptions,
} from "../installer/download-stage";
import { flushDirectory } from "../installer/flush-tree";
import { renameWithRetry } from "../installer/rename-retry";
import {
  nonterminalCliAttemptError,
  requireCliUpdateMutationCapability,
  withCliUpdateContender,
} from "./update-contender";
import {
  attemptIdentityOf,
  sameAttemptIdentity,
  type HostUpdateAttemptRecord,
  readUpdateAttemptRecord,
} from "@traycer-clients/shared/host-update";
import { currentInstallPlatform } from "../installer/install";
import type { Environment } from "../runner/environment";
import { hostHomeDir, hostStagedDir } from "../store/paths";
import {
  parkStagedApply,
  NO_UPDATE_EXECUTOR_FAULTS,
  runLocalAttemptExecutorSegment,
} from "./update-executor";

/**
 * A park observed here is only a hint. Both admission and promotion
 * must recheck its identity under the locks.
 *
 * An update already delivered - its target installed and running for this
 * home - whose executor never wrote the ending, concluded before a download
 * admits. It is the close a no-op `host update` makes
 * (`releaseAfterClosingStaleAttempt`), a `defer` that can start nothing,
 * narrowed to `delivered-only`: of the conclusions recovery can reach, only
 * `complete` is written, on the evidence fenced with that write. Every other
 * active record - an activation still owed, which may be a live executor
 * between its spans, or evidence that is missing or contradicts the record -
 * is left byte-identical, and the download yields to it as before. A live
 * holder answers busy, as it does to the download itself.
 */
export async function prepareHostDownload(
  environment: Environment,
): Promise<HostUpdateAttemptRecord | null> {
  const record = await readUpdateAttemptRecord(hostHomeDir(environment));
  if (record.kind !== "valid") return null;
  if (isAutomaticWorkPark(record.value)) return record.value;
  if (record.value.execution !== "active") return null;
  await runLocalAttemptExecutorSegment(
    {
      platform: currentInstallPlatform(),
      contender: {
        environment,
        reason: "host-download",
        waitMs: 30_000,
        pollIntervalMs: 100,
      },
      request: async () => ({
        kind: "release",
        reason: "nothing-to-do",
        boundAttemptId: null,
        boundIdentity: null,
      }),
      recoveredActivation: "park",
      afterRecovery: "report",
      recoveryConclusions: "delivered-only",
      nowIso: () => new Date().toISOString(),
      faults: NO_UPDATE_EXECUTOR_FAULTS,
    },
    async () => undefined,
    () => {
      throw new Error("a release selection never reaches execution");
    },
  );
  return null;
}

interface ParkSnapshot {
  readonly installed: HostInstallRecord;
  readonly stagePresent: boolean;
}

export interface ParkReplacement {
  readonly kind: "replacement";
  readonly park: HostUpdateAttemptRecord;
  readonly snapshot: ParkSnapshot;
  readonly options: StageMaintenanceContenderOptions;
}

function isAutomaticWorkPark(record: HostUpdateAttemptRecord): boolean {
  return (
    record.execution === "parked" &&
    record.phase === "waiting-for-work" &&
    record.continuation === "resume-apply" &&
    record.trigger === "automatic"
  );
}

export async function snapshotParkReplacement(
  contender: StageMaintenanceContenderOptions,
  park: HostUpdateAttemptRecord,
  target: string,
): Promise<ParkReplacement> {
  const options = { ...contender, admission: "attempt-executor" as const };
  const snapshot = await withCliUpdateContender(options, () =>
    checkPark(options.environment, park, target),
  );
  return { kind: "replacement", park, snapshot, options };
}

// Both locks are held. No reconcile or yank cleanup here: even a withdrawn
// stage belongs to the old park until the replacement is ready.
async function checkPark(
  environment: Environment,
  park: HostUpdateAttemptRecord,
  target: string,
): Promise<ParkSnapshot> {
  const current = await readUpdateAttemptRecord(hostHomeDir(environment));
  const installed = await readHostInstallRecord(environment);
  const held = await readHostHeldVersion(environment);
  const staged = await readHostStagedRecordAt(hostStagedDir(environment));
  const baseline = park.claim;
  if (
    current.kind !== "valid" ||
    !isAutomaticWorkPark(current.value) ||
    !sameAttemptIdentity(
      attemptIdentityOf(current.value),
      attemptIdentityOf(park),
    ) ||
    current.value.targetVersion !== park.targetVersion ||
    baseline === undefined ||
    current.value.claim === undefined ||
    current.value.claim.installGeneration !== baseline.installGeneration ||
    current.value.claim.stageFingerprint !== baseline.stageFingerprint ||
    installed === null ||
    installed.version !== current.value.claim.installedVersion ||
    encodeInstallGeneration(installed) !== baseline.installGeneration ||
    held?.installId === installed.installId ||
    !isStrictlyNewerHostVersion(target, installed.version) ||
    !isStrictlyNewerHostVersion(target, park.targetVersion) ||
    (staged !== null &&
      (staged.version !== park.targetVersion ||
        staged.stageId === null ||
        staged.stageId !== baseline.stageFingerprint))
  )
    throw nonterminalCliAttemptError("host-download", "yield", park);
  return { installed, stagePresent: staged !== null };
}

export async function promoteOverPark(
  replacement: ParkReplacement,
  candidate: HostStagedRecord,
  tempPath: string,
): Promise<HostDownloadOutcome> {
  const { park, options, snapshot } = replacement;
  const { environment } = options;
  const checkFloor = (installed: HostInstallRecord): Promise<string> =>
    checkStagedHostFloor(environment, installed, candidate, tempPath, false);
  await checkFloor(snapshot.installed);
  return withCliUpdateContender(options, async (capability) => {
    const { installed, stagePresent } = await checkPark(
      environment,
      park,
      candidate.version,
    );
    if (stagePresent !== snapshot.stagePresent || candidate.stageId === null)
      throw nonterminalCliAttemptError(options.reason, "yield", park);
    await checkFloor(installed);

    const stage = hostStagedDir(environment);
    const home = dirname(stage);
    const verify = (): Promise<void> =>
      requireCliUpdateMutationCapability(capability, options);
    // A bound continue can fetch an absent stage. A foreign stage would
    // terminalize it. Make every restorable aside unreachable before
    // opening that gap, including leftovers from earlier ordinary swaps.
    const stageName = basename(stage);
    const oldPrefix = stageName + ".old-";
    const retired: string[] = [];
    const retire = async (path: string): Promise<void> => {
      const dead = stage + ".dead-" + randomUUID();
      await renameWithRetry(path, dead, verify);
      retired.push(dead);
    };
    for (const name of await readdir(home)) {
      if (name.startsWith(oldPrefix)) await retire(join(home, name));
    }
    await flushDirectory(home);
    const entries = await readdir(home);
    if (
      entries.some((name) => name.startsWith(oldPrefix)) ||
      entries.includes(stageName) !== stagePresent
    )
      throw nonterminalCliAttemptError(options.reason, "yield", park);
    if (stagePresent) {
      await retire(stage);
      await flushDirectory(home);
    }
    // Never roll back on an ambiguous record write. Either durable park
    // can resume from absence, but only one can use the candidate.
    await parkStagedApply(
      options,
      capability,
      {
        targetVersion: candidate.version,
        stageFingerprint: candidate.stageId,
        acceptStoreFormatLoss: false,
      },
      attemptIdentityOf(park),
      "automatic",
      installed.version,
      encodeInstallGeneration(installed),
    );
    await renameWithRetry(tempPath, stage, verify);
    await flushDirectory(home);
    // A perpetually busy host may never run ordinary stage maintenance.
    for (const dead of retired) {
      await verify();
      await rm(dead, { recursive: true, force: true }).catch(() => undefined);
    }
    return {
      outcome: "promoted",
      stagedVersion: candidate.version,
      installedVersion: installed.version,
    };
  });
}

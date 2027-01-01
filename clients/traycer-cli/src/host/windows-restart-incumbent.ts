import { removalHolderClear } from "@traycer-clients/shared/host-lock/removal-holder";
import { probeProcessExistenceWithoutSpawn } from "@traycer-clients/shared/host-lock/process-identity";
import { readRegularFileBytesNoFollowSync } from "@traycer/protocol/config/host-update-attempt-fs";
import { listRecordSync } from "@traycer/protocol/config/record-claim";
import {
  parseSupervisorRecordText,
  supervisorRecordPath,
} from "@traycer/protocol/config/supervisor-record";
import {
  compareProcessStartIdentity,
  isProcessStartIdentity,
} from "@traycer/protocol/host/lifecycle";
import { hostHomeDir, hostPidMetadataPath } from "../store/paths";
import { z } from "zod";
import type { Environment } from "../runner/environment";
import {
  getPublishedProcessIdentityVerdict,
  matchLiveProcessStartIdentity,
} from "../store/process-identity";
import {
  parseSupervisorRunStateText,
  supervisorRunStatePath,
  readSupervisorRecordProvingAbsence,
  readSupervisorRunStateProvingAbsence,
} from "./lifecycle-files";
import {
  parseHostPidIdentity,
  readHostPidMetadataEvidence,
} from "./pid-metadata";

const MAX_SLOT_RECORD_BYTES = 64 * 1024;

const incarnation = z.object({
  pid: z.number().int().positive(),
  identity: z.string().nullable(),
});

export const windowsRestartIncumbentSchema = z.object({
  supervisor: incarnation.nullable().or(z.literal("unknown")),
  runtime: incarnation.nullable().or(z.literal("unknown")),
});

export type WindowsRestartIncumbent = z.infer<
  typeof windowsRestartIncumbentSchema
>;

export async function readWindowsRestartIncumbent(
  environment: Environment,
): Promise<WindowsRestartIncumbent> {
  // Both absent is an empty slot, which admits a restart: a record claimed
  // aside reads `unreadable` (`unknown`) instead.
  const [run, supervisor, runtime] = await Promise.all([
    readSupervisorRunStateProvingAbsence(environment),
    readSupervisorRecordProvingAbsence(hostHomeDir(environment)),
    readHostPidMetadataEvidence(environment),
  ]);
  return {
    supervisor:
      run.kind === "valid" &&
      (supervisor.kind === "absent" ||
        (supervisor.kind === "valid" &&
          run.record.supervisorPid === supervisor.record.pid &&
          (supervisor.record.startIdentity === null ||
            compareProcessStartIdentity(
              run.record.supervisorStartIdentity,
              supervisor.record.startIdentity,
            ) === "same")))
        ? {
            pid: run.record.supervisorPid,
            identity: run.record.supervisorStartIdentity,
          }
        : run.kind === "absent" && supervisor.kind === "absent"
          ? null
          : run.kind === "absent" && supervisor.kind === "valid"
            ? {
                pid: supervisor.record.pid,
                identity: supervisor.record.startIdentity,
              }
            : "unknown",
    runtime:
      runtime.kind === "read"
        ? {
            pid: runtime.metadata.pid,
            identity: runtime.metadata.processStartIdentity,
          }
        : runtime.kind === "absent"
          ? null
          : "unknown",
  };
}

export async function readWindowsRestartSlot(
  environment: Environment,
): Promise<"empty" | "runtime-current" | "unknown" | "supervisor-current"> {
  const { supervisor, runtime } =
    await readWindowsRestartIncumbent(environment);
  const runtimeState = await incarnationState(runtime);
  const supervisorState = await incarnationState(supervisor);
  if (runtimeState === "current") return "runtime-current";
  if (runtimeState === "unknown" || supervisorState === "unknown")
    return "unknown";
  return supervisorState === "current" ? "supervisor-current" : "empty";
}

type RecordedIncarnation = z.infer<typeof incarnation>;

function runStateIncarnation(text: string): RecordedIncarnation | null {
  const record = parseSupervisorRunStateText(text);
  return record === null
    ? null
    : { pid: record.supervisorPid, identity: record.supervisorStartIdentity };
}

function supervisorIncarnation(text: string): RecordedIncarnation | null {
  const record = parseSupervisorRecordText(text);
  return record === null
    ? null
    : { pid: record.pid, identity: record.startIdentity };
}

function gone(record: RecordedIncarnation | null): boolean {
  if (record === null) return true;
  const exists = probeProcessExistenceWithoutSpawn(record.pid);
  if (exists === "gone") return true;
  if (exists === "unknown" || !isProcessStartIdentity(record.identity))
    return false;
  return (
    matchLiveProcessStartIdentity(record.pid, record.identity) === "different"
  );
}

export function windowsRestartSlotIsEmpty(
  environment: Environment,
  incumbent: WindowsRestartIncumbent,
): boolean {
  // A converged stop accounts for unrecorded processes in its sweep.
  for (const record of [incumbent.runtime, incumbent.supervisor]) {
    if (record !== "unknown" && !gone(record)) return false;
  }
  return recordedHostSlotIsEmpty(environment);
}

// Synchronous at the service-manager edge. An earlier observation cannot
// authorize a launch or takeover after a different host appears.
export function recordedHostSlotIsEmpty(environment: Environment): boolean {
  const read = (path: string): string | null => {
    const record = readRegularFileBytesNoFollowSync(
      path,
      MAX_SLOT_RECORD_BYTES,
    );
    if (record.kind === "absent") return null;
    if (record.kind === "not-regular") throw new Error();
    return record.bytes.toString("utf8");
  };
  // A lifecycle record absent here is read as `readRecordProvingAbsence`
  // reads it: a claim that is held, or whose record's process is not provably
  // gone, is presence; otherwise it is read once more, and a record the
  // listing showed but that read did not is presence too. Each presence
  // throws into the catch below: not empty.
  const readLifecycleRecord = (
    path: string,
    recorded: (text: string) => RecordedIncarnation | null,
  ): string | null => {
    const first = read(path);
    if (first !== null) return first;
    const listing = listRecordSync(
      path,
      probeProcessExistenceWithoutSpawn,
      (claim) => {
        const text = read(claim);
        return text === null || gone(recorded(text));
      },
    );
    if (listing === "claim-held") throw new Error();
    const again = read(path);
    if (again === null && listing === "record-listed") throw new Error();
    return again;
  };
  try {
    const runtime = read(hostPidMetadataPath(environment));
    if (runtime !== null) {
      const record = parseHostPidIdentity(JSON.parse(runtime));
      if (record === null || !gone(record)) return false;
    }
    const runPath = supervisorRunStatePath(environment);
    const run = readLifecycleRecord(runPath, runStateIncarnation);
    const runRecord = run === null ? null : runStateIncarnation(run);
    if (run !== null && (runRecord === null || !gone(runRecord))) return false;
    const supervisorPath = supervisorRecordPath(hostHomeDir(environment));
    const supervisor = readLifecycleRecord(
      supervisorPath,
      supervisorIncarnation,
    );
    if (supervisor !== null) {
      const record = supervisorIncarnation(supervisor);
      if (record === null || !gone(record)) return false;
    }
    // A running supervisor puts its run state back before its record, and may
    // do so after the run state was read here: the slot is empty only while
    // the run state is still the one judged above.
    return readLifecycleRecord(runPath, runStateIncarnation) === run;
  } catch {
    return false;
  }
}

async function incarnationState(
  incarnation: WindowsRestartIncumbent["runtime"],
): Promise<"gone" | "current" | "unknown"> {
  if (incarnation === null) return "gone";
  if (incarnation === "unknown") return "unknown";
  const verdict = await getPublishedProcessIdentityVerdict(
    incarnation.pid,
    incarnation.identity,
  );
  if (verdict === "dead" || verdict === "mismatch") return "gone";
  return verdict === "current" ? "current" : "unknown";
}

export function sameIncarnation(
  previous: WindowsRestartIncumbent["runtime"],
  pid: number,
  identity: string | null,
): boolean {
  return (
    previous !== null &&
    previous !== "unknown" &&
    previous.pid === pid &&
    compareProcessStartIdentity(previous.identity, identity) !== "different"
  );
}

export async function incumbentMayBeAlive(
  incumbent: WindowsRestartIncumbent,
): Promise<boolean> {
  for (const identity of [incumbent.runtime, incumbent.supervisor]) {
    // The stop's final convergence scan accounts for unrecorded slot
    // processes it swept. Keep checking any incumbent we identified by PID.
    if (identity === "unknown") continue;
    if ((await incarnationState(identity)) !== "gone") return true;
  }
  return false;
}

// Restart has its own incumbent sweep. Removal must also veto a new data
// writer at every registration or file mutation, including before PID publication.
export function removalRecordsClear(environment: Environment): boolean {
  return (
    recordedHostSlotIsEmpty(environment) &&
    removalHolderClear(hostHomeDir(environment))
  );
}

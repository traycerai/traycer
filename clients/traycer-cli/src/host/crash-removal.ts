import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { parseHostPreviousExit } from "@traycer/protocol/config/host-previous-exit";
import { readRegularFileBytesNoFollowSync } from "@traycer/protocol/config/host-update-attempt-fs";
import type { Environment } from "../runner/environment";
import { hostHomeDir } from "../store/paths";
import { getPublishedProcessIdentityVerdict } from "../store/process-identity";
import {
  readSupervisorRecordProvingAbsence,
  readSupervisorRunStateProvingAbsence,
} from "./lifecycle-files";
import { writeTextAtomically } from "./lifecycle-probe";
import { previousExitRecordPath } from "./previous-exit-record";

export const CRASH_REMOVAL_CAPABILITY = "crash-removal-v1";
const WAIT_MS = 10_000;

export interface CrashRun {
  readonly pid: number;
  readonly startIdentity: string;
  readonly attemptId: string;
  readonly supported: boolean;
}

const requestSchema = z.object({
  pid: z.number().int().positive(),
  startIdentity: z.string(),
  attemptId: z.uuid(),
  nonce: z.uuid(),
  expires: z.number().int(),
});

function readRecord(path: string): unknown {
  try {
    const file = readRegularFileBytesNoFollowSync(path, 16384);
    if (file.kind === "bytes") return JSON.parse(file.bytes.toString("utf8"));
  } catch {
    // Unreadable evidence never proves a crash or an acknowledgement.
  }
  return null;
}

/** A previous crash is a reason to ask, never evidence that there is no child. */
export async function readCrashRun(
  environment: Environment,
): Promise<CrashRun | null> {
  const [supervisor, run] = await Promise.all([
    readSupervisorRecordProvingAbsence(hostHomeDir(environment)),
    readSupervisorRunStateProvingAbsence(environment),
  ]);
  if (supervisor.kind !== "valid" || run.kind !== "valid") return null;
  const { pid, startIdentity, admittedAs, startedAt, capabilities } =
    supervisor.record;
  if (
    admittedAs !== "service" ||
    run.record.admission === "foreground" ||
    startIdentity === null ||
    run.record.supervisorPid !== pid ||
    run.record.supervisorStartIdentity !== startIdentity
  )
    return null;
  const previous = parseHostPreviousExit(
    readRecord(previousExitRecordPath(environment)),
  );
  if (
    !previous ||
    (previous.kind !== "crashed" && previous.kind !== "out-of-memory") ||
    Date.parse(previous.endedAt) < Date.parse(startedAt) ||
    Date.parse(previous.endedAt) > Date.now() ||
    (await getPublishedProcessIdentityVerdict(pid, startIdentity)) !== "current"
  )
    return null;
  return {
    pid,
    startIdentity,
    attemptId: previous.attemptId,
    supported: capabilities.includes(CRASH_REMOVAL_CAPABILITY),
  };
}

// This channel is separate from the stop intent. A child could have spawned
// on a grant just before the remover acquired the lock. Only the supervisor
// which has reaped that attempt may turn a request into an acknowledgement.
export function crashBackoffRequest(
  environment: Environment,
  startIdentity: string,
  attemptId: string,
) {
  const path = join(hostHomeDir(environment), "remove-during-backoff.json");
  const pending = () => {
    const request = requestSchema.safeParse(readRecord(path));
    if (!request.success) return null;
    const r = request.data;
    const remaining = r.expires - Date.now();
    return r.pid === process.pid &&
      r.startIdentity === startIdentity &&
      r.attemptId === attemptId &&
      remaining > 0 &&
      remaining <= WAIT_MS
      ? r
      : null;
  };
  return {
    pending: () => pending() !== null,
    async accept(): Promise<boolean> {
      const request = pending();
      if (!request) return false;
      try {
        await writeTextAtomically(path + ".accepted", JSON.stringify(request));
        return true;
      } catch {
        return false;
      }
    },
  };
}

export async function requestCrashExit(
  environment: Environment,
  run: CrashRun,
  verify: () => Promise<void>,
  stillUnpublished: () => Promise<boolean>,
): Promise<"stopped" | "retry" | "stalled"> {
  const path = join(hostHomeDir(environment), "remove-during-backoff.json");
  const accepted = path + ".accepted";
  const deadline = performance.now() + WAIT_MS;
  const expires = Date.now() + WAIT_MS;
  let request = {
    pid: run.pid,
    startIdentity: run.startIdentity,
    attemptId: run.attemptId,
    nonce: randomUUID(),
    expires,
  };
  try {
    await verify();
    await writeTextAtomically(path, JSON.stringify(request));
    let sawReply = false;
    while (performance.now() < deadline && Date.now() < expires) {
      if (!(await stillUnpublished())) return "retry";
      const ack = requestSchema.safeParse(readRecord(accepted));
      if (ack.success) {
        if (ack.data.nonce === request.nonce) sawReply = true;
        if (
          ack.data.nonce !== request.nonce &&
          (await getPublishedProcessIdentityVerdict(
            run.pid,
            run.startIdentity,
          )) !== "current"
        )
          return "retry";
      }
      if (
        ack.success &&
        ack.data.nonce === request.nonce &&
        ack.data.pid === run.pid &&
        ack.data.startIdentity === run.startIdentity &&
        ack.data.attemptId === request.attemptId &&
        ack.data.expires === expires
      ) {
        const verdict = await getPublishedProcessIdentityVerdict(
          run.pid,
          run.startIdentity,
        );
        if (verdict === "dead" || verdict === "mismatch")
          return performance.now() < deadline && Date.now() < expires
            ? "stopped"
            : "retry";
        if (verdict !== "current") return "retry";
      } else {
        const current = await readCrashRun(environment);
        // The supervisor may be removing its own records after accepting.
        // A lost reply must never be replaced by a mere observation of exit.
        if (current !== null) {
          if (
            current.pid !== run.pid ||
            current.startIdentity !== run.startIdentity ||
            !current.supported
          )
            return "retry";
          if (current.attemptId !== request.attemptId) {
            request = {
              ...request,
              attemptId: current.attemptId,
              nonce: randomUUID(),
            };
            await verify();
            await writeTextAtomically(path, JSON.stringify(request));
          }
        }
      }
      await sleep(100);
    }
    // A missing reply is not evidence of a hung host. Offer service
    // recovery only if exactly this attempt is still there at the deadline.
    if (sawReply || !(await stillUnpublished())) return "retry";
    const last = await readCrashRun(environment);
    return last?.pid === run.pid &&
      last.startIdentity === run.startIdentity &&
      last.supported &&
      last.attemptId === request.attemptId
      ? "stalled"
      : "retry";
  } finally {
    for (const file of [path, accepted]) {
      const read = requestSchema.safeParse(readRecord(file));
      if (read.success && read.data.nonce === request.nonce)
        rmSync(file, { force: true });
    }
  }
}

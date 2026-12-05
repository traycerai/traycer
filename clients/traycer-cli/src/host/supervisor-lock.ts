import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseStopIntent } from "@traycer/protocol/config/host-stop-intent";
import {
  acquireLock,
  readLockHolder,
  verifyLockHolderLivenessAsync,
  type LockHandle,
  type LockMetadata,
} from "@traycer-clients/shared/host-lock/cross-process-lock";
import { isErrnoException } from "../runner/errors";
import type { Environment } from "../runner/environment";
import { hostHomeDir, hostStopIntentPath } from "../store/paths";
import { getPublishedProcessIdentityVerdict } from "../store/process-identity";
import { readSupervisorRecordProvingAbsence } from "./lifecycle-files";
import {
  isSameStopIntent,
  isStopIntentFresh,
  type StopIntent,
  type StopIntentIdentity,
} from "./stop-intent";

// One supervisor per host home. A supervisor holds `supervisor.lock` from
// before its first spawn until it exits, and only a supervisor that was not
// turned away here publishes `supervisor.json` and `supervisor-run.json`.
//
// Whoever is there keeps the home, whether a person or the service started
// it: a start never evicts. A supervisor that has been asked to stop is on its
// way out, and is waited for.

const SUPERVISOR_LOCK_FILENAME = "supervisor.lock";

export function supervisorLockPath(home: string): string {
  return join(home, SUPERVISOR_LOCK_FILENAME);
}

/**
 * How long a start waits for a supervisor that was asked to stop. A granted
 * start has to acknowledge its spawn within `SUPERVISOR_SPAWN_ACK_MARGIN_MS`
 * of consuming its grant, so this stays below that.
 */
export const SUPERVISOR_LEAVING_WAIT_MS = 8_000;
const LEAVING_POLL_MS = 100;

/** This supervisor's hold on its host home. */
export interface SupervisorLock {
  readonly guarded: () => boolean;
  /**
   * Take the lock if this supervisor runs without it. One attempt, no wait,
   * never throws. Called on every observer tick and before every spawn. A
   * supervisor that finds it taken goes on as it is: the lock decides who may
   * start, and never ends a supervisor that already runs.
   */
  readonly ensure: () => Promise<void>;
  /**
   * Release it, once this supervisor's records were removed. Not for an exit
   * that owes a successor, whose end frees the lock. Never throws.
   */
  readonly release: () => Promise<void>;
}

export type SupervisorHomeClaim =
  /**
   * `guarded` when the lock was taken. Not when whoever is there was asked to
   * stop and is still leaving, or when the lock cannot be decided: it cannot
   * be created, or its file or its holder's identity cannot be read for the
   * whole wait. A machine is not left without a host over that.
   */
  | { readonly kind: "ours"; readonly lock: SupervisorLock }
  /** Another supervisor is there and nobody asked it to stop. */
  | { readonly kind: "taken"; readonly supervisorPid: number };

/** Who is on the home, as one look at the lock and the record shows it. */
type Occupant =
  | { readonly kind: "none" }
  /**
   * The lock is held, and who holds it cannot be told: another start has
   * created the file and not yet written itself into it, which clears at once,
   * or the file or the holder's identity cannot be read.
   */
  | { readonly kind: "undecided" }
  | {
      readonly kind: "supervisor";
      readonly pid: number;
      /** `unknown`: what the stop intent asks of it cannot be told. */
      readonly stopAsked: "yes" | "no" | "unknown";
      readonly evidence: "lock" | "record";
    };

/**
 * Take the host home for this supervisor, before it spawns or publishes
 * anything.
 *
 * `servedStopIntent` is the identity of the stop intent this supervisor found
 * at its start, `null` for none. It goes into the lock, so a later start can
 * tell a stop asked of this supervisor from the one its own start answered.
 */
export async function claimSupervisorHome(
  environment: Environment,
  servedStopIntent: StopIntentIdentity | null,
): Promise<SupervisorHomeClaim> {
  const home = hostHomeDir(environment);
  let handle: LockHandle | null = null;
  const take = async (): Promise<LockAttempt> => {
    if (handle !== null) return { kind: "held-here" };
    try {
      await mkdir(home, { recursive: true });
      const outcome = await acquireLock({
        lockPath: supervisorLockPath(home),
        reason: "host-supervisor",
        servedStopIntent,
        waitMs: 0,
        pollIntervalMs: LEAVING_POLL_MS,
      });
      if (outcome.kind === "busy") return outcome;
      handle = outcome.handle;
      return { kind: "held-here" };
    } catch {
      return { kind: "unavailable" };
    }
  };
  const release = async (): Promise<void> => {
    const held = handle;
    handle = null;
    await held?.release().catch(() => undefined);
  };
  const lock: SupervisorLock = {
    guarded: () => handle !== null,
    ensure: async () => {
      await take();
    },
    release,
  };

  const deadline = performance.now() + SUPERVISOR_LEAVING_WAIT_MS;
  for (;;) {
    const occupant = await lookAt(environment, await take());
    if (occupant.kind === "none") return { kind: "ours", lock };
    const waited = performance.now() >= deadline;
    if (occupant.kind === "undecided") {
      if (waited) return { kind: "ours", lock };
    } else {
      // A lock holder reads the same stop intent this start cannot read, so
      // it was not told to stop either and stays. A supervisor known only by
      // its record says nothing of what it served, and the start goes ahead.
      const stays =
        occupant.stopAsked === "no" ||
        (waited &&
          occupant.stopAsked === "unknown" &&
          occupant.evidence === "lock");
      if (stays) {
        await release();
        return { kind: "taken", supervisorPid: occupant.pid };
      }
      if (waited) return { kind: "ours", lock };
    }
    await new Promise((resolve) => setTimeout(resolve, LEAVING_POLL_MS));
  }
}

/**
 * Remove a lock its supervisor left behind when it was killed, for a command
 * that has proven nobody runs on `home`. One attempt, through the lock's own
 * rule: a lock that may be held stays. Never throws.
 */
export async function removeAbandonedSupervisorLock(
  home: string,
): Promise<void> {
  const lockPath = supervisorLockPath(home);
  try {
    if ((await readLockHolder(lockPath)).kind === "absent") return;
    const outcome = await acquireLock({
      lockPath,
      reason: "remove-abandoned-supervisor-lock",
      waitMs: 0,
      pollIntervalMs: LEAVING_POLL_MS,
    });
    if (outcome.kind === "acquired") await outcome.handle.release();
  } catch {
    // No home, or one that cannot be written: nothing to remove here.
  }
}

/** What one attempt on the lock answered. */
type LockAttempt =
  | { readonly kind: "held-here" }
  | { readonly kind: "busy"; readonly holder: LockMetadata | null }
  /** The file cannot be created here at all. */
  | { readonly kind: "unavailable" };

/**
 * Who is on the home, given what trying for the lock answered. Unless the lock
 * names someone, `supervisor.json` is read too: a supervisor from 1.5.4 or earlier
 * takes no lock, and one that runs without it has only its record.
 */
async function lookAt(
  environment: Environment,
  attempt: LockAttempt,
): Promise<Occupant> {
  if (attempt.kind === "busy") {
    const held = attempt.holder;
    if (
      held === null ||
      (await verifyLockHolderLivenessAsync(held)) !== "alive-same"
    ) {
      return { kind: "undecided" };
    }
    const standing = await readStandingIntent(environment);
    return {
      kind: "supervisor",
      pid: held.pid,
      stopAsked:
        standing === "unreadable"
          ? "unknown"
          : standing === null ||
              isSameStopIntent(standing, held.servedStopIntent ?? null)
            ? "no"
            : "yes",
      evidence: "lock",
    };
  }
  const read = await readSupervisorRecordProvingAbsence(
    hostHomeDir(environment),
  );
  if (read.kind !== "valid" || read.record.pid === process.pid) {
    return { kind: "none" };
  }
  const verdict = await getPublishedProcessIdentityVerdict(
    read.record.pid,
    read.record.startIdentity,
  );
  if (verdict !== "current") return { kind: "none" };
  return {
    kind: "supervisor",
    pid: read.record.pid,
    stopAsked: stopAskedSince(
      await readStandingIntent(environment),
      read.record.startedAt,
    ),
    evidence: "record",
  };
}

/**
 * Whether the standing stop intent is newer than a supervisor known only by
 * its record. Its record does not say which intent it served, so the two
 * times are compared.
 */
function stopAskedSince(
  standing: StopIntent | "unreadable" | null,
  startedAt: string,
): "yes" | "no" | "unknown" {
  if (standing === "unreadable") return "unknown";
  if (standing === null) return "no";
  const requestedAtMs = Date.parse(standing.requestedAt);
  const startedAtMs = Date.parse(startedAt);
  if (Number.isNaN(requestedAtMs) || Number.isNaN(startedAtMs)) {
    return "unknown";
  }
  return requestedAtMs > startedAtMs ? "yes" : "no";
}

/** The stop intent a supervisor would still act on; `null` for none. */
async function readStandingIntent(
  environment: Environment,
): Promise<StopIntent | "unreadable" | null> {
  let text: string;
  try {
    text = await readFile(hostStopIntentPath(environment), "utf8");
  } catch (cause) {
    return isErrnoException(cause) && cause.code === "ENOENT"
      ? null
      : "unreadable";
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return "unreadable";
  }
  const intent = parseStopIntent(value);
  if (intent === null) return "unreadable";
  return isStopIntentFresh(intent, Date.now()) ? intent : null;
}

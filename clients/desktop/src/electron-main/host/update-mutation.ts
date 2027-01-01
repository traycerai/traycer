import { meetsTeamCustodyFloor } from "@traycer-clients/shared/host-update/team-custody-floor";
import { HOST_STORE_FORMAT_REFUSAL_MESSAGE } from "@traycer-clients/shared/host-update/store-format-refusal-copy";
import { removalHolderClear } from "@traycer-clients/shared/host-lock/removal-holder";
import { publishHostStartAdoption } from "@traycer-clients/shared/host-start-adoption";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readRecordProvingAbsence } from "@traycer/protocol/config/record-claim";
import {
  parseSupervisorRecordText,
  supervisorRecordPath,
} from "@traycer/protocol/config/supervisor-record";
import {
  parseSupervisorRunStateText,
  SUPERVISOR_RUN_STATE_FILENAME,
} from "@traycer-clients/shared/host-lifecycle/supervisor-run";
import {
  advanceParkSequenceWithCapability,
  attemptIdentityOf,
  createUpdateMutationCapabilityAdoption,
  readUpdateAttemptRecord,
  verifyUpdateMutationCapability,
  writeAdoptionProof,
  type UpdateMutationCapability,
} from "@traycer-clients/shared/host-update";
import {
  readLegacyHostLaunchdJobTarget,
  registerHostLoginItem,
  retireCompetingCliRegistrationAtLaunchGuarded,
  unregisterHostLoginItemGuarded,
  type LaunchCompetingRegistrationRepair,
  type RegisterHostLoginItemResult,
} from "../app/host-login-item";
import {
  hostStopIntentPath,
  type StopIntent,
  type StopIntentReason,
} from "@traycer/protocol/config/host-stop-intent";
import type { HostServiceSubstrate } from "./host-owner";
import type { Environment, HostFsLayout } from "./host-paths";
import {
  HostTeardownProcessEvidenceError,
  readHostTeardownProcesses,
  rememberHostTeardownProcesses,
  retireHostTeardownProcesses,
  SUBSTRATE_RECORD_WRITE_VERSION,
  type HostTeardownProcess,
} from "@traycer-clients/shared/host-lifecycle";
import { readPidMetadataState } from "./host-lifecycle";
import type { RestartTargetPublished } from "@traycer-clients/shared/host-lock/restart-target";
import { getPublishedProcessIdentityVerdict } from "./process-identity";
import { log } from "../app/logger";

export class DesktopAttemptCapabilityError extends Error {
  readonly verdict: string;

  constructor(verdict: string) {
    super("desktop update attempt capability is not live");
    this.verdict = verdict;
  }
}

async function requireLiveCapability(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
): Promise<void> {
  const verdict = await verifyUpdateMutationCapability(capability, hostHomeDir);
  if (verdict.kind !== "live") {
    throw new DesktopAttemptCapabilityError(verdict.kind);
  }
}

/**
 * Capability-consuming SMAppService registration. The existing registration
 * function invokes our predicate immediately before its bootout, so a stale
 * capability cannot get as far as the destructive side of the cycle.
 */
export async function registerHostLoginItemWithAttempt(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
  revalidateBeforeBootout: () => Promise<boolean>,
  // See `registerHostLoginItem`: asked only up to the bootout.
  confirmTargetBeforeBootout: (() => Promise<boolean>) | null,
): Promise<RegisterHostLoginItemResult> {
  await requireLiveCapability(capability, hostHomeDir);
  const result = await registerHostLoginItem(
    async () => {
      const verdict = await verifyUpdateMutationCapability(
        capability,
        hostHomeDir,
      );
      return verdict.kind === "live" && (await revalidateBeforeBootout());
    },
    async () => {
      if (!(await meetsTeamCustodyFloor(hostHomeDir, "installed")))
        throw new Error(HOST_STORE_FORMAT_REFUSAL_MESSAGE);
      return (
        confirmTargetBeforeBootout === null || confirmTargetBeforeBootout()
      );
    },
  );
  await requireLiveCapability(capability, hostHomeDir);
  return result;
}

/** Keep the restart's grant and update capability live through supervisor spawn. */
export async function registerHostLoginItemWithStartGrant(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
  serviceLabel: string,
  confirmTargetBeforeBootout: (() => Promise<boolean>) | null,
): Promise<RegisterHostLoginItemResult> {
  await requireLiveCapability(capability, hostHomeDir);
  const lease = await publishHostStartAdoption(
    capability,
    hostHomeDir,
    serviceLabel,
    "desktop",
  );
  try {
    const result = await registerHostLoginItemWithAttempt(
      capability,
      hostHomeDir,
      async () => true,
      confirmTargetBeforeBootout,
    );
    // A parked, refused or approval-gated registration cannot spawn a child.
    if (result === "enabled") await lease.waitForSpawn();
    return result;
  } finally {
    await lease.cancel();
  }
}

export type LoginItemTeardownOutcome =
  | "unregistered"
  | "removal-run-unconfirmed"
  | "exit-evidence-unavailable"
  | "exit-evidence-not-saved"
  | "host-not-confirmed-stopped"
  | "park-not-fenced";

async function publishedHostHasExited(
  pid: number,
  startIdentity: string | null,
): Promise<boolean> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  const verdict = await getPublishedProcessIdentityVerdict(pid, startIdentity);
  return verdict === "dead" || verdict === "mismatch";
}

async function removalSupervisorsGone(hostHome: string): Promise<boolean> {
  const supervisorGone = async (text: string): Promise<boolean> => {
    const record = parseSupervisorRecordText(text);
    return (
      record !== null &&
      publishedHostHasExited(record.pid, record.startIdentity)
    );
  };
  const runGone = async (text: string): Promise<boolean> => {
    const record = parseSupervisorRunStateText(text);
    return (
      record !== null &&
      publishedHostHasExited(
        record.supervisorPid,
        record.supervisorStartIdentity,
      )
    );
  };
  const supervisor = await readRecordProvingAbsence(
    supervisorRecordPath(hostHome),
    supervisorGone,
  );
  if (
    supervisor.kind !== "absent" &&
    (supervisor.kind !== "text" || !(await supervisorGone(supervisor.text)))
  )
    return false;
  const run = await readRecordProvingAbsence(
    join(hostHome, SUPERVISOR_RUN_STATE_FILENAME),
    runGone,
  );
  return (
    run.kind === "absent" || (run.kind === "text" && (await runGone(run.text)))
  );
}

async function readNativeTeardownTarget(
  pidMetadataFile: string,
): Promise<RestartTargetPublished> {
  const read = await readPidMetadataState(pidMetadataFile);
  switch (read.kind) {
    case "absent":
      return read;
    case "indeterminate":
      return { kind: "unreadable" };
    case "parsed":
      return {
        kind: "published",
        pid: read.snapshot.pid,
        startIdentity: read.startIdentity,
      };
  }
}

async function checkNativeTeardownHosts(
  addressed: readonly HostTeardownProcess[],
  before: RestartTargetPublished,
  after: RestartTargetPublished,
): Promise<{
  readonly stopped: boolean;
  readonly remaining: readonly HostTeardownProcess[];
}> {
  const remaining: HostTeardownProcess[] = [];
  for (const host of addressed) {
    if (!(await publishedHostHasExited(host.pid, host.startIdentity))) {
      remaining.push(host);
    }
  }
  let stopped = remaining.length === 0;
  for (const target of [before, after]) {
    if (target.kind === "unreadable") stopped = false;
    if (
      target.kind === "published" &&
      !addressed.some(
        (host) =>
          host.pid === target.pid &&
          host.startIdentity === target.startIdentity,
      ) &&
      !(await publishedHostHasExited(target.pid, target.startIdentity))
    ) {
      stopped = false;
    }
  }
  return { stopped, remaining };
}

/**
 * Where a login-item removal reads the process it may stop, to keep as exit
 * evidence before the removal and check after it.
 *
 * - `pid-file`: the service's host, as `pid.json` names it. A stop intent
 *   is published for it first.
 * - `launchd-job`: Disable beside a host a person started in a terminal.
 *   `pid.json` names that host, which the removal leaves alone; what the
 *   removal can stop is the process launchd runs for the login item, read
 *   from launchd. No stop intent is published, since that run's supervisor
 *   would read it as its own.
 */
export type LoginItemTeardownTarget =
  | {
      readonly kind: "pid-file";
      readonly path: string;
      /** For a removal, which has stopped the host before this teardown. */
      readonly removal?: {
        readonly readJob: () => Promise<RestartTargetPublished>;
        /** Called right before a step that can turn off automatic start. */
        readonly onBootout: () => void;
      };
    }
  | {
      readonly kind: "launchd-job";
      readonly read: () => Promise<RestartTargetPublished>;
    };

/**
 * Keep the teardown locks through the service host's exit and the exact park
 * fence. Launchd waits for its supervisor, which can exit before the host
 * child. Persist the addressed identity before bootout because shutdown can
 * remove pid.json while the child is still alive.
 */
export async function unregisterHostLoginItemWithAttempt(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
  teardownTarget: LoginItemTeardownTarget,
  slot: Environment,
): Promise<LoginItemTeardownOutcome> {
  const readTarget = (): Promise<RestartTargetPublished> =>
    teardownTarget.kind === "pid-file"
      ? readNativeTeardownTarget(teardownTarget.path)
      : teardownTarget.read();
  const removal =
    teardownTarget.kind === "pid-file" ? teardownTarget.removal : undefined;
  // Removal already stopped the original host under the CLI lock. A new
  // publisher or a relaunched job must not inherit that decision.
  const stillStopped = async (): Promise<boolean> => {
    if (removal === undefined) return true;
    const job = await removal.readJob();
    if (
      job.kind !== "absent" ||
      (await readLegacyHostLaunchdJobTarget()).kind !== "absent" ||
      !(await removalSupervisorsGone(hostHomeDir))
    )
      return false;
    const target = await readTarget();
    if (target.kind === "absent") return removalHolderClear(hostHomeDir);
    if (
      target.kind !== "published" ||
      target.startIdentity === null ||
      !(await publishedHostHasExited(target.pid, target.startIdentity))
    )
      return false;
    const latest = await readTarget();
    return (
      removalHolderClear(hostHomeDir) &&
      (latest.kind === "absent" ||
        (latest.kind === "published" &&
          latest.pid === target.pid &&
          latest.startIdentity === target.startIdentity))
    );
  };
  const verify = (): Promise<void> =>
    requireLiveCapability(capability, hostHomeDir);
  await verify();
  const read = await readUpdateAttemptRecord(hostHomeDir);
  if (read.kind !== "valid" && read.kind !== "absent") {
    throw new DesktopAttemptCapabilityError(read.kind);
  }
  const park =
    read.kind === "valid" && read.value.execution === "parked"
      ? attemptIdentityOf(read.value)
      : null;
  // The guard runs again before each later step. Only a refusal at the first
  // leaves the registration as it was.
  let begun = false;
  let relaunched = false;
  const allowBootout = (): boolean => {
    begun = true;
    removal?.onBootout();
    return true;
  };
  if (park === null) {
    const ran = await unregisterHostLoginItemGuarded(async () => {
      const verdict = await verifyUpdateMutationCapability(
        capability,
        hostHomeDir,
      );
      if (!(await stillStopped())) {
        relaunched = true;
        return false;
      }
      return verdict.kind === "live" && allowBootout();
    }, false);
    await verify();
    if (relaunched)
      return begun ? "host-not-confirmed-stopped" : "removal-run-unconfirmed";
    if (!ran) throw new DesktopAttemptCapabilityError("indeterminate");
    return "unregistered";
  }

  let addressed: readonly HostTeardownProcess[];
  try {
    addressed = await readHostTeardownProcesses(hostHomeDir);
  } catch (err) {
    if (!(err instanceof HostTeardownProcessEvidenceError)) throw err;
    return "exit-evidence-unavailable";
  }
  const remember = async (target: RestartTargetPublished): Promise<boolean> => {
    if (target.kind === "absent") return true;
    if (target.kind === "unreadable" || target.startIdentity === null) {
      return false;
    }
    try {
      addressed = await rememberHostTeardownProcesses(
        hostHomeDir,
        [{ pid: target.pid, startIdentity: target.startIdentity }],
        verify,
      );
      return true;
    } catch (err) {
      if (!(err instanceof HostTeardownProcessEvidenceError)) throw err;
      log.warn("[host-controller] could not save host teardown evidence", {
        slot,
        errorClass: err.name,
      });
      return false;
    }
  };
  let before: RestartTargetPublished = { kind: "absent" };
  let intentPublished = false;
  let exitEvidenceUnavailable = false;
  const ran = await unregisterHostLoginItemGuarded(async () => {
    const verdict = await verifyUpdateMutationCapability(
      capability,
      hostHomeDir,
    );
    if (verdict.kind !== "live") return false;
    if (!(await stillStopped())) {
      relaunched = true;
      return false;
    }
    if (teardownTarget.kind === "launchd-job" && before.kind === "absent") {
      before = await readTarget();
      if (!(await remember(before))) {
        exitEvidenceUnavailable = true;
        return false;
      }
    }
    if (teardownTarget.kind === "pid-file" && !intentPublished) {
      before = await readTarget();
      if (!(await remember(before))) {
        exitEvidenceUnavailable = true;
        return false;
      }
      // launchd waits for its supervisor. A committed Linked supervisor
      // whose child has exited can give us the fence without taking our lock.
      const intent = await publishStopIntentWithAttempt(
        capability,
        hostHomeDir,
        "uninstall",
      );
      if (intent.kind === "not-published") {
        log.warn("[host-controller] native teardown intent unavailable");
        throw new DesktopAttemptCapabilityError("stop-intent-unavailable");
      }
      intentPublished = true;
    }
    const finalVerdict = await verifyUpdateMutationCapability(
      capability,
      hostHomeDir,
    );
    if (!(await stillStopped())) {
      relaunched = true;
      return false;
    }
    return finalVerdict.kind === "live" && allowBootout();
  }, true);
  await verify();
  if (relaunched && !begun) return "removal-run-unconfirmed";
  if (exitEvidenceUnavailable)
    return removal !== undefined && !begun
      ? "removal-run-unconfirmed"
      : "exit-evidence-unavailable";
  if (!ran && !intentPublished) {
    throw new DesktopAttemptCapabilityError("indeterminate");
  }
  const after = await readTarget();
  const finalCapture = await remember(after);
  if (!finalCapture) return "exit-evidence-not-saved";
  const proof = await checkNativeTeardownHosts(addressed, before, after);
  let publicationSettled = true;
  if (teardownTarget.kind === "pid-file") {
    // A foreground or successor host can publish while the kernel probes
    // above are in flight, even while both teardown locks are held.
    const latest = await readNativeTeardownTarget(teardownTarget.path);
    publicationSettled =
      latest.kind === "absent" ||
      (latest.kind === "published" &&
        after.kind === "published" &&
        latest.pid === after.pid &&
        latest.startIdentity === after.startIdentity);
    if (!publicationSettled && latest.kind === "published") {
      // The successor can unlink its publication before the next teardown.
      // Keep its exact identity alongside the other unresolved exit evidence.
      if (!(await remember(latest))) return "exit-evidence-not-saved";
    }
  }
  let stopped = proof.stopped && publicationSettled;
  // A Linked supervisor can delegate its fence before the login-item removal
  // settles. Retain exit evidence until the park has durably advanced.
  let parkFenced = false;
  if (stopped) {
    const fenced = await advanceParkSequenceWithCapability(capability, park);
    if (fenced.kind === "refused") {
      log.warn("[host-controller] teardown could not fence the parked update", {
        reason: fenced.reason,
      });
      if (ran) return "park-not-fenced";
    } else {
      parkFenced = true;
    }
  }
  if (
    parkFenced &&
    publicationSettled &&
    proof.remaining.length < addressed.length
  ) {
    try {
      await retireHostTeardownProcesses(
        hostHomeDir,
        addressed,
        proof.remaining,
        verify,
      );
    } catch (err) {
      if (!(err instanceof HostTeardownProcessEvidenceError)) throw err;
      stopped = false;
    }
  }
  await verify();
  if (relaunched) return "host-not-confirmed-stopped";
  if (!ran) throw new DesktopAttemptCapabilityError("indeterminate");
  return stopped ? "unregistered" : "host-not-confirmed-stopped";
}

/**
 * The durable schema `substrate.json` carries. `v` is the version gate the
 * shared decoder reads; the shape must stay byte-compatible with
 * `SubstrateRecord` (`@traycer-clients/shared/host-lifecycle`), which is the
 * only decoder either side uses. The version comes FROM that module — a
 * local literal here could emit a `v` the decoder's supported list no
 * longer accepts, and the host would then reject every `substrate.json`
 * this writer produced.
 */
const SUBSTRATE_RECORD_VERSION = SUBSTRATE_RECORD_WRITE_VERSION;

/**
 * The record shape and its path both come from `@traycer/protocol/config`,
 * never from a literal here. That module exists precisely because two repos
 * must resolve the same file and agree on the same bytes: the host reads this
 * record with its own parser, and a filename duplicated on this side is a
 * second source of truth that drifts silently the first time either moves.
 */
const STOP_INTENT_VERSION = 1;

export type RestartTombstoneOutcome =
  | { readonly kind: "published" }
  /**
   * The record did not durably land. The caller MUST NOT boot out: without it
   * the host cannot tell this teardown from death, and every other client
   * fails over on an outage that was going to last seconds.
   */
  | { readonly kind: "not-published"; readonly cause: string };

/**
 * The publish budget for the restart tombstone.
 *
 * Deliberately far below the reader's `EXTERNAL_RESTART_INTENT_FRESH_MS` (30s)
 * acceptance window: a marker that consumes most of its own freshness while
 * being flushed is useless to the host that has to read it after teardown.
 */
const TOMBSTONE_FLUSH_DEADLINE_MS = 5_000;

/**
 * Why the flush did not publish - as three distinct facts, not one boolean.
 *
 * Report a flush rejection that wins the deadline race with its cause so
 * operators can distinguish it from a timeout.
 */
type FlushOutcome =
  | { readonly kind: "flushed" }
  /** `sync()` rejected - `cause` is the real error, never a fabricated one. */
  | { readonly kind: "rejected"; readonly cause: string }
  /** Still pending at the deadline. The only arm that may claim a timeout. */
  | { readonly kind: "expired" };

/**
 * Resolve how the flush ended, within the budget.
 *
 * The losing `sync()` is deliberately left unawaited rather than cancelled -
 * an in-flight `fsync` cannot be cancelled, and the alternative (awaiting it)
 * is the unbounded hold this exists to prevent.
 *
 * CAVEAT THE CALLER MUST HONOUR, and the reason this is spelled out here: a
 * deadline on the sync alone bounds NOTHING if the caller then awaits
 * `handle.close()`. `FileHandle.close()` waits for pending operations on the
 * handle, including the pending fsync. On timeout, detach the close with
 * void handle.close() to keep the deadline bounded.
 */
async function withFlushDeadline(flush: Promise<void>): Promise<FlushOutcome> {
  let timer: NodeJS.Timeout | null = null;
  const expiry = new Promise<FlushOutcome>((resolve) => {
    timer = setTimeout(
      () => resolve({ kind: "expired" }),
      TOMBSTONE_FLUSH_DEADLINE_MS,
    );
  });
  try {
    return await Promise.race([
      // The handler is attached BEFORE the race, so a rejection that arrives
      // after the deadline already won is still consumed here rather than
      // surfacing as an unhandled rejection.
      flush
        .then((): FlushOutcome => ({ kind: "flushed" }))
        .catch((err: unknown): FlushOutcome => ({
          kind: "rejected",
          cause: describeFlushError(err),
        })),
      expiry,
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * The error's own message, never a substitute for it.
 *
 * A non-`Error` throw still yields SOMETHING specific to what happened;
 * `String(err)` on a plain object is uninformative but honest, which is the
 * property that matters in a durable diagnostic.
 */
function describeFlushError(err: unknown): string {
  if (err instanceof Error) {
    const code = Reflect.get(err, "code");
    return typeof code === "string" ? `${code}: ${err.message}` : err.message;
  }
  return String(err);
}

/**
 * Publish the expected-restart tombstone immediately before a Desktop-owned
 * SMAppService bootout, and flush it.
 *
 * ## What this closes
 *
 * `stop-intent.json` is how a host answers "is the SIGTERM I am handling the
 * stop half of a deliberate restart?" - it reads the record at teardown and
 * publishes `restarting-expected` to every connected client
 * (`traycer-host/src/lifecycle/external-restart-intent.ts`). The CLI writes it
 * before killing the host. Desktop uses launchctl bootout and Electron’s
 * setLoginItemSettings directly, so it must publish the intent itself to
 * prevent other windows from failing over.
 *
 * ## `restart`, not `install-swap`
 *
 * `install-swap` deliberately promises no comeback, because a CLI swap's
 * relaunch is unbounded. Desktop activation is the other case: it boots out and
 * immediately re-registers, so it does promise a supervised relaunch, and
 * `restart` is the honest reason even though an update triggered it.
 *
 * ## Why the flush is bounded and why failure is not "best effort"
 *
 * The host only honours a record inside a 30s freshness window, so the write
 * must be adjacent to the bootout rather than merely earlier than it. And an
 * unflushed record is indistinguishable from an absent one to the reader, so a
 * write we cannot confirm returns `not-published`. The executor reports a
 * terminal failure without booting out the host.
 */
export async function publishRestartTombstoneWithAttempt(
  capability: UpdateMutationCapability,
  layout: HostFsLayout,
): Promise<RestartTombstoneOutcome> {
  return publishStopIntentWithAttempt(capability, layout.rootDir, "restart");
}

async function publishStopIntentWithAttempt(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
  reason: StopIntentReason,
): Promise<RestartTombstoneOutcome> {
  await requireLiveCapability(capability, hostHomeDir);
  const target = hostStopIntentPath(hostHomeDir);
  const temp = join(
    hostHomeDir,
    `.stop-intent.${process.pid}.${Date.now()}.tmp`,
  );
  const description =
    reason === "restart" ? "restart tombstone" : "stop intent";
  // Stamped ONCE, before the write, and reused by the post-flush freshness
  // check so the two cannot drift.
  const requestedAtMs = Date.now();
  try {
    await mkdir(hostHomeDir, { recursive: true });
    const handle = await open(temp, "w", 0o600);
    // Tracks whether the deadline arm already detached the close.
    let closed = false;
    try {
      // Typed against the protocol contract, so a field the host's parser
      // requires cannot be dropped here without a compile error.
      const intent: StopIntent = {
        v: STOP_INTENT_VERSION,
        requestedAt: new Date(requestedAtMs).toISOString(),
        requestedByPid: process.pid,
        reason,
      };
      await handle.writeFile(`${JSON.stringify(intent)}\n`, "utf8");
      // The durability barrier the contract needs. A rename publishes the
      // name; it does not promise the bytes behind it survived, and the
      // reader of this record is a process that starts after a teardown.
      //
      // BOUNDED, and both halves of the bound are load-bearing:
      //
      //  - Without a deadline, an `fsync` that never resolves leaves the
      //    executor holding the attempt lock in `restarting` FOREVER, so every
      //    later updater and restart contender sees a live busy owner. That is
      //    the original stuck-updating failure class - rebuilt inside the
      //    rebuild that exists to eliminate it.
      //  - A slow-but-successful sync is just as wrong in the other direction:
      //    `requestedAt` was stamped before the flush, so a sync that outlives
      //    the reader's freshness window publishes an ALREADY-STALE marker.
      //    The terminating host then rejects it and reports ordinary death,
      //    and every client fails over on what was a planned restart.
      const flush = await withFlushDeadline(handle.sync());
      if (flush.kind !== "flushed") {
        // ---- DETACH the close. Awaiting it re-creates the unbounded hold.
        //
        // FileHandle.close() waits for pending fsync. Awaiting it here could
        // hold the attempt lock indefinitely in restarting.
        //
        // Why the detached settlement cannot resurrect anything, reasoned
        // rather than assumed:
        //  - `rename(temp, target)` is never reached on this arm, so the
        //    PUBLISHED path is never written. A late sync flushes bytes to
        //    `temp`, which no reader ever looks at.
        //  - `temp` is unlinked immediately below. On POSIX the unlink
        //    succeeds while the descriptor is open, and a late `fsync` then
        //    flushes to an inode with no directory entry - inert by
        //    construction, and reclaimed when the descriptor closes.
        //  - The freshness re-check and the capability re-check both sit after
        //    this return, so a late success cannot re-enter the publish path.
        void handle.close().catch(() => undefined);
        closed = true;
        // This return bypasses the outer catch. Unlink the unique temp file.
        await rm(temp, { force: true }).catch(() => undefined);
        return {
          kind: "not-published",
          // Only the `expired` arm may claim a timeout. A rejection reports
          // what the filesystem actually said, because this string is what a
          // terminal attempt record persists and an operator reads.
          cause:
            flush.kind === "rejected"
              ? `${description} flush failed: ${flush.cause}`
              : `${description} flush exceeded ${TOMBSTONE_FLUSH_DEADLINE_MS}ms`,
        };
      }
    } finally {
      // Only when the deadline did NOT expire. On the detached arm the handle
      // is already closing and awaiting it here would restore the hold.
      if (!closed) await handle.close();
    }
    // Re-check freshness AFTER the flush resolved. Publishing a marker the
    // reader will discard is worse than not publishing: the caller would treat
    // it as a kept promise and proceed to bootout.
    //
    // SYMMETRIC, like the host-start adoption expiry: the reader's
    // `isStopIntentWithin` applies an absolute window, so a marker made
    // FUTURE-dated by a backward clock step is just as discarded as a stale
    // one — and a signed check here (negative age passes) would publish
    // exactly that marker, then bootout on the strength of it.
    const ageMs = Math.abs(Date.now() - requestedAtMs);
    if (ageMs > TOMBSTONE_FLUSH_DEADLINE_MS) {
      // This return bypasses the outer catch. A stale flush would otherwise
      // leave a new temp file on every restart attempt.
      await rm(temp, { force: true }).catch(() => undefined);
      return {
        kind: "not-published",
        cause: `${description} went stale during flush (${ageMs}ms)`,
      };
    }
    await requireLiveCapability(capability, hostHomeDir);
    await rename(temp, target);
  } catch (err) {
    await rm(temp, { force: true }).catch(() => undefined);
    return {
      kind: "not-published",
      cause: err instanceof Error ? err.message : String(err),
    };
  }
  return { kind: "published" };
}

/**
 * Run a bundled-CLI invocation as an adopted child of this held segment.
 *
 * ## The problem this exists for
 *
 * A packaged-macOS executor holds `update-attempt.lock` for its whole segment,
 * but the steps it performs — `host apply --no-service`, `host install`,
 * `host ensure`, `host stamp-runtime`, `host service install --takeover` — are
 * bundled-CLI children that each call `withUpdateContender` themselves. A child
 * that tries to ACQUIRE deadlocks against its own parent, waits out the lock
 * timeout, and fails the segment that spawned it.
 *
 * So the child validates instead of acquiring: it is handed a nonce naming a
 * proof that this parent still holds the lock, and the shared verifier
 * re-checks that proof against the live lock — identity AND an uncached
 * liveness probe — at every mutation edge.
 *
 * ## Minting is composed here, not delegated
 *
 * `createUpdateMutationCapabilityAdoption` throws unless the capability is live
 * and still owns the lock on disk, so a proof cannot be minted from a released
 * or forged capability. Composing it with `writeAdoptionProof` at the call site
 * (rather than inside the transport) is what keeps that transport free of any
 * reference to the capability module, and therefore out of its pinned importer
 * set.
 *
 * ## The proof does not outlive the call
 *
 * `cancel()` runs in `finally`. The proof is age-bounded and consumed on read
 * anyway, but an unconsumed one — a spawn that failed, a child that exited
 * before reading it — must not sit in the host home waiting to be found. The
 * argv fragment carries only the nonce; the parent's lock token never reaches
 * a command line, which `ps` exposes.
 */
export async function withMintedAdoption<T>(
  capability: UpdateMutationCapability,
  layout: HostFsLayout,
  run: (adoptionArgs: readonly string[]) => Promise<T>,
): Promise<T> {
  await requireLiveCapability(capability, layout.rootDir);
  const adoption = await createUpdateMutationCapabilityAdoption(
    capability,
    layout.rootDir,
  );
  const proof = await writeAdoptionProof(adoption, layout.rootDir, Date.now());
  try {
    return await run(["--attempt-adoption", proof.nonce]);
  } finally {
    await proof.cancel();
  }
}

/**
 * Withdraw a tombstone whose promised bootout did not happen.
 *
 * Publishing one is a promise that this host is coming back in seconds. If the
 * SMAppService cycle then declines - a busy re-check inside the registration
 * lock, a failed register - the promise is false, and leaving it on disk makes
 * every connected client hold an expected-restart episode for a restart nobody
 * performed. §4: "retain diagnostics and explicitly close the expected-restart
 * episode rather than leaving selection held until expiry."
 *
 * Removing our own record is the writer's prerogative and mirrors the CLI's
 * `clearStopIntent`. The prohibition on writing this file binds the HOST, which
 * is strictly a reader of it.
 *
 * Best-effort by design: the record self-expires after 30s, so a failed
 * withdrawal costs one bounded stale episode, whereas throwing here would mask
 * the activation failure that is the actual news.
 */
export async function clearRestartTombstoneWithAttempt(
  capability: UpdateMutationCapability,
  layout: HostFsLayout,
): Promise<void> {
  await requireLiveCapability(capability, layout.rootDir);
  await rm(hostStopIntentPath(layout.rootDir), { force: true }).catch(
    () => undefined,
  );
}

/**
 * Capability-consuming write of the current service-registration owner.
 *
 * Desktop is the named writer for `smappservice` (the CLI writes
 * `raw-fallback`, and only after a positively attested takeover). The write
 * is temp+rename so a reader never observes a half-record - the shared
 * decoder is total, but a torn read would resolve to `corrupt`, and `corrupt`
 * is a fail-closed `unknown` rather than a harmless retry.
 *
 * Ownership is a durable fact about the machine, so the capability is
 * re-verified immediately before the rename that publishes it and again after
 * - the same discipline as every other edge in this module. A capability lost
 * while the temp file was being written must not publish an ownership claim
 * on behalf of a segment that no longer exists.
 */
export async function writeSubstrateOwnerWithAttempt(
  capability: UpdateMutationCapability,
  layout: HostFsLayout,
  active: HostServiceSubstrate,
  reason: string,
): Promise<void> {
  await requireLiveCapability(capability, layout.rootDir);
  const target = layout.substrateFile;
  const temp = join(
    dirname(target),
    `.substrate.${process.pid}.${Date.now()}.tmp`,
  );
  await mkdir(dirname(target), { recursive: true });
  // The capability recheck can fail between write and rename. Clean up
  // on failure so backfill retries do not accumulate unique temp files.
  try {
    await writeFile(
      temp,
      `${JSON.stringify({
        v: SUBSTRATE_RECORD_VERSION,
        active,
        since: new Date().toISOString(),
        reason,
        attestation: null,
      })}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    await requireLiveCapability(capability, layout.rootDir);
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  await requireLiveCapability(capability, layout.rootDir);
}

/** Capability-consuming launch-time CLI-registration retirement. */
export async function retireCompetingCliRegistrationWithAttempt(
  capability: UpdateMutationCapability,
  hostHomeDir: string,
): Promise<LaunchCompetingRegistrationRepair> {
  await requireLiveCapability(capability, hostHomeDir);
  const result = await retireCompetingCliRegistrationAtLaunchGuarded(
    async () => {
      const verdict = await verifyUpdateMutationCapability(
        capability,
        hostHomeDir,
      );
      return verdict.kind === "live";
    },
  );
  if (result === null) {
    const verdict = await verifyUpdateMutationCapability(
      capability,
      hostHomeDir,
    );
    throw new DesktopAttemptCapabilityError(
      verdict.kind === "live" ? "indeterminate" : verdict.kind,
    );
  }
  await requireLiveCapability(capability, hostHomeDir);
  return result;
}

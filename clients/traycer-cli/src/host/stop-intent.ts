import { readFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import {
  isStopIntentWithin,
  parseStopIntent,
  type StopIntent,
  type StopIntentReason,
} from "@traycer/protocol/config/host-stop-intent";
import { writeJsonAtomically } from "./lifecycle-probe";
import { hostStopIntentPath } from "../store/paths";
import type { Environment } from "../runner/environment";

// The RECORD's shape, path and parser are shared with the host - it reads this
// exact file at SIGTERM to tell a deliberate restart from death (D5/M1), on the
// CLI-owned path that has no RPC leg to carry the intent. Re-exported so this
// module stays the CLI's single entry point for stop intent.
export type { StopIntent, StopIntentReason };

/**
 * "Someone is deliberately stopping this host - do not bring it back."
 *
 * The supervisor relaunches a child that dies abnormally. That is correct for a
 * crash and catastrophic for a stop: `traycer host stop`, an install swap, or
 * Desktop's `host restart` would each be undone by the very process they are
 * trying to shut down.
 *
 * ### Why intent has to be STATED, not inferred
 *
 * Exit shape cannot answer this. On Windows a forced `TerminateProcess` gives
 * the killed process a nonzero exit code that is byte-identical to a host that
 * genuinely crashed with it. On POSIX the supervisor forwards SIGTERM itself, so the child's
 * death during a stop wears the same signal as any other signal death. Every
 * heuristic here is a coin flip on whether we fight the user.
 *
 * ### Why it is a FILE and not an in-process flag
 *
 * The stopper is never the supervisor. On POSIX that barely matters - launchd
 * and systemd signal the supervisor directly, so it knows - but on Windows
 * `schtasks /End` can leave the supervisor running after its task wrapper
 * exits. The supervisor must see the intent even if it gets no signal.
 *
 * ### Staleness
 *
 * A stop that dies halfway through (the stopper is killed between writing intent
 * and finishing the kill) must not wedge the machine into never relaunching
 * again. Intent therefore EXPIRES: it only has to outlive stop → kill → settle,
 * so a few minutes is generous, and past that the supervisor resumes normal
 * crash recovery.
 */
export const STOP_INTENT_STALE_MS = 300_000;

/**
 * Record intent BEFORE anything is killed.
 *
 * Ordering is the whole contract: `stopService` removes pid.json only *after*
 * the kill, so "pid metadata is gone" cannot be the supervisor's pre-relaunch
 * check - it would already have relaunched by then. This lands first, which is
 * what makes the check race-free.
 *
 * Never throws, but returns the record it published, and the caller has to
 * care on Windows.
 *
 * If intent writing fails on Windows, /End and the kill can leave an
 * unsignalled supervisor that sees a crash and relaunches despite a successful
 * stop. A healthy replacement becomes the incumbent and resets the retry
 * budget.
 */
export async function writeStopIntent(
  environment: Environment | undefined,
  reason: StopIntentReason,
): Promise<StopIntent | null> {
  const intent: StopIntent = {
    v: 1,
    requestedAt: new Date().toISOString(),
    requestedByPid: process.pid,
    reason,
  };
  try {
    await writeJsonAtomically(hostStopIntentPath(environment), intent);
    return intent;
  } catch {
    // Never throws: the caller decides what an unrecorded intent means, and
    // that answer is platform-dependent (see `withStopIntent`).
    return null;
  }
}

/**
 * Explicitly withdraw a stop so it cannot suppress later crash recovery.
 */
export async function clearStopIntent(
  environment: Environment | undefined,
): Promise<void> {
  try {
    await rm(hostStopIntentPath(environment), { force: true });
  } catch {
    // Best effort: a stale intent expires on its own.
  }
}

/**
 * Which RECORD a supervisor has already answered, independent of any clock.
 *
 * `requestedAt` alone would be a timestamp comparison again; pairing it with the
 * writing pid makes this an identity rather than an ordering. Two different stop
 * requests cannot collide on both - they would have to be issued by the same
 * process in the same millisecond, which is the same process's single write.
 */
export interface StopIntentIdentity {
  readonly requestedAt: string;
  readonly requestedByPid: number;
}

export function stopIntentIdentity(intent: StopIntent): StopIntentIdentity {
  return {
    requestedAt: intent.requestedAt,
    requestedByPid: intent.requestedByPid,
  };
}

/** Whether `intent` IS the record named by `identity`. A null identity - no
 * record existed when the supervisor started - matches nothing, so any record
 * that appears later is a request this supervisor has not answered. */
export function isSameStopIntent(
  intent: StopIntent,
  identity: StopIntentIdentity | null,
): boolean {
  if (identity === null) return false;
  return (
    intent.requestedAt === identity.requestedAt &&
    intent.requestedByPid === identity.requestedByPid
  );
}

/** The record present right now, as an identity a supervisor can remember. */
export async function readStopIntentIdentity(
  environment: Environment | undefined,
): Promise<StopIntentIdentity | null> {
  const intent = await readStopIntent(environment);
  return intent === null ? null : stopIntentIdentity(intent);
}

/** `null` when absent, unreadable, or not a well-formed intent record. */
export async function readStopIntent(
  environment: Environment | undefined,
): Promise<StopIntent | null> {
  try {
    return parseStopIntent(
      JSON.parse(await readFile(hostStopIntentPath(environment), "utf8")),
    );
  } catch {
    return null;
  }
}

/** The detached recovery worker checks the same record at the demand edge. */
export function readStopIntentAtWindowsDemand(
  environment: Environment,
): StopIntent | null {
  try {
    return parseStopIntent(
      JSON.parse(readFileSync(hostStopIntentPath(environment), "utf8")),
    );
  } catch {
    return null;
  }
}

/**
 * The supervisor's question: is there a stop intent that this invocation has
 * NOT already served?
 *
 * A torn or malformed file reads as NO intent - biased toward recovering the
 * host, matching `findLiveIncumbentHost`'s own bias. Leaving a machine hostless
 * on a garbled byte is the worse failure.
 *
 * `servedAtStartup` is the record that existed when this supervisor was
 * invoked. Our own existence answers it - something asked for a start after
 * asking for a stop, and the start is the newer instruction. Any OTHER record
 * is a request we have not answered.
 *
 * ### Why identity rather than deleting the file
 *
 * The obvious implementation is to `rm` the sentinel once at startup. It has a
 * race that matters: a stop landing between this supervisor's invocation and
 * its clear gets ERASED, and the supervisor then spawns a host the user just
 * stopped. Two supervisors (a logon trigger plus a manual start) make it worse,
 * because either one's clear can delete intent written after the other's.
 *
 * Remembering destroys nothing, so there is no window in which a real stop can
 * be lost. The record disappears on its own via `STOP_INTENT_STALE_MS`, and that
 * is the ONLY thing that retires it on the ordinary path: each supervisor
 * remembers separately, so a lingering record silences the process being retired
 * while a later one - which saw it at ITS start - reads it as served and starts
 * normally. Deleting it is what would re-arm the retired process; see
 * `withStopIntent`.
 *
 * It is also what makes checking intent on the FIRST attempt safe. Reading the
 * raw file there would make a logon-started supervisor refuse to start the host
 * at all within the freshness window of any stop - strictly worse than the bug.
 *
 * ### Why not a timestamp cutoff
 *
 * A backward clock correction after boot can make a new stop look served and
 * cause a Windows orphan to restart the host. It can also make a served stop
 * look future-dated, so a new supervisor declines to spawn and exits
 * successfully. Neither launchd, systemd nor Task Scheduler retries that clean
 * exit. Compare record identities instead.
 *
 * KNOWN LIMIT: a stop written between this supervisor's invocation and its first
 * read of the file is remembered as pre-existing, and therefore read as served.
 * That window is a single file read at process start, and it is irreducible -
 * whether such a stop came before or after the start request is exactly what no
 * clock on a machine with a moving clock can tell us. It is also the cheaper
 * failure: a host that is running after a stop can be stopped again, whereas the
 * other direction leaves the machine with no host at all.
 */
export async function hasActionableStopIntent(
  environment: Environment | undefined,
  nowMs: number,
  servedAtStartup: StopIntentIdentity | null,
): Promise<boolean> {
  return (
    (await actionableStopIntentReason(environment, nowMs, servedAtStartup)) !==
    null
  );
}

/**
 * Distinguish stop reasons for the supervisor's exit code.
 *
 * The supervisor's exit code depends on which stop this was, and the two
 * answers must come from ONE read: a boolean followed by a second read for
 * the reason could straddle a record that changed in between, and decide the
 * refusal from one stop and the exit code from another.
 *
 * `"restart"` is the reason that promises a comeback - the protocol type says
 * so in as many words - and it is what a `stopForRestart` announces, which is
 * every update's pre-swap stop. A supervisor that exits 0 for it tells the
 * service manager the job finished successfully, and on a CLI-only install
 * nothing then brings the host back if the CLI that promised the restart dies
 * first.
 *
 * `"install-swap"` is deliberately NOT in that class despite its name: it
 * "deliberately promises no comeback, because a CLI swap's relaunch is
 * unbounded" (`protocol/config/host-stop-intent.ts`). It rides the RPC leg,
 * not a service stop, and re-arming a manager for it would contradict what it
 * announces.
 */
export async function actionableStopIntentReason(
  environment: Environment | undefined,
  nowMs: number,
  servedAtStartup: StopIntentIdentity | null,
): Promise<StopIntentReason | null> {
  const intent = await readStopIntent(environment);
  if (intent === null) return null;
  if (!isStopIntentFresh(intent, nowMs)) return null;
  if (isSameStopIntent(intent, servedAtStartup)) return null;
  return intent.reason;
}

/**
 * The closed set of answers to "what did the stop-intent file say when this
 * child ended?", the only thing about it that leaves the machine (as the
 * crash event's `stop_intent_state` tag).
 *
 * - `none`: no record, or one that did not parse.
 * - `fresh-served`: a fresh record this supervisor saw at startup, so it was
 *   answered by the start and is not a request for this child's death.
 * - `stale`: a record older than {@link STOP_INTENT_STALE_MS}.
 * - `actionable`: a fresh record this supervisor has not served.
 */
export type StopIntentState = "none" | "fresh-served" | "stale" | "actionable";

/**
 * {@link actionableStopIntentReason}'s question, answered as one of
 * {@link StopIntentState} instead of the reason: it tells a stop that
 * existed but was not actionable from no stop at all. Reads the file once.
 */
export async function stopIntentState(
  environment: Environment | undefined,
  nowMs: number,
  servedAtStartup: StopIntentIdentity | null,
): Promise<StopIntentState> {
  const intent = await readStopIntent(environment);
  if (intent === null) return "none";
  if (!isStopIntentFresh(intent, nowMs)) return "stale";
  return isSameStopIntent(intent, servedAtStartup)
    ? "fresh-served"
    : "actionable";
}

/**
 * Whether `intent` is recent enough for the SUPERVISOR to still act on - the
 * shared symmetric window, bound here to `STOP_INTENT_STALE_MS`.
 *
 * Allow time for stop, kill and settlement. Even future-dated records must
 * expire so crash recovery resumes. See `isStopIntentWithin`.
 *
 * The host binds the SAME predicate to a much tighter window: it is only
 * covering the gap between the CLI's write and the SIGTERM landing, and it is
 * answering a different question with it (see the shared module's header).
 */
export function isStopIntentFresh(intent: StopIntent, nowMs: number): boolean {
  return isStopIntentWithin(intent, nowMs, STOP_INTENT_STALE_MS);
}

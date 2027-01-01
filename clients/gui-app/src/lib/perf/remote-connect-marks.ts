/**
 * Timing marks for a computer becoming reachable and this window's first
 * connection to it. Logging only, the same for every remote computer: its own
 * id, ordinals, durations and offsets on this window's `performance` clock.
 */
import {
  observeRemoteDials,
  type RemoteDialStep,
} from "@traycer/protocol/host-transport/remote/dial-timing";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { ListRead } from "@traycer/protocol/common/list-read";
import { hostTransportKeyFor } from "@/lib/host/transport-key";
import { appLogger, type AppLogValue } from "@/lib/logger";

// Named for what asked for the read. A push is the registry's ring and an
// arrival is a send waiting for its computer's row; the other reads keep their
// trigger's own name.
type ListingAsker = "timer" | "registration" | "stamp";

let asker: ListingAsker | null = null;

/**
 * Names who asked for any listing read `read` starts. A read starts before the
 * call that asked for it returns, so the name never outlives it. The first
 * asker named wins, so a pacer keeps the name its caller gave.
 */
export function askListing<T>(who: ListingAsker, read: () => T): T {
  if (asker !== null) return read();
  asker = who;
  try {
    return read();
  } finally {
    asker = null;
  }
}

/** On a later task, so that writing a line delays nothing it times. */
function logLater(
  message: string,
  fields: Readonly<Record<string, AppLogValue>>,
): void {
  setTimeout(() => appLogger.info(message, fields), 0);
}

/** What an unnamed read's asker is called. */
function readName(read: ListRead | { joined: () => void }): string {
  if (typeof read === "object") return "arrival";
  if (read === "registry-directory:ring") return "push";
  return read.replace("registry-directory:", "");
}

/** Taken as a read starts; `finish` when the listing it brought is committed. */
export function beginListingRead(read: ListRead | { joined: () => void }): {
  readonly finish: (
    dialable: Set<string>,
    entries: readonly HostDirectoryEntry[],
  ) => void;
} {
  const startedAt = performance.now();
  const listedBy = asker ?? readName(read);
  return {
    finish: (dialable, entries) => {
      const now = performance.now();
      const next = new Set<string>();
      for (const entry of entries) {
        if (hostTransportKeyFor(entry, false) === null) continue;
        next.add(entry.hostId);
        if (dialable.has(entry.hostId)) continue;
        logLater("[remote-listed]", {
          hostId: entry.hostId,
          listedDialableMs: Math.round(now),
          listedBy,
          listingReadMs: Math.round(now - startedAt),
        });
      }
      dialable.clear();
      for (const hostId of next) dialable.add(hostId);
    },
  };
}

interface Dial {
  /** `null` once its line is written: later traffic is not the first. */
  steps: Map<RemoteDialStep, number> | null;
  ordinal: number;
  /** Summed over the attempts that found the computer absent. */
  parkedMs: number | null;
  parkedAt: number | null;
  /** The grant request's own timing, until the connect is over. */
  grant: GrantWatch | null;
  grantPreflightMs: number | null;
}

const dials = new Map<string, Dial>();

function between(
  steps: Map<RemoteDialStep, number>,
  from: RemoteDialStep,
  to: RemoteDialStep,
): number | null {
  const start = steps.get(from);
  const end = steps.get(to);
  return start === undefined || end === undefined || end < start
    ? null
    : Math.round(end - start);
}

interface GrantWatch {
  /** The wait of the last request seen; reading it stops the watch. */
  readonly read: () => number | null;
}

/**
 * How long the grant's request waited before it was sent, the preflight
 * included. A browser tells it only for an answer that allows it with
 * `Timing-Allow-Origin`; otherwise there is no number. Observed rather than
 * looked up afterwards: the resource buffer stops taking entries once full.
 */
function watchGrantRequest(hostId: string): GrantWatch | null {
  if (
    typeof PerformanceObserver === "undefined" ||
    !PerformanceObserver.supportedEntryTypes.includes("resource")
  )
    return null;
  const path = `/api/v3/hosts/${encodeURIComponent(hostId)}/attach-grant`;
  let waited: number | null = null;
  const keep = (entries: readonly PerformanceEntry[]): void => {
    for (const entry of entries) {
      if (!entry.name.endsWith(path)) continue;
      waited =
        "requestStart" in entry &&
        "fetchStart" in entry &&
        typeof entry.requestStart === "number" &&
        typeof entry.fetchStart === "number" &&
        entry.requestStart > 0
          ? Math.round(entry.requestStart - entry.fetchStart)
          : null;
    }
  };
  const observer = new PerformanceObserver((list) => keep(list.getEntries()));
  observer.observe({ entryTypes: ["resource"] });
  return {
    read: () => {
      keep(observer.takeRecords());
      observer.disconnect();
      return waited;
    },
  };
}

function endGrantWatch(dial: Dial): void {
  if (dial.grant === null) return;
  dial.grantPreflightMs = dial.grant.read();
  dial.grant = null;
}

function writeDial(hostId: string, dial: Dial): void {
  const { steps } = dial;
  if (steps === null) return;
  dial.steps = null;
  endGrantWatch(dial);
  const at = (step: RemoteDialStep): number | null => {
    const value = steps.get(step);
    return value === undefined ? null : Math.round(value);
  };
  logLater("[remote-dial]", {
    hostId,
    dial: dial.ordinal,
    dialStartMs: at("dial"),
    firstRequestSentMs: at("request"),
    firstAnswerMs: at("answer"),
    grant_ms: between(steps, "grant-post", "grant-answer"),
    grant_preflight_ms: dial.grantPreflightMs,
    adopt_ms: between(steps, "adopt", "adopted"),
    relay_attach_ms: between(steps, "socket", "attached"),
    parked_ms: dial.parkedMs,
    peer_ms: between(steps, "attached", "opening"),
    open_ms: between(steps, "opening", "ready"),
  });
}

/** These keep their first time; a redial's steps replace the failed one's. */
const KEEP_FIRST: ReadonlySet<RemoteDialStep> = new Set([
  "dial",
  "request",
  "answer",
]);

/** The dial a `dial` step opens or continues: a redial before ready is one. */
function openDial(hostId: string): void {
  const dial = dials.get(hostId);
  if (dial?.steps?.has("ready") === true) writeDial(hostId, dial);
  if (dial !== undefined && dial.steps !== null) return;
  dials.set(hostId, {
    steps: new Map(),
    ordinal: (dial?.ordinal ?? 0) + 1,
    parkedMs: null,
    parkedAt: null,
    grant: watchGrantRequest(hostId),
    grantPreflightMs: null,
  });
}

/** Whether this step says something about the open dial. */
function belongs(
  steps: Map<RemoteDialStep, number>,
  step: RemoteDialStep,
): boolean {
  if (step === "answer") return steps.has("request");
  // A re-authentication's grant on the open connection is not this dial's.
  return step === "request" || !steps.has("ready");
}

function endPark(dial: Dial, now: number): void {
  if (dial.parkedAt === null) return;
  dial.parkedMs = Math.round((dial.parkedMs ?? 0) + now - dial.parkedAt);
  dial.parkedAt = null;
}

function noteStep(hostId: string, step: RemoteDialStep): void {
  const now = performance.now();
  if (step === "dial") openDial(hostId);
  const dial = dials.get(hostId);
  if (dial === undefined || dial.steps === null) return;
  if (step === "closed") {
    // A connect that only ever waited still says how long.
    endPark(dial, now);
    writeDial(hostId, dial);
    return;
  }
  if (step === "parked") {
    dial.parkedAt = now;
    return;
  }
  if (step === "dial") endPark(dial, now);
  if (!belongs(dial.steps, step)) return;
  if (!KEEP_FIRST.has(step) || !dial.steps.has(step)) dial.steps.set(step, now);
  // The grant is long answered: a later re-authentication's is not this dial's.
  if (step === "ready") endGrantWatch(dial);
  if (step === "answer") writeDial(hostId, dial);
}

export function installRemoteDialMarks(): void {
  observeRemoteDials(noteStep);
}

export function resetRemoteDialMarksForTests(): void {
  observeRemoteDials(null);
  for (const dial of dials.values()) endGrantWatch(dial);
  dials.clear();
}

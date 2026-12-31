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
import { appLogger } from "@/lib/logger";

// Named for what asked for the read. A push is the registry's ring; the other
// reads keep their trigger's own name.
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

/** Taken as a read starts; `finish` when the listing it brought is committed. */
export function beginListingRead(read: ListRead | { joined: () => void }): {
  readonly finish: (
    dialable: Set<string>,
    entries: readonly HostDirectoryEntry[],
  ) => void;
} {
  const startedAt = performance.now();
  const listedBy =
    asker ??
    (typeof read === "object" || read === "registry-directory:ring"
      ? "push"
      : read.replace("registry-directory:", ""));
  return {
    finish: (dialable, entries) => {
      const now = performance.now();
      const next = new Set<string>();
      for (const entry of entries) {
        if (hostTransportKeyFor(entry, false) === null) continue;
        next.add(entry.hostId);
        if (dialable.has(entry.hostId)) continue;
        appLogger.info("[remote-listed]", {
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

/**
 * How long the grant's request waited before it was sent, the preflight
 * included. A browser tells it only for an answer that allows it with
 * `Timing-Allow-Origin`; otherwise there is no number.
 */
function grantPreflightMs(hostId: string, since: number): number | null {
  const path = `/api/v3/hosts/${encodeURIComponent(hostId)}/attach-grant`;
  const entry = performance
    .getEntriesByType("resource")
    .findLast((each) => each.startTime >= since && each.name.endsWith(path));
  if (!(entry instanceof PerformanceResourceTiming)) return null;
  return entry.requestStart > 0
    ? Math.round(entry.requestStart - entry.fetchStart)
    : null;
}

function writeDial(hostId: string, dial: Dial): void {
  const { steps } = dial;
  if (steps === null) return;
  dial.steps = null;
  const at = (step: RemoteDialStep): number | null => {
    const value = steps.get(step);
    return value === undefined ? null : Math.round(value);
  };
  appLogger.info("[remote-dial]", {
    hostId,
    dial: dial.ordinal,
    dialStartMs: at("dial"),
    firstRequestSentMs: at("request"),
    firstAnswerMs: at("answer"),
    grant_ms: between(steps, "grant-post", "grant-answer"),
    grant_preflight_ms: grantPreflightMs(hostId, steps.get("dial") ?? 0),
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
  if (step === "answer") writeDial(hostId, dial);
}

export function installRemoteDialMarks(): void {
  observeRemoteDials(noteStep);
}

export function resetRemoteDialMarksForTests(): void {
  observeRemoteDials(null);
  dials.clear();
}
